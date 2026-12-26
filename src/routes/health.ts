import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type pg from "pg";
import { z } from "zod";

interface HealthRouteOptions {
  pool: pg.Pool;
}

const DatasetSnapshotSchema = z.object({
  month: z.string().nullable(),
  row_count: z.number().int(),
  completed_at: z.string().nullable(),
});

export const healthRoutes: FastifyPluginAsync<HealthRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/health",
    {
      schema: {
        tags: ["Health"],
        summary: "Service & database health check",
        description:
          "Verifies PostgreSQL connectivity and reports the latest completed full ingestion snapshot for both Parc Automobile and Opérations Delta.",
        response: {
          200: z.object({
            status: z.literal("ok"),
            database: z.literal("connected"),
            timestamp: z.string(),
            latest: z.object({
              parc: DatasetSnapshotSchema,
              delta: DatasetSnapshotSchema,
            }),
          }),
        },
      },
    },
    async () => {
      await opts.pool.query("SELECT 1");

      const { rows } = await opts.pool.query<{
        dataset_type: "parc" | "delta";
        period_month: string;
        row_count: number;
        completed_at: Date | null;
      }>(`
        SELECT DISTINCT ON (dataset_type)
          dataset_type,
          period_month,
          row_count,
          completed_at
        FROM ingestion_runs
        WHERE status = 'completed'
          AND row_limit IS NULL
        ORDER BY dataset_type, period_month DESC, completed_at DESC
      `);

      const byType = new Map(rows.map((r) => [r.dataset_type, r]));
      const parc = byType.get("parc");
      const delta = byType.get("delta");

      return {
        status: "ok" as const,
        database: "connected" as const,
        timestamp: new Date().toISOString(),
        latest: {
          parc: {
            month: parc ? parc.period_month.trim() : null,
            row_count: parc ? Number(parc.row_count) : 0,
            completed_at: parc?.completed_at ? parc.completed_at.toISOString() : null,
          },
          delta: {
            month: delta ? delta.period_month.trim() : null,
            row_count: delta ? Number(delta.row_count) : 0,
            completed_at: delta?.completed_at ? delta.completed_at.toISOString() : null,
          },
        },
      };
    },
  );
};
