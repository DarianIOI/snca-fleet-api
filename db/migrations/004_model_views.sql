-- Migration 004: Materialized views for fast Top Models rankings
-- Uses COALESCE(category_eu, 'UNKNOWN') AS category_eu_key so the plain-column
-- UNIQUE index has strictly non-null columns for zero-downtime CONCURRENTLY refresh.

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_parc_models AS
SELECT
  snapshot_month,
  COALESCE(category_eu, 'UNKNOWN') AS category_eu_key,
  category_eu,
  fuel_group,
  brand_normalized,
  model_normalized,
  COUNT(*)::BIGINT AS vehicle_count
FROM parc_vehicles
WHERE brand_normalized IS NOT NULL
  AND model_normalized IS NOT NULL
GROUP BY
  snapshot_month,
  category_eu,
  fuel_group,
  brand_normalized,
  model_normalized;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_parc_models
  ON mv_parc_models (snapshot_month, category_eu_key, fuel_group, brand_normalized, model_normalized);

CREATE INDEX IF NOT EXISTS idx_mv_parc_models_month_fuel
  ON mv_parc_models (snapshot_month, fuel_group);

CREATE INDEX IF NOT EXISTS idx_mv_parc_models_month_brand
  ON mv_parc_models (snapshot_month, brand_normalized);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_delta_models AS
SELECT
  operation_month,
  operation_code,
  COALESCE(category_eu, 'UNKNOWN') AS category_eu_key,
  category_eu,
  fuel_group,
  brand_normalized,
  model_normalized,
  COUNT(*)::BIGINT AS operation_count
FROM delta_operations
WHERE brand_normalized IS NOT NULL
  AND model_normalized IS NOT NULL
GROUP BY
  operation_month,
  operation_code,
  category_eu,
  fuel_group,
  brand_normalized,
  model_normalized;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_delta_models
  ON mv_delta_models (operation_month, operation_code, category_eu_key, fuel_group, brand_normalized, model_normalized);

CREATE INDEX IF NOT EXISTS idx_mv_delta_models_month_op_fuel
  ON mv_delta_models (operation_month, operation_code, fuel_group);

CREATE INDEX IF NOT EXISTS idx_mv_delta_models_month_brand
  ON mv_delta_models (operation_month, brand_normalized);
