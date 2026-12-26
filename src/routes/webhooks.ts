import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type pg from "pg";
import { z } from "zod";
import { BadRequestError, NotFoundError, UnauthorizedError } from "../lib/errors.js";
import {
  buildTestPayload,
  constantTimeEquals,
  deliverWebhook,
  generateWebhookSecret,
  maskWebhookSecret,
  validateWebhookUrl,
  WEBHOOK_EVENTS,
  WEBHOOK_FORMATS,
  type WebhookSubscriptionRow,
} from "../lib/webhooks.js";

export interface WebhooksRouteOptions {
  pool: pg.Pool;
  adminApiKey?: string;
  allowLocalWebhooks?: boolean;
  retryDelaysMs?: number[];
}

const MaskedSubscriptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  target_url: z.string(),
  format: z.enum(WEBHOOK_FORMATS),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  secret_masked: z.string(),
  is_active: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

const DeliverySchema = z.object({
  id: z.number().int(),
  subscription_id: z.string(),
  ingestion_run_id: z.number().int().nullable(),
  event_type: z.enum(["parc.ingested", "delta.ingested", "webhook.test"]),
  payload: z.record(z.string(), z.unknown()),
  status: z.enum(["pending", "delivered", "failed"]),
  attempt_count: z.number().int(),
  http_status: z.number().int().nullable(),
  response_snippet: z.string().nullable(),
  last_error: z.string().nullable(),
  created_at: z.string(),
  delivered_at: z.string().nullable(),
});

