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
  setSnapshotCacheHeaders,
  toNumberOrNull,
} from "../lib/months.js";
import { normalizeBrand } from "../normalize.js";

interface VehiclesRouteOptions {
  pool: pg.Pool;
}

const PageMetaSchema = z.object({
  next_cursor: z.number().int().nullable(),
  has_more: z.boolean(),
  limit: z.number().int(),
});

const BaseVehicleSchema = z.object({
  id: z.number().int(),
  brand_normalized: z.string().nullable(),
  brand_raw: z.string().nullable(),
  model_normalized: z.string().nullable(),
  model_raw: z.string().nullable(),
  category_eu: z.string().nullable(),
  category_national_code: z.string().nullable(),
  bodywork_normalized: z.string().nullable(),
  color_normalized: z.string().nullable(),
  origin_country: z.string().nullable(),
  fuel_code: z.string().nullable(),
  fuel_label: z.string().nullable(),
  fuel_group: z.enum(FUEL_GROUPS),
  power_kw: z.number().nullable(),
  engine_capacity_cc: z.number().nullable(),
  cylinders: z.number().int().nullable(),
  co2_nedc_g_km: z.number().nullable(),
  co2_wltp_g_km: z.number().nullable(),
  electric_consumption_wh_km: z.number().nullable(),
  electric_range_km: z.number().nullable(),
  electric_net_power_kw: z.number().nullable(),
  euro_norm: z.string().nullable(),
  mass_running_order_kg: z.number().int().nullable(),
  mass_max_laden_kg: z.number().int().nullable(),
  seats_sitting: z.number().int().nullable(),
  keeper_type_code: z.string().nullable(),
  first_registration_date: z.string().nullable(),
  first_registration_lu_date: z.string().nullable(),
  owner_registration_date: z.string().nullable(),
  off_road_date: z.string().nullable(),
});

interface RawDbVehicleRow {
  id: string;
  brand_normalized: string | null;
  brand_raw: string | null;
  model_normalized: string | null;
  model_raw: string | null;
  category_eu: string | null;
  category_national_code: string | null;
  bodywork_normalized: string | null;
  color_normalized: string | null;
  origin_country: string | null;
  fuel_code: string | null;
  fuel_label: string | null;
  fuel_group: (typeof FUEL_GROUPS)[number];
  power_kw: string | null;
  engine_capacity_cc: string | null;
  cylinders: number | null;
  co2_nedc_g_km: string | null;
  co2_wltp_g_km: string | null;
  electric_consumption_wh_km: string | null;
  electric_range_km: string | null;
  electric_net_power_kw: string | null;
  euro_norm: string | null;
  mass_running_order_kg: number | null;
  mass_max_laden_kg: number | null;
  seats_sitting: number | null;
  keeper_type_code: string | null;
  first_registration_date: string | null;
  first_registration_lu_date: string | null;
  owner_registration_date: string | null;
  off_road_date: string | null;
  is_leasing_operational?: boolean | null;
  operation_code?: string;
}

const VEHICLE_SELECT_COLUMNS = `
  id,
  brand_normalized,
  brand_raw,
  model_normalized,
  model_raw,
  category_eu,
  category_national_code,
  bodywork_normalized,
  color_normalized,
  origin_country,
  fuel_code,
  fuel_label,
  fuel_group,
  power_kw,
  engine_capacity_cc,
  cylinders,
  co2_nedc_g_km,
  co2_wltp_g_km,
  electric_consumption_wh_km,
  electric_range_km,
  electric_net_power_kw,
  euro_norm,
  mass_running_order_kg,
  mass_max_laden_kg,
  seats_sitting,
  keeper_type_code,
  TO_CHAR(first_registration_date, 'YYYY-MM-DD') AS first_registration_date,
  TO_CHAR(first_registration_lu_date, 'YYYY-MM-DD') AS first_registration_lu_date,
  TO_CHAR(owner_registration_date, 'YYYY-MM-DD') AS owner_registration_date,
  TO_CHAR(off_road_date, 'YYYY-MM-DD') AS off_road_date
`;

