import type { FastifyReply } from "fastify";
import type pg from "pg";
import { NotFoundError } from "./errors.js";

export type DatasetType = "parc" | "delta";

export const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export const FUEL_GROUPS = [
  "BEV",
  "PHEV",
  "HEV",
  "PETROL",
  "DIESEL",
  "GAS_ALT",
  "OTHER",
  "UNKNOWN",
] as const;

export const OPERATION_CODES = ["N", "I", "T", "H", "E", "E1"] as const;

export async function resolveMonth(
  pool: pg.Pool,
  dataset: DatasetType,
  requestedMonth?: string,
): Promise<string> {
  const mvTable = dataset === "parc" ? "mv_parc_summary" : "mv_delta_summary";
  const monthCol = dataset === "parc" ? "snapshot_month" : "operation_month";

  if (requestedMonth) {
    const check = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM ${mvTable} WHERE ${monthCol} = $1
       ) AS exists`,
      [requestedMonth],
    );
    if (!check.rows[0]?.exists) {
      throw new NotFoundError(
        `No ${dataset} data found for month '${requestedMonth}'. Check /api/v1/meta/months for available periods.`,
      );
    }
    return requestedMonth;
  }

  const latestRun = await pool.query<{ period_month: string }>(
    `SELECT period_month
     FROM ingestion_runs
     WHERE dataset_type = $1
       AND status = 'completed'
       AND row_limit IS NULL
     ORDER BY period_month DESC, completed_at DESC
     LIMIT 1`,
    [dataset],
  );
  if (latestRun.rows[0]?.period_month) {
    return latestRun.rows[0].period_month.trim();
  }

  const fallback = await pool.query<{ latest_month: string | null }>(
    `SELECT MAX(${monthCol}) AS latest_month FROM ${mvTable}`,
  );
  if (fallback.rows[0]?.latest_month) {
    return fallback.rows[0].latest_month.trim();
  }

  throw new NotFoundError(`No completed ${dataset} ingestion data available yet.`);
}

export function setSnapshotCacheHeaders(reply: FastifyReply, explicitMonth?: string): void {
  if (explicitMonth) {
    reply.header("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
  } else {
    reply.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
  }
}

export function toNumberOrNull(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

export function roundPct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Number(((part / total) * 100).toFixed(2));
}
