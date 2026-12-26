# Step 2 Report — PostgreSQL Schema, Normalizer & Streaming Bulk Ingester

> **Scope:** Local PostgreSQL 18 setup (`snca_fleet`), SQL migration runner (`001_init.sql`), pure TypeScript normalization module with unit tests (`node:test`), and streaming HTTPS → `saxes` → `pg-copy-streams` bulk ingester. No REST API server or webhooks were created in Step 2.

---

## Schema Summary

Database: `snca_fleet` on **PostgreSQL 18.7** (`localhost:5432`, portable `docker-compose.yml` included using `postgres:18-alpine`).

| Table | Columns | Purpose |
| --- | ---: | --- |
| `ingestion_runs` | `14` | Tracks `dataset_type` (`parc` \| `delta`), `period_month`, `resource_url`, `resource_filename`, `source_last_modified`, `status` (`running` \| `completed` \| `failed`), `row_limit`, `row_count`, `duration_ms`, `peak_rss_mb`, `error_message`, `started_at`, `completed_at`. |
| `parc_vehicles` | `64` | Monthly active fleet snapshots keyed by `snapshot_month CHAR(7)`. Keeps all 54 active SNCA fields (including `is_leasing_operational BOOLEAN` from `LO`), **drops the 7 deprecated columns** (`I4x4`, `ABS`, `ASR`, `PLAAVA`, `PLAARR`, `PLASAV`, `PLASAR`), and stores both raw and normalized fields (`brand`, `model`, `bodywork`, `color`, `category_eu`, `origin_country`, derived `fuel_group`). |
| `delta_operations` | `64` | Monthly operations keyed by `operation_month CHAR(7)`. Mirrors `parc_vehicles`, replacing `is_leasing_operational` with `operation_code VARCHAR(4)` (`CODEOP`: `N`, `I`, `T`, `H`, `E`, `E1`). Keeps `off_road_date DATE` (`DATHORCIR`). |

**Indexes Created (10 total, including PKs):**
- `ingestion_runs`: `ingestion_runs_pkey`, `idx_ingestion_runs_lookup (dataset_type, period_month, status)`
- `parc_vehicles`: `parc_vehicles_pkey`, `idx_parc_snapshot_brand (snapshot_month, brand_normalized)`, `idx_parc_snapshot_fuel (snapshot_month, fuel_group)`, `idx_parc_snapshot_cateu (snapshot_month, category_eu)`
- `delta_operations`: `delta_operations_pkey`, `idx_delta_month_op_fuel (operation_month, operation_code, fuel_group)`, `idx_delta_month_brand (operation_month, brand_normalized)`, `idx_delta_month_cateu_op (operation_month, category_eu, operation_code)`

**Index Trade-off Note:** All composite B-tree indexes were left active during `COPY ... FROM STDIN`. Even with live index maintenance, full `Parc_Automobile_202612.xml` loaded at **8,167 rows/s (77.63s)**—nearly matching Step 1's pure HTTP+SAX projection (52–70s without DB writes). Dropping/rebuilding indexes is unnecessary for monthly loads unless historical backfills of many snapshots are added later.

---

## Full-Scale Ingest Benchmarks

All ingests ran inside transactions (`DELETE` target `period_month` → `COPY ... FROM STDIN` with backpressure → update `ingestion_runs` → `COMMIT` → `ANALYZE`).

| Run # | Dataset / File | Mode | Rows Loaded | Elapsed | Throughput | Downloaded | Peak RSS | Peak Heap |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | `Operations_Delta_202611.xml` | `--limit 5000` | `5,000` | `0.90 s` | `5,556 rows/s` | `6.85 MB` | `96.14 MB` | `15.73 MB` |
| 2 | `Parc_Automobile_202612.xml` | `--limit 5000` | `5,000` | `0.61 s` | `8,197 rows/s` | `6.37 MB` | `85.59 MB` | `16.79 MB` |
| **3** | **`Operations_Delta_202611.xml`** | **FULL** | **`23,072`** | **`3.04 s`** | **`7,580 rows/s`** | **`31.61 MB`** | **`88.48 MB`** | **`21.31 MB`** |
| **4** | **`Parc_Automobile_202612.xml`** | **FULL** | **`633,954`** | **`77.63 s`** | **`8,167 rows/s`** | **`850.33 MB`** | **`132.11 MB`** | **`42.52 MB`** |

