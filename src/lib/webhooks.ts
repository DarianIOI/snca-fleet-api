import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import type pg from "pg";
import { BadRequestError } from "./errors.js";
import { roundPct } from "./months.js";

export type WebhookFormat = "json" | "discord";
export type WebhookEventType = "parc.ingested" | "delta.ingested";
export type DeliveryEventType = WebhookEventType | "webhook.test";

export const WEBHOOK_FORMATS = ["json", "discord"] as const;
export const WEBHOOK_EVENTS = ["parc.ingested", "delta.ingested"] as const;

export interface WebhookSubscriptionRow {
  id: string;
  name: string;
  target_url: string;
  format: WebhookFormat;
  events: WebhookEventType[];
  secret: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface WebhookDeliveryResult {
  delivery_id: number;
  subscription_id: string;
  event_type: DeliveryEventType;
  status: "delivered" | "failed";
  attempt_count: number;
  http_status: number | null;
  response_snippet: string | null;
  last_error: string | null;
  latency_ms: number;
  delivered_at: string | null;
}

export interface DispatchSummary {
  event_type: WebhookEventType;
  period_month: string;
  matched_subscriptions: number;
  delivered: number;
  failed: number;
  deliveries: WebhookDeliveryResult[];
}

export interface DeliverOptions {
  allowLocal?: boolean;
  timeoutMs?: number;
  maxAttempts?: number;
  retryDelaysMs?: number[];
  ingestionRunId?: number | null;
}

const DEFAULT_RETRY_DELAYS_MS = [2000, 10000];
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_RESPONSE_SNIPPET = 500;

export function generateWebhookSecret(): string {
  return randomBytes(32).toString("hex");
}

export function maskWebhookSecret(secret: string): string {
  if (secret.length <= 4) return "whsec_****";
  return `whsec_****${secret.slice(-4)}`;
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
  signatureHeader: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expected = signWebhookPayload(secret, timestamp, rawBody);
  return constantTimeEquals(expected, signatureHeader);
}

function parseRetryDelaysFromEnv(): number[] {
  const raw = process.env.WEBHOOK_RETRY_DELAYS_MS;
  if (!raw) return DEFAULT_RETRY_DELAYS_MS;
  const parsed = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length > 0 ? parsed : DEFAULT_RETRY_DELAYS_MS;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateIpv4(ip);
  }
  if (version === 6) {
    if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
      return true;
    }
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) {
        return isPrivateIpv4(mapped);
      }
      // Hex IPv4-mapped form e.g. ::ffff:7f00:1
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
        }
      }
      return true;
    }
    // Unique local fc00::/7 (fc.. or fd..) and link-local fe80::/10 (fe8.. feb..)
    if (/^f[cd]/i.test(ip) || /^fe[89ab]/i.test(ip)) {
      return true;
    }
    return false;
  }
  return false;
}

/**
 * SSRF Guard for outbound webhook targets.
 * Blocks non-HTTPS URLs and private/loopback/link-local IPs unless allowLocal=true.
 */
export async function validateWebhookUrl(
  rawUrl: string,
  options?: { allowLocal?: boolean; resolveDns?: boolean },
): Promise<URL> {
  const allowLocal = options?.allowLocal ?? process.env.ALLOW_LOCAL_WEBHOOKS === "true";

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestError("Invalid webhook target_url.");
  }

  if (parsed.username || parsed.password) {
    throw new BadRequestError("Webhook target_url must not contain embedded credentials.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new BadRequestError("Webhook target_url must use https:// (or http:// only when local webhooks are enabled).");
  }

  if (parsed.protocol === "http:" && !allowLocal) {
    throw new BadRequestError("Webhook target_url must use https:// when ALLOW_LOCAL_WEBHOOKS is false.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw new BadRequestError("Webhook target_url must include a valid hostname.");
  }

  if (!allowLocal) {
    if (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local")
    ) {
      throw new BadRequestError(`Blocked webhook target hostname '${hostname}' (SSRF protection).`);
    }

    if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
      throw new BadRequestError(`Blocked private or reserved IP address '${hostname}' (SSRF protection).`);
    }

    if (options?.resolveDns !== false && net.isIP(hostname) === 0) {
      const addresses = await dns.lookup(hostname, { all: true });
      for (const addr of addresses) {
        if (isPrivateOrReservedIp(addr.address)) {
          throw new BadRequestError(
            `Webhook hostname '${hostname}' resolved to blocked IP '${addr.address}' (SSRF protection).`,
          );
        }
      }
    }
  }

  return parsed;
}