function formatMasked(row: WebhookSubscriptionRow) {
  return {
    id: row.id,
    name: row.name,
    target_url: row.target_url,
    format: row.format,
    events: row.events,
    secret_masked: maskWebhookSecret(row.secret),
    is_active: row.is_active,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export const webhooksRoutes: FastifyPluginAsync<WebhooksRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // Enforce X-Admin-Key with constant-time comparison on all /api/v1/webhooks* endpoints
  app.addHook("preHandler", async (request) => {
    const expectedKey = opts.adminApiKey ?? process.env.ADMIN_API_KEY ?? "";
    const providedRaw = request.headers["x-admin-key"];
    const providedKey = Array.isArray(providedRaw) ? providedRaw[0] ?? "" : providedRaw ?? "";

    if (!expectedKey || !providedKey || !constantTimeEquals(providedKey, expectedKey)) {
      throw new UnauthorizedError();
    }
  });

  app.post(
    "/api/v1/webhooks",
    {
      schema: {
        tags: ["Webhooks"],
        summary: "Create a webhook subscription",
        description:
          "Registers a new webhook endpoint. Returns the randomly generated 32-byte hex signing `secret` **once** on creation; subsequent `GET` calls mask it.",
        security: [{ AdminApiKey: [] }],
        body: z.object({
          name: z.string().trim().min(1).max(120),
          target_url: z.string().trim().min(1).max(2048),
          format: z.enum(WEBHOOK_FORMATS).default("json"),
          events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
        }),
        response: {
          201: z.object({
            id: z.string(),
            name: z.string(),
            target_url: z.string(),
            format: z.enum(WEBHOOK_FORMATS),
            events: z.array(z.enum(WEBHOOK_EVENTS)),
            secret: z.string(),
            is_active: z.boolean(),
            created_at: z.string(),
            updated_at: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const { name, target_url, format, events } = request.body;
      const allowLocal = opts.allowLocalWebhooks ?? process.env.ALLOW_LOCAL_WEBHOOKS === "true";

      // Validate scheme, credentials, localhost, and private/reserved IP literals immediately.
      // Hostname DNS resolution is additionally enforced right before every outbound delivery.
      const validated = await validateWebhookUrl(target_url, {
        allowLocal,
        resolveDns: false,
      });

      const uniqueEvents = [...new Set(events)];
      const secret = generateWebhookSecret();

      const { rows } = await opts.pool.query<WebhookSubscriptionRow>(
        `INSERT INTO webhook_subscriptions (name, target_url, format, events, secret)
         VALUES ($1, $2, $3, $4::text[], $5)
         RETURNING id, name, target_url, format, events, secret, is_active, created_at, updated_at`,
        [name, validated.toString(), format, uniqueEvents, secret],
      );

      const row = rows[0];
      reply.status(201).send({
        id: row.id,
        name: row.name,
        target_url: row.target_url,
        format: row.format,
        events: row.events,
        secret: row.secret,
        is_active: row.is_active,
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
      });
    },
  );

  app.get(
    "/api/v1/webhooks",
    {
      schema: {
        tags: ["Webhooks"],
        summary: "List webhook subscriptions",
        description: "Lists all webhook subscriptions with signing secrets masked.",
        security: [{ AdminApiKey: [] }],
        response: {
          200: z.object({
            data: z.array(MaskedSubscriptionSchema),
          }),
        },
      },
    },
    async () => {
      const { rows } = await opts.pool.query<WebhookSubscriptionRow>(
        `SELECT id, name, target_url, format, events, secret, is_active, created_at, updated_at
         FROM webhook_subscriptions
         ORDER BY created_at DESC`,
      );
      return { data: rows.map(formatMasked) };
    },
  );

  app.patch(
    "/api/v1/webhooks/:id",
    {
      schema: {
        tags: ["Webhooks"],
        summary: "Update a webhook subscription",
        description: "Toggle `is_active` or update `name`, `events`, or `format`.",
        security: [{ AdminApiKey: [] }],
        params: z.object({
          id: z.string().uuid(),
        }),
        body: z.object({
          name: z.string().trim().min(1).max(120).optional(),
          is_active: z.boolean().optional(),
          events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional(),
          format: z.enum(WEBHOOK_FORMATS).optional(),
        }),
        response: {
          200: MaskedSubscriptionSchema,
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { name, is_active, events, format } = request.body;

      const sets: string[] = [];
      const params: unknown[] = [];

      if (name !== undefined) {
        params.push(name);
        sets.push(`name = $${params.length}`);
      }
      if (is_active !== undefined) {
        params.push(is_active);
        sets.push(`is_active = $${params.length}`);
      }
      if (events !== undefined) {
        params.push([...new Set(events)]);
        sets.push(`events = $${params.length}::text[]`);
      }
      if (format !== undefined) {
        params.push(format);
        sets.push(`format = $${params.length}`);
      }

      if (sets.length === 0) {
        throw new BadRequestError("Provide at least one field to update: name, is_active, events, or format.");
      }

      sets.push("updated_at = NOW()");
      params.push(id);

      const { rows } = await opts.pool.query<WebhookSubscriptionRow>(
        `UPDATE webhook_subscriptions
         SET ${sets.join(", ")}
         WHERE id = $${params.length}
         RETURNING id, name, target_url, format, events, secret, is_active, created_at, updated_at`,
        params,
      );

      if (rows.length === 0) {
        throw new NotFoundError(`Webhook subscription '${id}' not found.`);
      }

      return formatMasked(rows[0]);
    },
  );

  app.delete(
    "/api/v1/webhooks/:id",
    {
      schema: {
        tags: ["Webhooks"],
        summary: "Delete a webhook subscription",
        description: "Removes a subscription and cascades deletion to its delivery logs.",
        security: [{ AdminApiKey: [] }],
        params: z.object({
          id: z.string().uuid(),
        }),
        response: {
          200: z.object({
            deleted: z.literal(true),
            id: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { rowCount } = await opts.pool.query(
        "DELETE FROM webhook_subscriptions WHERE id = $1",
        [id],
      );
      if (!rowCount) {
        throw new NotFoundError(`Webhook subscription '${id}' not found.`);
      }
      return { deleted: true as const, id };
    },
  );

  app.post(
    "/api/v1/webhooks/:id/test",
    {
      schema: {
        tags: ["Webhooks"],
        summary: "Send a test webhook delivery",
        description:
          "Immediately dispatches a signed `webhook.test` event to the subscription's `target_url` (with retries) and returns the delivery outcome.",
        security: [{ AdminApiKey: [] }],
        params: z.object({
          id: z.string().uuid(),
        }),
        response: {
          200: z.object({
            delivery_id: z.number().int(),
            subscription_id: z.string(),
            event_type: z.enum(["parc.ingested", "delta.ingested", "webhook.test"]),
            status: z.enum(["delivered", "failed"]),
            attempt_count: z.number().int(),
            http_status: z.number().int().nullable(),
            response_snippet: z.string().nullable(),
            last_error: z.string().nullable(),
            latency_ms: z.number().int(),
            delivered_at: z.string().nullable(),
          }),
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { rows } = await opts.pool.query<WebhookSubscriptionRow>(
        `SELECT id, name, target_url, format, events, secret, is_active, created_at, updated_at
         FROM webhook_subscriptions
         WHERE id = $1`,
        [id],
      );
      if (rows.length === 0) {
        throw new NotFoundError(`Webhook subscription '${id}' not found.`);
      }

      const sub = rows[0];
      const payload = buildTestPayload(sub);
      return deliverWebhook(opts.pool, sub, "webhook.test", payload, {
        allowLocal: opts.allowLocalWebhooks,
        retryDelaysMs: opts.retryDelaysMs,
      });
    },
  );

  app.get(
    "/api/v1/webhooks/:id/deliveries",
    {
      schema: {
        tags: ["Webhooks"],
        summary: "List recent webhook delivery logs",
        description: "Returns recent delivery attempts for debugging a webhook subscription.",
        security: [{ AdminApiKey: [] }],
        params: z.object({
          id: z.string().uuid(),
        }),
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
        response: {
          200: z.object({
            data: z.array(DeliverySchema),
          }),
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { limit } = request.query;

      const existsRes = await opts.pool.query<{ exists: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM webhook_subscriptions WHERE id = $1) AS exists",
        [id],
      );
      if (!existsRes.rows[0]?.exists) {
        throw new NotFoundError(`Webhook subscription '${id}' not found.`);
      }

      const { rows } = await opts.pool.query<{
        id: string;
        subscription_id: string;
        ingestion_run_id: string | null;
        event_type: "parc.ingested" | "delta.ingested" | "webhook.test";
        payload: Record<string, unknown>;
        status: "pending" | "delivered" | "failed";
        attempt_count: number;
        http_status: number | null;
        response_snippet: string | null;
        last_error: string | null;
        created_at: Date;
        delivered_at: Date | null;
      }>(
        `SELECT
           id, subscription_id, ingestion_run_id, event_type, payload,
           status, attempt_count, http_status, response_snippet, last_error,
           created_at, delivered_at
         FROM webhook_deliveries
         WHERE subscription_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [id, limit],
      );

      return {
        data: rows.map((r) => ({
          id: Number(r.id),
          subscription_id: r.subscription_id,
          ingestion_run_id: r.ingestion_run_id !== null ? Number(r.ingestion_run_id) : null,
          event_type: r.event_type,
          payload: r.payload,
          status: r.status,
          attempt_count: r.attempt_count,
          http_status: r.http_status,
          response_snippet: r.response_snippet,
          last_error: r.last_error,
          created_at: r.created_at.toISOString(),
          delivered_at: r.delivered_at ? r.delivered_at.toISOString() : null,
        })),
      };
    },
  );
};
