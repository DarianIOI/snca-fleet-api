# Step 3 Report — Production REST API, Materialized Views & OpenAPI Docs

> **Scope:** Brand alias expansion + targeted DB update, PostgreSQL materialized views (`002_materialized_views.sql`) with zero-downtime concurrent refresh wired into `src/ingest.ts`, Fastify v5 + Zod v4 REST API with OpenAPI 3.1 / Scalar interactive docs, and automated `app.inject()` integration tests. No webhooks or auto-watcher were created yet (Step 4).

---

## API Route Map

Base server: Fastify v5 (`src/app.ts` factory + `src/server.ts` entrypoint) with `@fastify/cors`, `@fastify/rate-limit` (120 req/min default), `@fastify/swagger` (OpenAPI 3.1.0), and `@scalar/fastify-api-reference`.

| Method | Path | Query Parameters | Purpose | Cache-Control |
| --- | --- | --- | --- | --- |
| `GET` | `/health` | — | Runs `SELECT 1` and returns DB status + latest completed `parc` & `delta` months and row counts | default |
| `GET` | `/api/v1/meta/runs` | `dataset`, `status`, `limit` (`1..100`, default `25`) | Ingestion audit history from `ingestion_runs` | default |
| `GET` | `/api/v1/meta/months` | — | Lists all available `parc_months` and `delta_months` sorted newest first | default |
| `GET` | `/api/v1/stats/fleet` | `month`, `category_eu`, `brand` | Fleet overview from `mv_parc_summary`: total vehicles, leasing share, weighted averages (`power_kw`, `co2_wltp_g_km`, `electric_range_km`), `by_fuel_group`, top 10 brands | `300s` (default) / `3600s` (explicit month) |
| `GET` | `/api/v1/stats/deltas` | `month`, `operation_code`, `category_eu`, `brand` | Monthly operations overview from `mv_delta_summary`: `by_operation_code`, `by_fuel_group`, and `ev_share` (`BEV`, `PHEV`, combined plug-in %) | `300s` (default) / `3600s` (explicit month) |
| `GET` | `/api/v1/brands` | `dataset` (`parc\|delta`), `month`, `category_eu`, `fuel_group`, `operation_code`, `limit` (`1..100`, default `25`) | Ranked brand leaderboard with `raw_variants` array showing merged `brand_raw` spellings | `300s` (default) / `3600s` (explicit month) |
| `GET` | `/api/v1/vehicles` | `month`, `brand`, `model`, `fuel_group`, `category_eu`, `leasing` (`true\|false`), `min_power_kw`, `min_year`, `max_year`, `cursor`, `limit` (`1..100`, default `25`) | Filterable keyset cursor-paginated search on `parc_vehicles` | `300s` (default) / `3600s` (explicit month) |
| `GET` | `/api/v1/deltas` | `month`, `operation_code`, `brand`, `fuel_group`, `category_eu`, `cursor`, `limit` (`1..100`, default `25`) | Filterable keyset cursor-paginated search on `delta_operations` | `300s` (default) / `3600s` (explicit month) |
| `GET` | `/openapi.json` | — | Raw OpenAPI 3.1.0 specification generated from Zod schemas | default |
| `GET` | `/docs` | — | Interactive Scalar API Reference UI pointing to `/openapi.json` | default |

All analytics/search endpoints default `month` to the latest completed full run in `ingestion_runs` (`2026-12` for `parc`, `2026-11` for `delta`). Invalid parameters return structured `400 VALIDATION_ERROR` JSON; unknown months return `404 NOT_FOUND`.

---

## Performance Upgrade (`EXPLAIN ANALYZE`)

Created `db/migrations/002_materialized_views.sql` with plain-column `UNIQUE` indexes supporting zero-downtime `REFRESH MATERIALIZED VIEW CONCURRENTLY` (verified on PostgreSQL 18 and wired automatically into `src/ingest.ts` after `COMMIT`):

- `mv_parc_summary`: **`5,613` rows**, **`1,312 kB`** total (`576 kB` heap + `736 kB` indexes) — down from `280 MB` raw `parc_vehicles`
- `mv_delta_summary`: **`2,171` rows**, **`608 kB`** total (`296 kB` heap + `312 kB` indexes) — down from `13 MB` raw `delta_operations`