export async function buildParcIngestedPayload(
  pool: pg.Pool,
  periodMonth: string,
  ingestionRunId: number | null,
): Promise<Record<string, unknown>> {
  const [totalsRes, fuelRes, brandRes] = await Promise.all([
    pool.query<{
      total_vehicles: string;
      leasing_count: string;
      bev_count: string;
      phev_count: string;
    }>(
      `SELECT
         COALESCE(SUM(vehicle_count), 0)::BIGINT AS total_vehicles,
         COALESCE(SUM(vehicle_count) FILTER (WHERE is_leasing_operational = true), 0)::BIGINT AS leasing_count,
         COALESCE(SUM(vehicle_count) FILTER (WHERE fuel_group = 'BEV'), 0)::BIGINT AS bev_count,
         COALESCE(SUM(vehicle_count) FILTER (WHERE fuel_group = 'PHEV'), 0)::BIGINT AS phev_count
       FROM mv_parc_summary
       WHERE snapshot_month = $1`,
      [periodMonth],
    ),
    pool.query<{ fuel_group: string; vehicles: string }>(
      `SELECT fuel_group, SUM(vehicle_count)::BIGINT AS vehicles
       FROM mv_parc_summary
       WHERE snapshot_month = $1
       GROUP BY fuel_group
       ORDER BY vehicles DESC`,
      [periodMonth],
    ),
    pool.query<{ brand_normalized: string; vehicles: string }>(
      `SELECT brand_normalized, SUM(vehicle_count)::BIGINT AS vehicles
       FROM mv_parc_summary
       WHERE snapshot_month = $1 AND brand_normalized IS NOT NULL
       GROUP BY brand_normalized
       ORDER BY vehicles DESC
       LIMIT 3`,
      [periodMonth],
    ),
  ]);

  const t = totalsRes.rows[0];
  const totalVehicles = Number(t?.total_vehicles ?? 0);
  const leasingCount = Number(t?.leasing_count ?? 0);
  const bevCount = Number(t?.bev_count ?? 0);
  const phevCount = Number(t?.phev_count ?? 0);

  return {
    event: "parc.ingested",
    dataset: "parc",
    period_month: periodMonth,
    ingestion_run_id: ingestionRunId,
    emitted_at: new Date().toISOString(),
    summary: {
      total_vehicles: totalVehicles,
      bev_count: bevCount,
      bev_pct: roundPct(bevCount, totalVehicles),
      phev_count: phevCount,
      phev_pct: roundPct(phevCount, totalVehicles),
      operational_leasing_count: leasingCount,
      operational_leasing_pct: roundPct(leasingCount, totalVehicles),
      by_fuel_group: fuelRes.rows.map((r) => ({
        fuel_group: r.fuel_group,
        vehicles: Number(r.vehicles),
        pct_share: roundPct(Number(r.vehicles), totalVehicles),
      })),
      top_brands: brandRes.rows.map((r) => ({
        brand_normalized: r.brand_normalized,
        vehicles: Number(r.vehicles),
        pct_share: roundPct(Number(r.vehicles), totalVehicles),
      })),
    },
  };
}