function mapBaseRow(row: RawDbVehicleRow) {
  return {
    id: Number(row.id),
    brand_normalized: row.brand_normalized,
    brand_raw: row.brand_raw,
    model_normalized: row.model_normalized,
    model_raw: row.model_raw,
    category_eu: row.category_eu,
    category_national_code: row.category_national_code,
    bodywork_normalized: row.bodywork_normalized,
    color_normalized: row.color_normalized,
    origin_country: row.origin_country,
    fuel_code: row.fuel_code,
    fuel_label: row.fuel_label,
    fuel_group: row.fuel_group,
    power_kw: toNumberOrNull(row.power_kw),
    engine_capacity_cc: toNumberOrNull(row.engine_capacity_cc),
    cylinders: row.cylinders,
    co2_nedc_g_km: toNumberOrNull(row.co2_nedc_g_km),
    co2_wltp_g_km: toNumberOrNull(row.co2_wltp_g_km),
    electric_consumption_wh_km: toNumberOrNull(row.electric_consumption_wh_km),
    electric_range_km: toNumberOrNull(row.electric_range_km),
    electric_net_power_kw: toNumberOrNull(row.electric_net_power_kw),
    euro_norm: row.euro_norm,
    mass_running_order_kg: row.mass_running_order_kg,
    mass_max_laden_kg: row.mass_max_laden_kg,
    seats_sitting: row.seats_sitting,
    keeper_type_code: row.keeper_type_code,
    first_registration_date: row.first_registration_date,
    first_registration_lu_date: row.first_registration_lu_date,
    owner_registration_date: row.owner_registration_date,
    off_road_date: row.off_road_date,
  };
}