### Before vs. After Latency Comparison

| Query | Step 2 Raw Table | Step 3 Materialized View | Speedup | Scan Node (Step 3) |
| --- | ---: | ---: | ---: | --- |
| Q1: Active fleet by `fuel_group` (`2026-12`) | `123.008 ms` | **`2.289 ms`** | **53.7×** | `Seq Scan` on `mv_parc_summary` (67 buffers) |
| Q2: Top 10 `M1` brands (`2026-12`) | `100.799 ms` | **`0.569 ms`** | **177.2×** | `Bitmap Index Scan` on `idx_mv_parc_month_cateu` |
| Q4: `M1` operational leasing share (`2026-12`) | `105.088 ms` | **`0.149 ms`** | **705.3×** | `Bitmap Index Scan` on `idx_mv_parc_month_cateu` |
| Q3: Nov 2026 new `M1` regs (`CODEOP='N'`) | `1.389 ms` | **`0.236 ms`** | **5.9×** | `Bitmap Index Scan` on `idx_mv_delta_month_op_cateu` |
| Deep cursor page: `parc_vehicles` (`id > 500000`, `LIMIT 25`) | — | **`0.293 ms`** | — | `Index Scan` on `parc_vehicles_pkey` (8 buffers) |
| Deep cursor page: `delta_operations` (`id > 20000`, `LIMIT 25`) | — | **`0.188 ms`** | — | `Index Scan` on `delta_operations_pkey` (4 buffers) |

*(Composite indexes `idx_parc_snapshot_id` and `idx_delta_month_id` were also added for multi-month cursor pagination.)*

---

## Brand Alias Polish Summary

Expanded `BRAND_ALIASES` in `src/normalize.ts` with **18** newly discovered rules from Step 2's full-fleet audit (`VAN HOOL`, `DONG FENG`, `L.M.C.`, `V.E.B.`, `E.F.S.`, `F.N.`, `P.F.T.`, `A.C.M.A.`, `B.C.W.`, `A.M.C.`, `ALKO`, `DE LOREAN`, `JET LOADER`, `SAME DEUTZ-FAHR`, `MA.TRA`, `OPEL AUTOMOBILE GMBH`, `INT.HARV.IHC`, `INTER. HARVESTER`).

Targeted SQL `UPDATE` applied cleanly before creating the materialized views:
- **`parc_vehicles`:** **`282`** rows updated
- **`delta_operations`:** **`6`** rows updated
- Notable merged totals now reflected live: `OPEL` (`14,480` incl. `OPEL AUTOMOBILE GMBH`), `VAN-HOOL` (`144`), `INTERNATIONAL HARVESTER` (`123`), `LMC` (`63`), `SAME-DEUTZ-FAHR` (`54`), `VEB` (`47`), `DONGFENG` (`31`), `JETLOADER` (`31`).

---

## Sample Live JSON Responses

### `GET /api/v1/stats/fleet` (`200 OK`)

```json
{
  "month": "2026-12",
  "filters": { "category_eu": null, "brand": null },
  "total_vehicles": 633954,
  "leasing": { "operational_leasing_count": 64907, "operational_leasing_pct": 10.24 },
  "averages": { "power_kw": 112.4, "co2_wltp_g_km": 159.22, "electric_range_km": 278.87 },
  "by_fuel_group": [
    { "fuel_group": "PETROL", "vehicles": 236892, "pct_share": 37.37 },
    { "fuel_group": "DIESEL", "vehicles": 219908, "pct_share": 34.69 },
    { "fuel_group": "HEV", "vehicles": 65124, "pct_share": 10.27 },
    { "fuel_group": "BEV", "vehicles": 53050, "pct_share": 8.37 },
    { "fuel_group": "UNKNOWN", "vehicles": 38738, "pct_share": 6.11 },
    { "fuel_group": "PHEV", "vehicles": 19327, "pct_share": 3.05 },
    { "fuel_group": "GAS_ALT", "vehicles": 904, "pct_share": 0.14 },
    { "fuel_group": "OTHER", "vehicles": 11, "pct_share": 0 }
  ],
  "top_brands": [
    { "brand_normalized": "VOLKSWAGEN", "vehicles": 72409, "pct_share": 11.42 },
    { "brand_normalized": "BMW", "vehicles": 56999, "pct_share": 8.99 },
    { "brand_normalized": "MERCEDES-BENZ", "vehicles": 50978, "pct_share": 8.04 }
  ]
}
```