export async function buildDeltaIngestedPayload(
  pool: pg.Pool,
  periodMonth: string,
  ingestionRunId: number | null,
): Promise<Record<string, unknown>> {
  const [opRes, m1FuelRes, topBrandRes] = await Promise.all([
    pool.query<{ operation_code: string; operations: string }>(
      `SELECT operation_code, SUM(operation_count)::BIGINT AS operations
       FROM mv_delta_summary
       WHERE operation_month = $1
       GROUP BY operation_code
       ORDER BY operations DESC`,
      [periodMonth],
    ),
    pool.query<{ fuel_group: string; registrations: string }>(
      `SELECT fuel_group, SUM(operation_count)::BIGINT AS registrations
       FROM mv_delta_summary
       WHERE operation_month = $1
         AND operation_code = 'N'
         AND category_eu = 'M1'
       GROUP BY fuel_group
       ORDER BY registrations DESC`,
      [periodMonth],
    ),
    pool.query<{ brand_normalized: string; registrations: string }>(
      `SELECT brand_normalized, SUM(operation_count)::BIGINT AS registrations
       FROM mv_delta_summary
       WHERE operation_month = $1
         AND operation_code = 'N'
         AND category_eu = 'M1'
         AND brand_normalized IS NOT NULL
       GROUP BY brand_normalized
       ORDER BY registrations DESC
       LIMIT 3`,
      [periodMonth],
    ),
  ]);

  const totalOperations = opRes.rows.reduce((sum, r) => sum + Number(r.operations), 0);
  const m1Total = m1FuelRes.rows.reduce((sum, r) => sum + Number(r.registrations), 0);
  const m1FuelMap = new Map(m1FuelRes.rows.map((r) => [r.fuel_group, Number(r.registrations)]));
  const bevCount = m1FuelMap.get("BEV") ?? 0;
  const phevCount = m1FuelMap.get("PHEV") ?? 0;
  const combinedCount = bevCount + phevCount;

  return {
    event: "delta.ingested",
    dataset: "delta",
    period_month: periodMonth,
    ingestion_run_id: ingestionRunId,
    emitted_at: new Date().toISOString(),
    summary: {
      total_operations: totalOperations,
      by_operation_code: opRes.rows.map((r) => ({
        operation_code: r.operation_code,
        operations: Number(r.operations),
        pct_share: roundPct(Number(r.operations), totalOperations),
      })),
      new_m1_registrations: {
        total: m1Total,
        bev_count: bevCount,
        bev_pct: roundPct(bevCount, m1Total),
        phev_count: phevCount,
        phev_pct: roundPct(phevCount, m1Total),
        combined_plugin_count: combinedCount,
        combined_plugin_pct: roundPct(combinedCount, m1Total),
        by_fuel_group: m1FuelRes.rows.map((r) => ({
          fuel_group: r.fuel_group,
          registrations: Number(r.registrations),
          pct_share: roundPct(Number(r.registrations), m1Total),
        })),
      },
      top_new_m1_brands: topBrandRes.rows.map((r) => ({
        brand_normalized: r.brand_normalized,
        registrations: Number(r.registrations),
        pct_share: roundPct(Number(r.registrations), m1Total),
      })),
    },
  };
}

export function buildTestPayload(subscription: Pick<WebhookSubscriptionRow, "id" | "name">): Record<string, unknown> {
  return {
    event: "webhook.test",
    subscription_id: subscription.id,
    subscription_name: subscription.name,
    message: "Test webhook delivery from SNCA Fleet & Delta Normalizer API.",
    emitted_at: new Date().toISOString(),
  };
}