export const vehiclesRoutes: FastifyPluginAsync<VehiclesRouteOptions> = async (fastify, opts) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api/v1/vehicles",
    {
      schema: {
        tags: ["Vehicles"],
        summary: "Search active vehicles with cursor pagination",
        description:
          "Filterable keyset-paginated search across `parc_vehicles`. Pass `cursor` = `page.next_cursor` from the previous response to walk pages with constant performance.",
        querystring: z.object({
          month: z.string().regex(MONTH_REGEX, "Expected YYYY-MM format").optional(),
          brand: z.string().trim().min(1).max(100).optional(),
          model: z.string().trim().min(1).max(100).optional(),
          fuel_group: z.enum(FUEL_GROUPS).optional(),
          category_eu: z.string().trim().min(1).max(16).optional(),
          leasing: z.enum(["true", "false"]).optional(),
          min_power_kw: z.coerce.number().min(0).max(5000).optional(),
          min_year: z.coerce.number().int().min(1880).max(2030).optional(),
          max_year: z.coerce.number().int().min(1880).max(2030).optional(),
          cursor: z.coerce.number().int().min(1).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
        }),
        response: {
          200: z.object({
            month: z.string(),
            data: z.array(
              BaseVehicleSchema.extend({
                is_leasing_operational: z.boolean().nullable(),
              }),
            ),
            page: PageMetaSchema,
          }),
        },
      },
    },
    async (request, reply) => {
      const {
        month: requestedMonth,
        brand,
        model,
        fuel_group,
        category_eu,
        leasing,
        min_power_kw,
        min_year,
        max_year,
        cursor,
        limit,
      } = request.query;

      if (min_year !== undefined && max_year !== undefined && min_year > max_year) {
        throw new BadRequestError("`min_year` cannot be greater than `max_year`.");
      }

      const month = await resolveMonth(opts.pool, "parc", requestedMonth);
      setSnapshotCacheHeaders(reply, requestedMonth);

      const conditions = ["snapshot_month = $1"];
      const params: unknown[] = [month];

      if (brand) {
        const normalized = normalizeBrand(brand);
        if (!normalized) {
          conditions.push("1 = 0");
        } else {
          params.push(normalized);
          conditions.push(`brand_normalized = $${params.length}`);
        }
      }
      if (model) {
        params.push(`%${model}%`);
        conditions.push(`model_normalized ILIKE $${params.length}`);
      }
      if (fuel_group) {
        params.push(fuel_group);
        conditions.push(`fuel_group = $${params.length}`);
      }
      if (category_eu) {
        params.push(category_eu.toUpperCase());
        conditions.push(`category_eu = $${params.length}`);
      }
      if (leasing) {
        params.push(leasing === "true");
        conditions.push(`is_leasing_operational = $${params.length}`);
      }
      if (min_power_kw !== undefined) {
        params.push(min_power_kw);
        conditions.push(`power_kw >= $${params.length}`);
      }
      if (min_year !== undefined) {
        params.push(`${min_year}-01-01`);
        conditions.push(`first_registration_date >= $${params.length}::date`);
      }
      if (max_year !== undefined) {
        params.push(`${max_year}-12-31`);
        conditions.push(`first_registration_date <= $${params.length}::date`);
      }
      if (cursor !== undefined) {
        params.push(cursor);
        conditions.push(`id > $${params.length}`);
      }

      params.push(limit + 1);
      const { rows } = await opts.pool.query<RawDbVehicleRow>(
        `SELECT ${VEHICLE_SELECT_COLUMNS}, is_leasing_operational
         FROM parc_vehicles
         WHERE ${conditions.join(" AND ")}
         ORDER BY id ASC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const data = pageRows.map((row) => ({
        ...mapBaseRow(row),
        is_leasing_operational: row.is_leasing_operational ?? null,
      }));
      const nextCursor = hasMore && data.length > 0 ? data[data.length - 1].id : null;

      return {
        month,
        data,
        page: {
          next_cursor: nextCursor,
          has_more: hasMore,
          limit,
        },
      };
    },
  );

  app.get(
    "/api/v1/deltas",
    {
      schema: {
        tags: ["Deltas"],
        summary: "Search monthly delta operations with cursor pagination",
        description:
          "Filterable keyset-paginated search across `delta_operations` (`CODEOP`: `N`, `I`, `T`, `H`, `E`, `E1`).",
        querystring: z.object({
          month: z.string().regex(MONTH_REGEX, "Expected YYYY-MM format").optional(),
          operation_code: z.enum(OPERATION_CODES).optional(),
          brand: z.string().trim().min(1).max(100).optional(),
          fuel_group: z.enum(FUEL_GROUPS).optional(),
          category_eu: z.string().trim().min(1).max(16).optional(),
          cursor: z.coerce.number().int().min(1).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
        }),
        response: {
          200: z.object({
            month: z.string(),
            data: z.array(
              BaseVehicleSchema.extend({
                operation_code: z.string(),
              }),
            ),
            page: PageMetaSchema,
          }),
        },
      },
    },
    async (request, reply) => {
      const {
        month: requestedMonth,
        operation_code,
        brand,
        fuel_group,
        category_eu,
        cursor,
        limit,
      } = request.query;

      const month = await resolveMonth(opts.pool, "delta", requestedMonth);
      setSnapshotCacheHeaders(reply, requestedMonth);

      const conditions = ["operation_month = $1"];
      const params: unknown[] = [month];

      if (operation_code) {
        params.push(operation_code);
        conditions.push(`operation_code = $${params.length}`);
      }
      if (brand) {
        const normalized = normalizeBrand(brand);
        if (!normalized) {
          conditions.push("1 = 0");
        } else {
          params.push(normalized);
          conditions.push(`brand_normalized = $${params.length}`);
        }
      }
      if (fuel_group) {
        params.push(fuel_group);
        conditions.push(`fuel_group = $${params.length}`);
      }
      if (category_eu) {
        params.push(category_eu.toUpperCase());
        conditions.push(`category_eu = $${params.length}`);
      }
      if (cursor !== undefined) {
        params.push(cursor);
        conditions.push(`id > $${params.length}`);
      }

      params.push(limit + 1);
      const { rows } = await opts.pool.query<RawDbVehicleRow>(
        `SELECT ${VEHICLE_SELECT_COLUMNS}, operation_code
         FROM delta_operations
         WHERE ${conditions.join(" AND ")}
         ORDER BY id ASC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const data = pageRows.map((row) => ({
        ...mapBaseRow(row),
        operation_code: row.operation_code ?? "",
      }));
      const nextCursor = hasMore && data.length > 0 ? data[data.length - 1].id : null;

      return {
        month,
        data,
        page: {
          next_cursor: nextCursor,
          has_more: hasMore,
          limit,
        },
      };
    },
  );
};