**Idempotency Verified:** Re-running `npm run ingest -- --dataset delta` (without `--force`) logged:
`[skip] Already ingested delta 2026-11 (run #3, 23072 rows, ...). Pass --force to re-ingest.`

### PostgreSQL Disk Sizes

| Table | Rows | Table Heap Size | Index Size | Total Size |
| --- | ---: | ---: | ---: | ---: |
| `parc_vehicles` | `633,954` | `209 MB` (`218,849,280` B) | `71 MB` (`74,891,264` B) | **`280 MB`** (`293,740,544` B) |
| `delta_operations` | `23,072` | `9,896 kB` (`10,133,504` B) | `3,880 kB` (`3,973,120` B) | **`13 MB`** (`14,106,624` B) |
| `ingestion_runs` | `4` | `16 kB` (`16,384` B) | `32 kB` (`32,768` B) | **`48 kB`** (`49,152` B) |

---

## Data Quality Audit on the Full 650k+ Fleet

Across all **633,954** rows in `parc_vehicles (2026-12)`:
- Distinct `brand_raw`: **`2,868`** → distinct `brand_normalized`: **`2,855`**
- Total rows modified by brand normalization: **`45,884`** (`7.24%` of the entire fleet)
- `fuel_group = 'OTHER'` only contained **`11` rows** (`STD 90` / `Standard Autre / Non spécifié`: 8; `STD` / `Standard`: 3) — zero unexpected modern fuel codes dropped into `OTHER`.
- `delta_operations (2026-11)` covered all 6 `CODEOP` values: `H` (`9,706`), `N` (`4,589`), `T` (`3,667`), `E1` (`2,930`), `I` (`1,865`), `E` (`315`).

### Top 15 Raw → Normalized Brand Merges (`parc_vehicles`)

| `brand_raw` | `brand_normalized` | Rows |
| --- | --- | ---: |
| `MERCEDES` | `MERCEDES-BENZ` | `29,863` |
| `FORD (D)` | `FORD` | `12,131` |
| `J DEERE` | `JOHN DEERE` | `2,219` |
| `FORD (USA)` | `FORD` | `1,135` |
| `J.C.B.` | `JCB` | `153` |
| `KG Mobility` | `KG MOBILITY` | `109` |
| `ROLLS ROYCE` | `ROLLS-ROYCE` | `83` |
| `DS AUTOMOBILES` | `DS` | `66` |
| `DAIMLER-BENZ` | `MERCEDES-BENZ` | `41` |
| `FORD (GB)` | `FORD` | `18` |
| `-` | `NULL` | `15` |
| `Westfalen Mobil GmbH` | `WESTFALEN MOBIL GMBH` | `9` |
| `Chery, OMODA` | `CHERY, OMODA` | `8` |
| `Augment` | `AUGMENT` | `3` |
| `M.G.` | `MG` | `3` |

### Newly Discovered Messy Brand Variants (Not Seen in Step 1's 5,000-Row Sample)

These unmerged variants surfaced across the full 633,954-row fleet and are prime candidates for expanding `BRAND_ALIASES` in Step 3:
- **Spacing/punctuation duplicates:** `VAN-HOOL` (140) vs `VAN HOOL` (4); `LMC` (58) vs `L.M.C.` (5); `SAME-DEUTZ-FAHR` (43) vs `SAME DEUTZ-FAHR` (11); `V.E.B.` (39) vs `VEB` (8); `JETLOADER` (20) vs `JET LOADER` (11); `DONGFENG` (16) vs `DONG FENG` (15); `EFS` (13) vs `E.F.S.` (10); `FN` (16) vs `F.N.` (6); `MATRA` (17) vs `MA.TRA` (3); `P.F.T.` (17) vs `PFT` (3); `ACMA` (12) vs `A.C.M.A.` (1); `B.C.W.` (9) vs `BCW` (3); `AL-KO` (11) vs `ALKO` (1); `A.M.C.` (8) vs `AMC` (2); `DELOREAN` (6) vs `DE LOREAN` (1).
- **Legal suffixes / compound chassis+bodywork / abbreviations:** `TALSON TRAILERS B.V.` (289), `BARTHAU-BRACHB.` (251), `INT.HARV.IHC` (80) vs `INTER. HARVESTER` (43), `FIAT/HYMER` (62), `FIAT/PILOTE` (12), `FORD/HYMER` (10), `BÜRSTNER GMBH` (30), `JUNGE FAHRZEUGBAU GMBH` (28), `OPEL AUTOMOBILE GMBH` (18), `EDER GMBH` (10), `Chery, OMODA` (8), `KG Mobility` (109, rebranded SsangYong).