export function formatDiscordEmbed(
  eventType: DeliveryEventType,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const timestamp = String(payload.emitted_at ?? new Date().toISOString());

  if (eventType === "parc.ingested") {
    const summary = payload.summary as {
      total_vehicles: number;
      bev_count: number;
      bev_pct: number;
      operational_leasing_pct: number;
      top_brands: Array<{ brand_normalized: string; vehicles: number }>;
    };
    const topBrands = summary.top_brands
      .map((b, i) => `${i + 1}. **${b.brand_normalized}** (${b.vehicles.toLocaleString()})`)
      .join("\n");

    return {
      username: "SNCA Fleet Watcher",
      embeds: [
        {
          title: `Parc Automobile Ingested — ${String(payload.period_month)}`,
          description: "New Luxembourg active fleet snapshot normalized and refreshed.",
          color: 0x2563eb,
          fields: [
            { name: "Total Vehicles", value: summary.total_vehicles.toLocaleString(), inline: true },
            {
              name: "BEV Fleet",
              value: `${summary.bev_count.toLocaleString()} (${summary.bev_pct}%)`,
              inline: true,
            },
            { name: "Op. Leasing", value: `${summary.operational_leasing_pct}%`, inline: true },
            { name: "Top 3 Brands", value: topBrands || "N/A", inline: false },
          ],
          timestamp,
        },
      ],
    };
  }

  if (eventType === "delta.ingested") {
    const summary = payload.summary as {
      total_operations: number;
      new_m1_registrations: {
        total: number;
        bev_count: number;
        bev_pct: number;
        combined_plugin_pct: number;
      };
      top_new_m1_brands: Array<{ brand_normalized: string; registrations: number }>;
    };
    const topBrands = summary.top_new_m1_brands
      .map((b, i) => `${i + 1}. **${b.brand_normalized}** (${b.registrations.toLocaleString()})`)
      .join("\n");

    return {
      username: "SNCA Fleet Watcher",
      embeds: [
        {
          title: `Opérations Delta Ingested — ${String(payload.period_month)}`,
          description: "New monthly Luxembourg vehicle operations normalized and refreshed.",
          color: 0x16a34a,
          fields: [
            {
              name: "Total Operations",
              value: summary.total_operations.toLocaleString(),
              inline: true,
            },
            {
              name: "New M1 BEV Share",
              value: `${summary.new_m1_registrations.bev_count.toLocaleString()} (${summary.new_m1_registrations.bev_pct}%)`,
              inline: true,
            },
            {
              name: "Plug-In Share (BEV+PHEV)",
              value: `${summary.new_m1_registrations.combined_plugin_pct}%`,
              inline: true,
            },
            { name: "Top 3 New M1 Brands", value: topBrands || "N/A", inline: false },
          ],
          timestamp,
        },
      ],
    };
  }

  return {
    username: "SNCA Fleet Watcher",
    embeds: [
      {
        title: "Webhook Test Delivery",
        description: String(payload.message ?? "Connectivity check passed."),
        color: 0x64748b,
        fields: [
          { name: "Subscription", value: String(payload.subscription_name ?? "N/A"), inline: true },
        ],
        timestamp,
      },
    ],
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export async function deliverWebhook(
  pool: pg.Pool,
  subscription: WebhookSubscriptionRow,
  eventType: DeliveryEventType,
  eventPayload: Record<string, unknown>,
  options?: DeliverOptions,
): Promise<WebhookDeliveryResult> {
  const allowLocal = options?.allowLocal ?? process.env.ALLOW_LOCAL_WEBHOOKS === "true";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxAttempts = options?.maxAttempts ?? 3;
  const retryDelaysMs = options?.retryDelaysMs ?? parseRetryDelaysFromEnv();
  const ingestionRunId = options?.ingestionRunId ?? null;

  const outboundPayload =
    subscription.format === "discord" ? formatDiscordEmbed(eventType, eventPayload) : eventPayload;

  const insertRes = await pool.query<{ id: string }>(
    `INSERT INTO webhook_deliveries
       (subscription_id, ingestion_run_id, event_type, payload, status, attempt_count)
     VALUES ($1, $2, $3, $4::jsonb, 'pending', 0)
     RETURNING id`,
    [subscription.id, ingestionRunId, eventType, JSON.stringify(outboundPayload)],
  );
  const deliveryId = Number(insertRes.rows[0].id);

  const startedAt = performance.now();
  let attemptCount = 0;
  let httpStatus: number | null = null;
  let responseSnippet: string | null = null;
  let lastError: string | null = null;
  let delivered = false;

  try {
    // Full SSRF validation including DNS resolution right before outbound fetch
    await validateWebhookUrl(subscription.target_url, { allowLocal, resolveDns: true });

    const rawBody = JSON.stringify(outboundPayload);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attemptCount = attempt;
      const timestamp = String(Math.floor(Date.now() / 1000));
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "snca-fleet-api-webhook/1.0",
      };

      if (subscription.format === "json") {
        headers["X-SNCA-Event"] = eventType;
        headers["X-SNCA-Delivery-Id"] = String(deliveryId);
        headers["X-SNCA-Timestamp"] = timestamp;
        headers["X-SNCA-Signature"] = signWebhookPayload(subscription.secret, timestamp, rawBody);
      }

      try {
        const res = await fetch(subscription.target_url, {
          method: "POST",
          headers,
          body: rawBody,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "manual",
        });

        httpStatus = res.status;
        const text = await res.text().catch(() => "");
        responseSnippet = text.length > 0 ? text.slice(0, MAX_RESPONSE_SNIPPET) : null;

        if (res.ok) {
          delivered = true;
          lastError = null;
          break;
        }

        lastError = `HTTP ${res.status}`;
        if (!isRetryableStatus(res.status)) {
          // Do not retry non-429 4xx or unexpected 3xx redirects
          break;
        }
      } catch (err) {
        httpStatus = null;
        responseSnippet = null;
        lastError = err instanceof Error ? err.message : String(err);
      }

      if (attempt < maxAttempts) {
        const delay = retryDelaysMs[attempt - 1] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 1000;
        if (delay > 0) {
          await sleep(delay);
        }
      }
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  }

  const finalStatus: "delivered" | "failed" = delivered ? "delivered" : "failed";
  const latencyMs = Math.round(performance.now() - startedAt);
  const deliveredAt = delivered ? new Date().toISOString() : null;

  await pool.query(
    `UPDATE webhook_deliveries
     SET status = $2,
         attempt_count = $3,
         http_status = $4,
         response_snippet = $5,
         last_error = $6,
         delivered_at = $7
     WHERE id = $1`,
    [deliveryId, finalStatus, attemptCount, httpStatus, responseSnippet, lastError, deliveredAt],
  );

  return {
    delivery_id: deliveryId,
    subscription_id: subscription.id,
    event_type: eventType,
    status: finalStatus,
    attempt_count: attemptCount,
    http_status: httpStatus,
    response_snippet: responseSnippet,
    last_error: lastError,
    latency_ms: latencyMs,
    delivered_at: deliveredAt,
  };
}

export async function dispatchEventWebhooks(
  pool: pg.Pool,
  eventType: WebhookEventType,
  periodMonth: string,
  ingestionRunId: number | null,
  options?: Omit<DeliverOptions, "ingestionRunId">,
): Promise<DispatchSummary> {
  const { rows: subscriptions } = await pool.query<WebhookSubscriptionRow>(
    `SELECT id, name, target_url, format, events, secret, is_active, created_at, updated_at
     FROM webhook_subscriptions
     WHERE is_active = true
       AND $1 = ANY(events)
     ORDER BY created_at ASC`,
    [eventType],
  );

  if (subscriptions.length === 0) {
    return {
      event_type: eventType,
      period_month: periodMonth,
      matched_subscriptions: 0,
      delivered: 0,
      failed: 0,
      deliveries: [],
    };
  }

  const payload =
    eventType === "parc.ingested"
      ? await buildParcIngestedPayload(pool, periodMonth, ingestionRunId)
      : await buildDeltaIngestedPayload(pool, periodMonth, ingestionRunId);

  const deliveries: WebhookDeliveryResult[] = [];
  for (const sub of subscriptions) {
    const result = await deliverWebhook(pool, sub, eventType, payload, {
      ...options,
      ingestionRunId,
    });
    deliveries.push(result);
  }

  const deliveredCount = deliveries.filter((d) => d.status === "delivered").length;
  return {
    event_type: eventType,
    period_month: periodMonth,
    matched_subscriptions: subscriptions.length,
    delivered: deliveredCount,
    failed: deliveries.length - deliveredCount,
    deliveries,
  };
}
