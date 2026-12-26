import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type pg from "pg";
import { z } from "zod";
import { BadRequestError } from "../lib/errors.js";
import {
  FUEL_GROUPS,
  MONTH_REGEX,
  OPERATION_CODES,
  resolveMonth,
  roundPct,
  setSnapshotCacheHeaders,
} from "../lib/months.js";

interface BrandsRouteOptions {
  pool: pg.Pool;
}

export const brandsRoutes: FastifyPluginAsync<BrandsRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api/v1/brands",
    {
      schema: {
        tags: ["Brands"],
        summary: "Ranked brand leaderboard with merged raw variants",
        description:
          "Ranks normalized brands across either the active fleet (`parc`) or monthly delta operations (`delta`) and returns `raw_variants` showing which dirty `brand_raw` strings merged into each canonical brand.",
        querystring: z.object({
          dataset: z.enum(["parc", "delta"]).default("parc"),
          month: z.string().regex(MONTH_REGEX, "Expected YYYY-MM format").optional(),
          category_eu: z.string().trim().min(1).max(16).optional(),
          fuel_group: z.enum(FUEL_GROUPS).optional(),
          operation_code: z.enum(OPERATION_CODES).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
        }),
        response: {
          200: z.object({
            dataset: z.enum(["parc", "delta"]),
            month: z.string(),
            total_matched: z.number().int(),
            data: z.array(
              z.object({
                rank: z.number().int(),
                brand_normalized: z.string(),
                count: z.number().int(),
                pct_share: z.number(),
                raw_variants: z.array(z.string()),
              }),
            ),
          }),
        },
      },
    },
    async (request, reply) => {
      const {
        dataset,
        month: requestedMonth,
        category_eu,
        fuel_group,
        operation_code,
        limit,
      } = request.query;

      if (dataset === "parc" && operation_code) {
        throw new BadRequestError("`operation_code` filter is only valid when `dataset=delta`.");
      }

      const month = await resolveMonth(opts.pool, dataset, requestedMonth);
      setSnapshotCacheHeaders(reply, requestedMonth);

      const mvTable = dataset === "parc" ? "mv_parc_summary" : "mv_delta_summary";
      const baseTable = dataset === "parc" ? "parc_vehicles" : "delta_operations";
      const monthCol = dataset === "parc" ? "snapshot_month" : "operation_month";
      const countCol = dataset === "parc" ? "vehicle_count" : "operation_count";
      const catFilter = category_eu ? category_eu.toUpperCase() : null;

      const conditions = [`${monthCol} = $1`, "brand_normalized IS NOT NULL"];
      const params: unknown[] = [month];

      if (catFilter) {
        params.push(catFilter);
        conditions.push(`category_eu = $${params.length}`);
      }
      if (fuel_group) {
        params.push(fuel_group);
        conditions.push(`fuel_group = $${params.length}`);
      }
      if (dataset === "delta" && operation_code) {
        params.push(operation_code);
        conditions.push(`operation_code = $${params.length}`);
      }

      const whereClause = `WHERE ${conditions.join(" AND ")}`;

      const [totalRes, rankedRes] = await Promise.all([
        opts.pool.query<{ total: string }>(
          `SELECT COALESCE(SUM(${countCol}), 0)::BIGINT AS total
           FROM ${mvTable}
           ${whereClause}`,
          params,
        ),
        opts.pool.query<{ brand_normalized: string; count: string }>(
          `SELECT brand_normalized, SUM(${countCol})::BIGINT AS count
           FROM ${mvTable}
           ${whereClause}
           GROUP BY brand_normalized
           ORDER BY count DESC
           LIMIT $${params.length + 1}`,
          [...params, limit],
        ),
      ]);

      const totalMatched = Number(totalRes.rows[0]?.total ?? 0);
      const topBrandNames = rankedRes.rows.map((r) => r.brand_normalized);

      const variantsMap = new Map<string, string[]>();
      if (topBrandNames.length > 0) {
        const varRes = await opts.pool.query<{
          brand_normalized: string;
          raw_variants: string[];
        }>(
          `SELECT
             brand_normalized,
             ARRAY_AGG(DISTINCT brand_raw ORDER BY brand_raw) AS raw_variants
           FROM ${baseTable}
           WHERE ${monthCol} = $1
             AND brand_normalized = ANY($2::text[])
             AND brand_raw IS NOT NULL
           GROUP BY brand_normalized`,
          [month, topBrandNames],
        );
        for (const row of varRes.rows) {
          variantsMap.set(row.brand_normalized, row.raw_variants);
        }
      }

      return {
        dataset,
        month,
        total_matched: totalMatched,
        data: rankedRes.rows.map((row, idx) => {
          const count = Number(row.count);
          return {
            rank: idx + 1,
            brand_normalized: row.brand_normalized,
            count,
            pct_share: roundPct(count, totalMatched),
            raw_variants: variantsMap.get(row.brand_normalized) ?? [],
          };
        }),
      };
    },
  );
};
