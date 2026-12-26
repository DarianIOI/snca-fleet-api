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
import { normalizeBrand } from "../normalize.js";

interface ModelsRouteOptions {
  pool: pg.Pool;
}

export const modelsRoutes: FastifyPluginAsync<ModelsRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api/v1/models",
    {
      schema: {
        tags: ["Models"],
        summary: "Ranked top vehicle models",
        description:
          "Queries the pre-aggregated `mv_parc_models` or `mv_delta_models` materialized views for fast top normalized `(brand_normalized, model_normalized)` rankings, filterable by fuel group, EU category, brand, and delta operation code.",
        querystring: z.object({
          dataset: z.enum(["parc", "delta"]).default("parc"),
          month: z.string().regex(MONTH_REGEX, "Expected YYYY-MM format").optional(),
          fuel_group: z.enum(FUEL_GROUPS).optional(),
          category_eu: z.string().trim().min(1).max(16).optional(),
          brand: z.string().trim().min(1).max(100).optional(),
          operation_code: z.enum(OPERATION_CODES).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(10),
        }),
        response: {
          200: z.object({
            dataset: z.enum(["parc", "delta"]),
            month: z.string(),
            filters: z.object({
              fuel_group: z.string().nullable(),
              category_eu: z.string().nullable(),
              brand: z.string().nullable(),
              operation_code: z.string().nullable(),
            }),
            total_matched: z.number().int(),
            data: z.array(
              z.object({
                rank: z.number().int(),
                brand_normalized: z.string(),
                model_normalized: z.string(),
                count: z.number().int(),
                pct_share: z.number(),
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
        fuel_group,
        category_eu,
        brand,
        operation_code,
        limit,
      } = request.query;

      if (dataset === "parc" && operation_code) {
        throw new BadRequestError("`operation_code` filter is only valid when `dataset=delta`.");
      }

      const month = await resolveMonth(opts.pool, dataset, requestedMonth);
      setSnapshotCacheHeaders(reply, requestedMonth);

      const mvTable = dataset === "parc" ? "mv_parc_models" : "mv_delta_models";
      const monthCol = dataset === "parc" ? "snapshot_month" : "operation_month";
      const countCol = dataset === "parc" ? "vehicle_count" : "operation_count";
      const catFilter = category_eu ? category_eu.toUpperCase() : null;
      const brandFilter = brand ? normalizeBrand(brand) : null;
      const unmatchedBrandPlaceholder = brand !== undefined && brandFilter === null;

      const conditions = [`${monthCol} = $1`];
      const params: unknown[] = [month];

      if (unmatchedBrandPlaceholder) {
        conditions.push("1 = 0");
      } else {
        if (fuel_group) {
          params.push(fuel_group);
          conditions.push(`fuel_group = $${params.length}`);
        }
        if (catFilter) {
          params.push(catFilter);
          conditions.push(`category_eu = $${params.length}`);
        }
        if (brandFilter) {
          params.push(brandFilter);
          conditions.push(`brand_normalized = $${params.length}`);
        }
        if (dataset === "delta" && operation_code) {
          params.push(operation_code);
          conditions.push(`operation_code = $${params.length}`);
        }
      }

      const whereClause = `WHERE ${conditions.join(" AND ")}`;

      const [totalRes, rankedRes] = await Promise.all([
        opts.pool.query<{ total: string }>(
          `SELECT COALESCE(SUM(${countCol}), 0)::BIGINT AS total
           FROM ${mvTable}
           ${whereClause}`,
          params,
        ),
        opts.pool.query<{
          brand_normalized: string;
          model_normalized: string;
          count: string;
        }>(
          `SELECT brand_normalized, model_normalized, SUM(${countCol})::BIGINT AS count
           FROM ${mvTable}
           ${whereClause}
           GROUP BY brand_normalized, model_normalized
           ORDER BY count DESC, brand_normalized ASC, model_normalized ASC
           LIMIT $${params.length + 1}`,
          [...params, limit],
        ),
      ]);

      const totalMatched = Number(totalRes.rows[0]?.total ?? 0);

      return {
        dataset,
        month,
        filters: {
          fuel_group: fuel_group ?? null,
          category_eu: catFilter,
          brand: brandFilter,
          operation_code: dataset === "delta" ? (operation_code ?? null) : null,
        },
        total_matched: totalMatched,
        data: rankedRes.rows.map((row, idx) => {
          const count = Number(row.count);
          return {
            rank: idx + 1,
            brand_normalized: row.brand_normalized,
            model_normalized: row.model_normalized,
            count,
            pct_share: roundPct(count, totalMatched),
          };
        }),
      };
    },
  );
};