### Sample Junk Model Values Nulled (`parc_vehicles`)

`"-"` (`697`), `"*"` (`435`), `"---"` (`39`), `"N/A"` (`21`), `"--"` (`11`), `"//"` (`1`), `"NA"` (`1`), `"*    *********"` (`1`) — **1,206** nulled placeholders + **838** whitespace/comma cleanups = **2,044** total `model_raw` values fixed.

---

## 5 Live SQL Verification Queries + Timing (`EXPLAIN ANALYZE`)

### Query 1 — Total Active Vehicles (`Parc 2026-12`) by `fuel_group`

```sql
SELECT
  fuel_group,
  COUNT(*) AS vehicles,
  ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 2) AS pct_share
FROM parc_vehicles
WHERE snapshot_month = '2026-12'
GROUP BY fuel_group
ORDER BY vehicles DESC;
```

| `fuel_group` | `vehicles` | `pct_share` |
| --- | ---: | ---: |
| `PETROL` | `236,892` | `37.37%` |
| `DIESEL` | `219,908` | `34.69%` |
| `HEV` | `65,124` | `10.27%` |
| `BEV` | `53,050` | `8.37%` |
| `UNKNOWN` | `38,738` | `6.11%` |
| `PHEV` | `19,327` | `3.05%` |
| `GAS_ALT` | `904` | `0.14%` |
| `OTHER` | `11` | `0.00%` |

- **Timing:** Planning `0.130 ms` | Execution **`123.008 ms`** (`Parallel Seq Scan`, 2 workers; `Buffers: shared hit=15771 read=10949`)

### Query 2 — Top 10 Passenger Car (`M1`) Brands (`brand_normalized`)

```sql
SELECT
  brand_normalized,
  COUNT(*) AS vehicles,
  ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 2) AS pct_share
FROM parc_vehicles
WHERE snapshot_month = '2026-12'
  AND category_eu = 'M1'
GROUP BY brand_normalized
ORDER BY vehicles DESC
LIMIT 10;
```

| `brand_normalized` | `vehicles` | `pct_share` |
| --- | ---: | ---: |
| `VOLKSWAGEN` | `61,858` | `14.14%` |
| `BMW` | `45,825` | `10.48%` |
| `MERCEDES-BENZ` | `39,322` | `8.99%` |
| `AUDI` | `35,870` | `8.20%` |
| `RENAULT` | `22,646` | `5.18%` |
| `SKODA` | `21,552` | `4.93%` |
| `FORD` | `19,059` | `4.36%` |
| `PEUGEOT` | `19,049` | `4.35%` |
| `OPEL` | `12,236` | `2.80%` |
| `CITROEN` | `11,568` | `2.64%` |

- **Timing:** Planning `0.102 ms` | Execution **`100.799 ms`** (`Parallel Seq Scan`, 2 workers; `Buffers: shared hit=15984 read=10736`)

### Query 3 — November 2026 New `M1` Registrations (`CODEOP = 'N'`) by `fuel_group`

```sql
SELECT
  fuel_group,
  COUNT(*) AS registrations,
  ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 2) AS pct_share
FROM delta_operations
WHERE operation_month = '2026-11'
  AND operation_code = 'N'
  AND category_eu = 'M1'
GROUP BY fuel_group
ORDER BY registrations DESC;
```

| `fuel_group` | `registrations` | `pct_share` |
| --- | ---: | ---: |
| **`BEV`** | **`1,633`** | **`44.35%`** |
| `HEV` | `1,001` | `27.19%` |
| `PETROL` | `609` | `16.54%` |
| `DIESEL` | `223` | `6.06%` |
| `PHEV` | `212` | `5.76%` |
| `GAS_ALT` | `4` | `0.11%` |

- **EV Takeaway:** Pure BEV hit **`44.35%`** of new `M1` registrations (`3,682` total); combined plug-in (`BEV` + `PHEV`) reached **`50.11%`** (`1,845` cars).
- **Timing:** Planning `0.097 ms` | Execution **`1.389 ms`** (**`Bitmap Index Scan` on `idx_delta_month_cateu_op`**; `Buffers: shared hit=965`)

### Query 4 — Operational Leasing Share of `M1` Passenger Cars (`Parc 2026-12`)

