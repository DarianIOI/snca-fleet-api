-- SNCA Fleet & Delta Normalizer - Initial PostgreSQL Schema
-- Drops the 7 deprecated SNCA columns (since 01/11/2023):
--   I4x4, ABS, ASR, PLAAVA, PLAARR, PLASAV, PLASAR
-- Keeps all 54 active XML fields plus normalized/derived analytical fields.

CREATE TABLE IF NOT EXISTS ingestion_runs (
  id                   BIGSERIAL PRIMARY KEY,
  dataset_type         TEXT NOT NULL CHECK (dataset_type IN ('parc', 'delta')),
  period_month         CHAR(7) NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  resource_url         TEXT NOT NULL,
  resource_filename    TEXT NOT NULL,
  source_last_modified TIMESTAMPTZ,
  status               TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  row_limit            INTEGER CHECK (row_limit IS NULL OR row_limit > 0),
  row_count            INTEGER NOT NULL DEFAULT 0,
  duration_ms          INTEGER,
  peak_rss_mb          NUMERIC(8,2),
  error_message        TEXT,
  started_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ingestion_runs_lookup
  ON ingestion_runs (dataset_type, period_month, status);

CREATE TABLE IF NOT EXISTS parc_vehicles (
  id                         BIGSERIAL PRIMARY KEY,
  ingestion_run_id           BIGINT NOT NULL REFERENCES ingestion_runs(id) ON DELETE CASCADE,
  snapshot_month             CHAR(7) NOT NULL CHECK (snapshot_month ~ '^\d{4}-\d{2}$'),

  -- Classification & Identity
  category_national_code     TEXT,
  bodywork_code              TEXT,
  bodywork_raw               TEXT,
  bodywork_normalized        TEXT,
  category_eu_raw            TEXT,
  category_eu                TEXT,
  color_raw                  TEXT,
  color_normalized           TEXT,
  use_indication_code        TEXT,
  origin_country_raw         TEXT,
  origin_country             TEXT,
  brand_code                 TEXT,
  brand_raw                  TEXT,
  brand_normalized           TEXT,
  factory_type               TEXT,
  model_raw                  TEXT,
  model_normalized           TEXT,
  pvr_number                 TEXT,
  pvr_variant                TEXT,
  pvr_version                TEXT,

  -- Registration Dates
  first_registration_date    DATE,
  first_registration_lu_date DATE,
  owner_registration_date    DATE,
  off_road_date              DATE,

  -- Weights, Seats, Dimensions & Axles
  mass_running_order_kg      INTEGER,
  mass_max_laden_kg          INTEGER,
  mass_combination_max_kg    INTEGER,
  mass_coupling_max_kg       INTEGER,
  mass_towable_unbraked_kg   INTEGER,
  mass_towable_braked_kg     INTEGER,
  seats_standing             INTEGER,
  seats_sitting              INTEGER,
  length_mm                  INTEGER,
  width_mm                   INTEGER,
  height_mm                  INTEGER,
  axles_simple               INTEGER,
  axles_tandem               INTEGER,
  axles_tridem               INTEGER,
  wheelbase_max_mm           INTEGER,
  track_axle1_mm             INTEGER,
  track_axle2_mm             INTEGER,

  -- Powertrain, Fuel & Emissions
  engine_type                TEXT,
  fuel_code                  TEXT,
  fuel_label                 TEXT,
  fuel_group                 TEXT NOT NULL CHECK (
    fuel_group IN ('BEV', 'PHEV', 'HEV', 'PETROL', 'DIESEL', 'GAS_ALT', 'OTHER', 'UNKNOWN')
  ),
  cylinders                  INTEGER,
  power_kw                   NUMERIC,
  engine_capacity_cc         NUMERIC,
  keeper_type_code           TEXT,
  co2_nedc_g_km              NUMERIC,
  fuel_consumption_l_100km   NUMERIC,
  particulates_g_km          NUMERIC,
  nox_g_km                   NUMERIC,
  euro_norm                  TEXT,
  wltp_mass_kg               NUMERIC,
  co2_wltp_g_km              NUMERIC,
  wltp_electric_metric       NUMERIC,
  electric_consumption_wh_km NUMERIC,
  electric_range_km          NUMERIC,
  electric_net_power_kw      NUMERIC,

  -- Parc-exclusive flag (LO)
  is_leasing_operational     BOOLEAN
);

CREATE INDEX IF NOT EXISTS idx_parc_snapshot_brand
  ON parc_vehicles (snapshot_month, brand_normalized);
CREATE INDEX IF NOT EXISTS idx_parc_snapshot_fuel
  ON parc_vehicles (snapshot_month, fuel_group);
CREATE INDEX IF NOT EXISTS idx_parc_snapshot_cateu
  ON parc_vehicles (snapshot_month, category_eu);

CREATE TABLE IF NOT EXISTS delta_operations (
  id                         BIGSERIAL PRIMARY KEY,
  ingestion_run_id           BIGINT NOT NULL REFERENCES ingestion_runs(id) ON DELETE CASCADE,
  operation_month            CHAR(7) NOT NULL CHECK (operation_month ~ '^\d{4}-\d{2}$'),

  -- Delta-exclusive operation type (CODEOP: N, I, T, H, E, E1)
  operation_code             VARCHAR(4) NOT NULL,

  -- Classification & Identity
  category_national_code     TEXT,
  bodywork_code              TEXT,
  bodywork_raw               TEXT,
  bodywork_normalized        TEXT,
  category_eu_raw            TEXT,
  category_eu                TEXT,
  color_raw                  TEXT,
  color_normalized           TEXT,
  use_indication_code        TEXT,
  origin_country_raw         TEXT,
  origin_country             TEXT,
  brand_code                 TEXT,
  brand_raw                  TEXT,
  brand_normalized           TEXT,
  factory_type               TEXT,
  model_raw                  TEXT,
  model_normalized           TEXT,
  pvr_number                 TEXT,
  pvr_variant                TEXT,
  pvr_version                TEXT,

  -- Registration Dates
  first_registration_date    DATE,
  first_registration_lu_date DATE,
  owner_registration_date    DATE,
  off_road_date              DATE,

  -- Weights, Seats, Dimensions & Axles
  mass_running_order_kg      INTEGER,
  mass_max_laden_kg          INTEGER,
  mass_combination_max_kg    INTEGER,
  mass_coupling_max_kg       INTEGER,
  mass_towable_unbraked_kg   INTEGER,
  mass_towable_braked_kg     INTEGER,
  seats_standing             INTEGER,
  seats_sitting              INTEGER,
  length_mm                  INTEGER,
  width_mm                   INTEGER,
  height_mm                  INTEGER,
  axles_simple               INTEGER,
  axles_tandem               INTEGER,
  axles_tridem               INTEGER,
  wheelbase_max_mm           INTEGER,
  track_axle1_mm             INTEGER,
  track_axle2_mm             INTEGER,

  -- Powertrain, Fuel & Emissions
  engine_type                TEXT,
  fuel_code                  TEXT,
  fuel_label                 TEXT,
  fuel_group                 TEXT NOT NULL CHECK (
    fuel_group IN ('BEV', 'PHEV', 'HEV', 'PETROL', 'DIESEL', 'GAS_ALT', 'OTHER', 'UNKNOWN')
  ),
  cylinders                  INTEGER,
  power_kw                   NUMERIC,
  engine_capacity_cc         NUMERIC,
  keeper_type_code           TEXT,
  co2_nedc_g_km              NUMERIC,
  fuel_consumption_l_100km   NUMERIC,
  particulates_g_km          NUMERIC,
  nox_g_km                   NUMERIC,
  euro_norm                  TEXT,
  wltp_mass_kg               NUMERIC,
  co2_wltp_g_km              NUMERIC,
  wltp_electric_metric       NUMERIC,
  electric_consumption_wh_km NUMERIC,
  electric_range_km          NUMERIC,
  electric_net_power_kw      NUMERIC
);

CREATE INDEX IF NOT EXISTS idx_delta_month_op_fuel
  ON delta_operations (operation_month, operation_code, fuel_group);
CREATE INDEX IF NOT EXISTS idx_delta_month_brand
  ON delta_operations (operation_month, brand_normalized);
CREATE INDEX IF NOT EXISTS idx_delta_month_cateu_op
  ON delta_operations (operation_month, category_eu, operation_code);
