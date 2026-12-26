import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type pg from "pg";
import { z } from "zod";
import {
  FUEL_GROUPS,
  MONTH_REGEX,
  OPERATION_CODES,
  resolveMonth,
  roundPct,
  setSnapshotCacheHeaders,
  toNumberOrNull,
} from "../lib/months.js";
import { normalizeBrand } from "../normalize.js";

interface StatsRouteOptions {
  pool: pg.Pool;
}

export const statsRoutes: FastifyPluginAsync<StatsRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api/v1/stats/fleet",
    {
      schema: {
        tags: ["Statistics"],
        summary: "Active fleet overview (Parc Automobile)",
        description:
          "Queries the pre-aggregated `mv_parc_summary` materialized view for instant breakdowns by fuel group, operational leasing share, weighted powertrain averages, and top 10 brands.",
        querystring: z.object({
          month: z.string().regex(MONTH_REGEX, "Expected YYYY-MM format").optional(),
          category_eu: z.string().trim().min(1).max(16).optional(),
          brand: z.string().trim().min(1).max(100).optional(),
        }),
        response: {
          200: z.object({
            month: z.string(),
            filters: z.object({
              category_eu: z.string().nullable(),
              brand: z.string().nullable(),
            }),
            total_vehicles: z.number().int(),
            leasing: z.object({
              operational_leasing_count: z.number().int(),
              operational_leasing_pct: z.number(),
            }),
            averages: z.object({
              power_kw: z.number().nullable(),
              co2_wltp_g_km: z.number().nullable(),
              electric_range_km: z.number().nullable(),
            }),
            by_fuel_group: z.array(
              z.object({
                fuel_group: z.string(),
                vehicles: z.number().int(),
                pct_share: z.number(),
              }),
            ),
            top_brands: z.array(
              z.object({
                brand_normalized: z.string(),
                vehicles: z.number().int(),
                pct_share: z.number(),
              }),
            ),
          }),
        },
      },
    },
    async (request, reply) => {
      const { month: requestedMonth, category_eu, brand } = request.query;
      const month = await resolveMonth(opts.pool, "parc", requestedMonth);
      setSnapshotCacheHeaders(reply, requestedMonth);

      const catFilter = category_eu ? category_eu.toUpperCase() : null;
      const brandFilter = brand ? normalizeBrand(brand) : null;
      const unmatchedBrandPlaceholder = brand !== undefined && brandFilter === null;

      const conditions = ["snapshot_month = $1"];
      const params: unknown[] = [month];

      if (unmatchedBrandPlaceholder) {
        conditions.push("1 = 0");
      } else {
        if (catFilter) {
          params.push(catFilter);
          conditions.push(`category_eu = $${params.length}`);
        }
        if (brandFilter) {
          params.push(brandFilter);
          conditions.push(`brand_normalized = $${params.length}`);
        }
      }

      const whereClause = `WHERE ${conditions.join(" AND ")}`;

      const [totalsRes, fuelRes, brandRes] = await Promise.all([
        opts.pool.query<{
          total_vehicles: string;
          leasing_count: string;
          avg_power_kw: string | null;
          avg_co2_wltp: string | null;
          avg_electric_range_km: string | null;
        }>(
          `SELECT
             COALESCE(SUM(vehicle_count), 0)::BIGINT AS total_vehicles,
             COALESCE(SUM(vehicle_count) FILTER (WHERE is_leasing_operational = true), 0)::BIGINT AS leasing_count,
             ROUND(
               SUM(avg_power_kw * vehicle_count) FILTER (WHERE avg_power_kw IS NOT NULL)
               / NULLIF(SUM(vehicle_count) FILTER (WHERE avg_power_kw IS NOT NULL), 0),
               2
             ) AS avg_power_kw,
             ROUND(
               SUM(avg_co2_wltp * vehicle_count) FILTER (WHERE avg_co2_wltp IS NOT NULL)
               / NULLIF(SUM(vehicle_count) FILTER (WHERE avg_co2_wltp IS NOT NULL), 0),
               2
             ) AS avg_co2_wltp,
             ROUND(
               SUM(avg_electric_range_km * vehicle_count) FILTER (WHERE avg_electric_range_km IS NOT NULL)
               / NULLIF(SUM(vehicle_count) FILTER (WHERE avg_electric_range_km IS NOT NULL), 0),
               2
             ) AS avg_electric_range_km
           FROM mv_parc_summary
           ${whereClause}`,
          params,
        ),
        opts.pool.query<{ fuel_group: string; vehicles: string }>(
          `SELECT fuel_group, SUM(vehicle_count)::BIGINT AS vehicles
           FROM mv_parc_summary
           ${whereClause}
           GROUP BY fuel_group
           ORDER BY vehicles DESC`,
          params,
        ),
        opts.pool.query<{ brand_normalized: string; vehicles: string }>(
          `SELECT brand_normalized, SUM(vehicle_count)::BIGINT AS vehicles
           FROM mv_parc_summary
           ${whereClause} AND brand_normalized IS NOT NULL
           GROUP BY brand_normalized
           ORDER BY vehicles DESC
           LIMIT 10`,
          params,
        ),
      ]);

      const totals = totalsRes.rows[0];
      const totalVehicles = Number(totals?.total_vehicles ?? 0);
      const leasingCount = Number(totals?.leasing_count ?? 0);

      return {
        month,
        filters: {
          category_eu: catFilter,
          brand: brandFilter,
        },
        total_vehicles: totalVehicles,
        leasing: {
          operational_leasing_count: leasingCount,
          operational_leasing_pct: roundPct(leasingCount, totalVehicles),
        },
        averages: {
          power_kw: toNumberOrNull(totals?.avg_power_kw),
          co2_wltp_g_km: toNumberOrNull(totals?.avg_co2_wltp),
          electric_range_km: toNumberOrNull(totals?.avg_electric_range_km),
        },
        by_fuel_group: fuelRes.rows.map((r) => {
          const vehicles = Number(r.vehicles);
          return {
            fuel_group: r.fuel_group,
            vehicles,
            pct_share: roundPct(vehicles, totalVehicles),
          };
        }),
        top_brands: brandRes.rows.map((r) => {
          const vehicles = Number(r.vehicles);
          return {
            brand_normalized: r.brand_normalized,
            vehicles,
            pct_share: roundPct(vehicles, totalVehicles),
          };
        }),
      };
    },
  );

  app.get(
    "/api/v1/stats/deltas",
    {
      schema: {
        tags: ["Statistics"],
        summary: "Monthly vehicle operations overview (Opérations Delta)",
        description:
          "Queries the pre-aggregated `mv_delta_summary` materialized view for monthly registrations/transfers/exports/deregistrations by operation code, fuel group, and plug-in EV market share (`BEV` + `PHEV`).",
        querystring: z.object({
          month: z.string().regex(MONTH_REGEX, "Expected YYYY-MM format").optional(),
          operation_code: z.enum(OPERATION_CODES).optional(),
          category_eu: z.string().trim().min(1).max(16).optional(),
          brand: z.string().trim().min(1).max(100).optional(),
        }),
        response: {
          200: z.object({
            month: z.string(),
            filters: z.object({
              operation_code: z.string().nullable(),
              category_eu: z.string().nullable(),
              brand: z.string().nullable(),
            }),
            total_operations: z.number().int(),
            ev_share: z.object({
              bev_count: z.number().int(),
              bev_pct: z.number(),
              phev_count: z.number().int(),
              phev_pct: z.number(),
              combined_plugin_count: z.number().int(),
              combined_plugin_pct: z.number(),
            }),
            by_operation_code: z.array(
              z.object({
                operation_code: z.string(),
                operations: z.number().int(),
                pct_share: z.number(),
              }),
            ),
            by_fuel_group: z.array(
              z.object({
                fuel_group: z.enum(FUEL_GROUPS),
                operations: z.number().int(),
                pct_share: z.number(),
              }),
            ),
          }),
        },
      },
    },
    async (request, reply) => {
      const { month: requestedMonth, operation_code, category_eu, brand } = request.query;
      const month = await resolveMonth(opts.pool, "delta", requestedMonth);
      setSnapshotCacheHeaders(reply, requestedMonth);

      const catFilter = category_eu ? category_eu.toUpperCase() : null;
      const brandFilter = brand ? normalizeBrand(brand) : null;
      const unmatchedBrandPlaceholder = brand !== undefined && brandFilter === null;

      const conditions = ["operation_month = $1"];
      const params: unknown[] = [month];

      if (unmatchedBrandPlaceholder) {
        conditions.push("1 = 0");
      } else {
        if (operation_code) {
          params.push(operation_code);
          conditions.push(`operation_code = $${params.length}`);
        }
        if (catFilter) {
          params.push(catFilter);
          conditions.push(`category_eu = $${params.length}`);
        }
        if (brandFilter) {
          params.push(brandFilter);
          conditions.push(`brand_normalized = $${params.length}`);
        }
      }

      const whereClause = `WHERE ${conditions.join(" AND ")}`;

      const [opRes, fuelRes] = await Promise.all([
        opts.pool.query<{ operation_code: string; operations: string }>(
          `SELECT operation_code, SUM(operation_count)::BIGINT AS operations
           FROM mv_delta_summary
           ${whereClause}
           GROUP BY operation_code
           ORDER BY operations DESC`,
          params,
        ),
        opts.pool.query<{ fuel_group: (typeof FUEL_GROUPS)[number]; operations: string }>(
          `SELECT fuel_group, SUM(operation_count)::BIGINT AS operations
           FROM mv_delta_summary
           ${whereClause}
           GROUP BY fuel_group
           ORDER BY operations DESC`,
          params,
        ),
      ]);

      const totalOperations = opRes.rows.reduce((sum, r) => sum + Number(r.operations), 0);
      const fuelMap = new Map(fuelRes.rows.map((r) => [r.fuel_group, Number(r.operations)]));
      const bevCount = fuelMap.get("BEV") ?? 0;
      const phevCount = fuelMap.get("PHEV") ?? 0;
      const combinedCount = bevCount + phevCount;

      return {
        month,
        filters: {
          operation_code: operation_code ?? null,
          category_eu: catFilter,
          brand: brandFilter,
        },
        total_operations: totalOperations,
        ev_share: {
          bev_count: bevCount,
          bev_pct: roundPct(bevCount, totalOperations),
          phev_count: phevCount,
          phev_pct: roundPct(phevCount, totalOperations),
          combined_plugin_count: combinedCount,
          combined_plugin_pct: roundPct(combinedCount, totalOperations),
        },
        by_operation_code: opRes.rows.map((r) => {
          const operations = Number(r.operations);
          return {
            operation_code: r.operation_code,
            operations,
            pct_share: roundPct(operations, totalOperations),
          };
        }),
        by_fuel_group: fuelRes.rows.map((r) => {
          const operations = Number(r.operations);
          return {
            fuel_group: r.fuel_group,
            operations,
            pct_share: roundPct(operations, totalOperations),
          };
        }),
      };
    },
  );
};
