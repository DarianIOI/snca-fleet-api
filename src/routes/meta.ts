import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type pg from "pg";
import { z } from "zod";
import { toNumberOrNull } from "../lib/months.js";

interface MetaRouteOptions {
  pool: pg.Pool;
}

const RunItemSchema = z.object({
  id: z.number().int(),
  dataset_type: z.enum(["parc", "delta"]),
  period_month: z.string(),
  resource_filename: z.string(),
  resource_url: z.string(),
  source_last_modified: z.string().nullable(),
  status: z.enum(["running", "completed", "failed"]),
  row_limit: z.number().int().nullable(),
  row_count: z.number().int(),
  duration_ms: z.number().int().nullable(),
  peak_rss_mb: z.number().nullable(),
  error_message: z.string().nullable(),
  started_at: z.string(),
  completed_at: z.string().nullable(),
});

export const metaRoutes: FastifyPluginAsync<MetaRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api/v1/meta/runs",
    {
      schema: {
        tags: ["Metadata"],
        summary: "List ingestion audit runs",
        description: "Returns recent bulk XML ingestion runs recorded in `ingestion_runs`.",
        querystring: z.object({
          dataset: z.enum(["parc", "delta"]).optional(),
          status: z.enum(["running", "completed", "failed"]).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
        }),
        response: {
          200: z.object({
            data: z.array(RunItemSchema),
          }),
        },
      },
    },
    async (request) => {
      const { dataset, status, limit } = request.query;
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (dataset) {
        params.push(dataset);
        conditions.push(`dataset_type = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conditions.push(`status = $${params.length}`);
      }

      params.push(limit);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

      const { rows } = await opts.pool.query<{
        id: string;
        dataset_type: "parc" | "delta";
        period_month: string;
        resource_filename: string;
        resource_url: string;
        source_last_modified: Date | null;
        status: "running" | "completed" | "failed";
        row_limit: number | null;
        row_count: number;
        duration_ms: number | null;
        peak_rss_mb: string | null;
        error_message: string | null;
        started_at: Date;
        completed_at: Date | null;
      }>(
        `SELECT
           id, dataset_type, period_month, resource_filename, resource_url,
           source_last_modified, status, row_limit, row_count, duration_ms,
           peak_rss_mb, error_message, started_at, completed_at
         FROM ingestion_runs
         ${whereClause}
         ORDER BY id DESC
         LIMIT $${params.length}`,
        params,
      );

      return {
        data: rows.map((r) => ({
          id: Number(r.id),
          dataset_type: r.dataset_type,
          period_month: r.period_month.trim(),
          resource_filename: r.resource_filename,
          resource_url: r.resource_url,
          source_last_modified: r.source_last_modified ? r.source_last_modified.toISOString() : null,
          status: r.status,
          row_limit: r.row_limit,
          row_count: Number(r.row_count),
          duration_ms: r.duration_ms,
          peak_rss_mb: toNumberOrNull(r.peak_rss_mb),
          error_message: r.error_message,
          started_at: r.started_at.toISOString(),
          completed_at: r.completed_at ? r.completed_at.toISOString() : null,
        })),
      };
    },
  );

  app.get(
    "/api/v1/meta/months",
    {
      schema: {
        tags: ["Metadata"],
        summary: "List available snapshot and delta months",
        description:
          "Returns all ingested `snapshot_month` periods in `mv_parc_summary` and `operation_month` periods in `mv_delta_summary`, sorted newest first.",
        response: {
          200: z.object({
            parc_months: z.array(z.string()),
            delta_months: z.array(z.string()),
          }),
        },
      },
    },
    async () => {
      const [parcRes, deltaRes] = await Promise.all([
        opts.pool.query<{ month: string }>(
          "SELECT DISTINCT snapshot_month AS month FROM mv_parc_summary ORDER BY snapshot_month DESC",
        ),
        opts.pool.query<{ month: string }>(
          "SELECT DISTINCT operation_month AS month FROM mv_delta_summary ORDER BY operation_month DESC",
        ),
      ]);

      return {
        parc_months: parcRes.rows.map((r) => r.month.trim()),
        delta_months: deltaRes.rows.map((r) => r.month.trim()),
      };
    },
  );
};
