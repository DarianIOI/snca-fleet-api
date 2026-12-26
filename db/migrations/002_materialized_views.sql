-- Step 3: Materialized views for fast API analytics + cursor pagination indexes
-- Plain-column UNIQUE indexes enable zero-downtime REFRESH MATERIALIZED VIEW CONCURRENTLY.

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_parc_summary AS
SELECT
  snapshot_month,
  category_eu,
  fuel_group,
  brand_normalized,
  is_leasing_operational,
  COUNT(*)::INTEGER AS vehicle_count,
  ROUND(AVG(power_kw), 2) AS avg_power_kw,
  ROUND(AVG(co2_wltp_g_km), 2) AS avg_co2_wltp,
  ROUND(AVG(electric_range_km), 2) AS avg_electric_range_km
FROM parc_vehicles
GROUP BY
  snapshot_month,
  category_eu,
  fuel_group,
  brand_normalized,
  is_leasing_operational;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_parc_summary
  ON mv_parc_summary (snapshot_month, category_eu, fuel_group, brand_normalized, is_leasing_operational);

CREATE INDEX IF NOT EXISTS idx_mv_parc_month_cateu
  ON mv_parc_summary (snapshot_month, category_eu);

CREATE INDEX IF NOT EXISTS idx_mv_parc_month_brand
  ON mv_parc_summary (snapshot_month, brand_normalized);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_delta_summary AS
SELECT
  operation_month,
  operation_code,
  category_eu,
  fuel_group,
  brand_normalized,
  COUNT(*)::INTEGER AS operation_count
FROM delta_operations
GROUP BY
  operation_month,
  operation_code,
  category_eu,
  fuel_group,
  brand_normalized;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_delta_summary
  ON mv_delta_summary (operation_month, operation_code, category_eu, fuel_group, brand_normalized);

CREATE INDEX IF NOT EXISTS idx_mv_delta_month_op_cateu
  ON mv_delta_summary (operation_month, operation_code, category_eu);

CREATE INDEX IF NOT EXISTS idx_mv_delta_month_brand
  ON mv_delta_summary (operation_month, brand_normalized);

-- Composite keyset pagination indexes for deep cursor walks across multiple months
CREATE INDEX IF NOT EXISTS idx_parc_snapshot_id
  ON parc_vehicles (snapshot_month, id);

CREATE INDEX IF NOT EXISTS idx_delta_month_id
  ON delta_operations (operation_month, id);