### `GET /api/v1/stats/deltas?operation_code=N&category_eu=M1` (`200 OK`)

```json
{
  "month": "2026-11",
  "filters": { "operation_code": "N", "category_eu": "M1", "brand": null },
  "total_operations": 3682,
  "ev_share": {
    "bev_count": 1633,
    "bev_pct": 44.35,
    "phev_count": 212,
    "phev_pct": 5.76,
    "combined_plugin_count": 1845,
    "combined_plugin_pct": 50.11
  },
  "by_operation_code": [
    { "operation_code": "N", "operations": 3682, "pct_share": 100 }
  ],
  "by_fuel_group": [
    { "fuel_group": "BEV", "operations": 1633, "pct_share": 44.35 },
    { "fuel_group": "HEV", "operations": 1001, "pct_share": 27.19 },
    { "fuel_group": "PETROL", "operations": 609, "pct_share": 16.54 },
    { "fuel_group": "DIESEL", "operations": 223, "pct_share": 6.06 },
    { "fuel_group": "PHEV", "operations": 212, "pct_share": 5.76 },
    { "fuel_group": "GAS_ALT", "operations": 4, "pct_share": 0.11 }
  ]
}
```

### `GET /api/v1/brands?limit=5` (`200 OK`)

```json
{
  "dataset": "parc",
  "month": "2026-12",
  "total_matched": 633911,
  "data": [
    { "rank": 1, "brand_normalized": "VOLKSWAGEN", "count": 72409, "pct_share": 11.42, "raw_variants": ["VOLKSWAGEN"] },
    { "rank": 2, "brand_normalized": "BMW", "count": 56999, "pct_share": 8.99, "raw_variants": ["BMW"] },
    {
      "rank": 3,
      "brand_normalized": "MERCEDES-BENZ",
      "count": 50978,
      "pct_share": 8.04,
      "raw_variants": ["DAIMLER-BENZ", "MERCEDES", "MERCEDES-BENZ", "MERCEDES-BENZ AG"]
    },
    { "rank": 4, "brand_normalized": "AUDI", "count": 39358, "pct_share": 6.21, "raw_variants": ["AUDI"] },
    { "rank": 5, "brand_normalized": "RENAULT", "count": 32923, "pct_share": 5.19, "raw_variants": ["RENAULT"] }
  ]
}
```

---

## Verification Results

- `npm run typecheck` (`tsc --noEmit`): **Passed** (0 errors)
- `npm test`: **Passed** (**23/23** tests across 7 suites, 0 failures)
  - Unit tests (`tests/normalize.test.ts`): **13/13** passed (including all 18 new brand aliases)
  - API integration tests (`tests/api.test.ts` via `app.inject()`): **10/10** passed (`/health`, `/meta/runs`, `/meta/months`, `/stats/fleet`, `/stats/deltas` EV share `BEV = 1,633`, `/brands` + `raw_variants`, cursor pagination zero-overlap on `/vehicles` and `/deltas`, `400` validation, `404` unknown month, `/openapi.json` OpenAPI `3.1.0`, and `/docs` Scalar HTML)
- `npm run db:migrate`: **Passed** (`002_materialized_views.sql` applied; `001_init.sql` skipped)
- `REFRESH MATERIALIZED VIEW CONCURRENTLY`: **Passed** for both `mv_parc_summary` and `mv_delta_summary`

### Launch Locally

```bash
npm run dev
# Interactive Scalar API Docs: http://localhost:3000/docs
# Raw OpenAPI 3.1 JSON:        http://localhost:3000/openapi.json
# Health check:                http://localhost:3000/health
```