```sql
SELECT
  COUNT(*) AS total_m1,
  COUNT(*) FILTER (WHERE is_leasing_operational = true) AS leasing_true,
  COUNT(*) FILTER (WHERE is_leasing_operational = false) AS leasing_false,
  COUNT(*) FILTER (WHERE is_leasing_operational IS NULL) AS leasing_null,
  ROUND(100.0 * COUNT(*) FILTER (WHERE is_leasing_operational = true) / COUNT(*), 2) AS leasing_pct_share
FROM parc_vehicles
WHERE snapshot_month = '2026-12'
  AND category_eu = 'M1';
```

| `total_m1` | `leasing_true` | `leasing_false` | `leasing_null` | `leasing_pct_share` |
| ---: | ---: | ---: | ---: | ---: |
| `437,420` | `55,650` | `381,770` | `0` | **`12.72%`** |

- **Timing:** Planning `0.077 ms` | Execution **`105.088 ms`** (`Parallel Seq Scan`, 2 workers; `Buffers: shared hit=15003 read=11701`)

### Query 5 — Normalization Fixes & Sentinel Cleanup Counts

```sql
SELECT
  'parc_vehicles (2026-12)' AS dataset,
  COUNT(*) AS total_rows,
  COUNT(*) FILTER (WHERE brand_raw IS DISTINCT FROM brand_normalized) AS brands_fixed,
  COUNT(*) FILTER (WHERE model_raw IS DISTINCT FROM model_normalized) AS models_fixed,
  COUNT(*) FILTER (WHERE bodywork_raw IS DISTINCT FROM bodywork_normalized) AS bodywork_fixed,
  COUNT(*) FILTER (WHERE color_raw IS DISTINCT FROM color_normalized) AS colors_sentinel_nulled,
  COUNT(*) FILTER (WHERE category_eu_raw IS DISTINCT FROM category_eu) AS cateu_sentinel_nulled,
  COUNT(*) FILTER (WHERE origin_country_raw IS DISTINCT FROM origin_country) AS origin_sentinel_nulled
FROM parc_vehicles
WHERE snapshot_month = '2026-12'
UNION ALL
SELECT
  'delta_operations (2026-11)' AS dataset,
  COUNT(*) AS total_rows,
  COUNT(*) FILTER (WHERE brand_raw IS DISTINCT FROM brand_normalized) AS brands_fixed,
  COUNT(*) FILTER (WHERE model_raw IS DISTINCT FROM model_normalized) AS models_fixed,
  COUNT(*) FILTER (WHERE bodywork_raw IS DISTINCT FROM bodywork_normalized) AS bodywork_fixed,
  COUNT(*) FILTER (WHERE color_raw IS DISTINCT FROM color_normalized) AS colors_sentinel_nulled,
  COUNT(*) FILTER (WHERE category_eu_raw IS DISTINCT FROM category_eu) AS cateu_sentinel_nulled,
  COUNT(*) FILTER (WHERE origin_country_raw IS DISTINCT FROM origin_country) AS origin_sentinel_nulled
FROM delta_operations
WHERE operation_month = '2026-11';
```

| `dataset` | `total_rows` | `brands_fixed` | `models_fixed` | `bodywork_fixed` | `colors_sentinel_nulled` | `cateu_sentinel_nulled` | `origin_sentinel_nulled` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `parc_vehicles (2026-12)` | `633,954` | `45,884` | `2,044` | `203` | `33,822` | `58,453` | `123` |
| `delta_operations (2026-11)` | `23,072` | `1,482` | `62` | `2` | `407` | `897` | `2` |

- **Timing:** Planning `0.148 ms` | Execution **`129.992 ms`** (`Parallel Seq Scan` on `parc_vehicles` + `Seq Scan` on `delta_operations`; `Buffers: shared hit=15967 read=11969`)

*(Planner note: `Q1`, `Q2`, `Q4`, and `Q5` correctly chose `Parallel Seq Scan` because only 1 `snapshot_month` currently resides in `parc_vehicles`. As additional monthly snapshots accumulate, `idx_parc_snapshot_*` B-tree indexes will prune prior months automatically.)*

---

## Verification Status

- `npm run typecheck` (`tsc --noEmit`): **Passed** (0 errors)
- `npm test` (`tsx --test tests/normalize.test.ts`): **Passed** (12/12 tests, 6 suites, 0 failures)
- `npm run db:migrate`: **Passed** (`001_init.sql` applied)
- Two-stage ingest (`--limit 5000` smoke runs + 100% full ingests + idempotency skip check): **Passed**
- `.env` is gitignored; no `data/` raw files, API server, or webhook code were created.
