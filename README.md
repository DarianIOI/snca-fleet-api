# SNCA Fleet & Delta Normalizer API

Production-grade streaming ETL, normalization engine, REST API, visual explorer, and HMAC-signed webhook system for Luxembourg's official vehicle registry on [`data.public.lu`](https://data.public.lu).

---

## Problem & Solution

Luxembourg's SNCA publishes two flagship open datasets every month—**Parc Automobile** (active fleet snapshot) and **Opérations Delta** (new registrations, imports, keeper transfers, deregistrations, exports)—but working with them directly is painful:

- **~850 MB monthly XML dumps** (`Parc_Automobile_202612.xml` = `891.6 MB` / `633,954` records) that crash naive DOM parsers and spreadsheets.
- **No API, no webhooks, and 65 open portal discussions** from developers trying to parse, clean, and monitor monthly releases.
- **Dirty, inconsistent values** across legacy and post-TRVIM exports: split brand spellings (`MERCEDES`, `MERCEDES-BENZ`, `DAIMLER-BENZ`, `FORD (D)`, `OPEL AUTOMOBILE GMBH`, `INT.HARV.IHC`), placeholder junk (`*`, `-`, `N/A`), bodywork typos (`Carroserrie non définie`), and `ZZ` / `Non-spécifiée` sentinels.
- **PDF documentation drift (`v1.9.1`)**: the official doc lists `<OPE>` (live XML uses `<CODEOP>`), shows `DD/MM/YYYY` dates (live XML uses `YYYYMMDD`), omits `mWLTP`/`CO2WLTP`/`eWLTP` from the field table, and still shows 7 deprecated columns (`I4x4`, `ABS`, `ASR`, `PLAAVA`, `PLAARR`, `PLASAV`, `PLASAR`).

**What this project provides:**
- Constant-memory HTTPS → SAX (`saxes`) → PostgreSQL 18 `COPY ... FROM STDIN` streaming ingester with transactional rollback and idempotency checks.
- Pure, unit-tested TypeScript normalizer keeping both raw and canonical columns (`brand_raw` + `brand_normalized`, derived `fuel_group`).
- Materialized views (`mv_parc_summary`, `mv_delta_summary`) refreshed via `REFRESH MATERIALIZED VIEW CONCURRENTLY` for sub-3ms analytics.
- Fastify v5 + Zod v4 REST API with OpenAPI 3.1 + Scalar interactive docs (`/docs`), keyset cursor pagination, and a live Explorer Dashboard (`/`).
- Automated `data.public.lu` watcher (`npm run watch:once`) dispatching SSRF-guarded, HMAC-SHA256-signed, retried JSON or Discord embed webhooks.

---

## Architecture

```mermaid
flowchart LR
  src["data.public.lu API\n(850 MB XML + Delta)"] --> watcher["Watcher\n(src/watcher.ts)"]
  watcher --> stream["saxes Streaming Parser\n+ Normalizer"]
  stream --> db["PostgreSQL 18\n(COPY + Materialized Views)"]
  db --> api["Fastify v5 REST API\n(Zod + OpenAPI 3.1 / Scalar)"]
  api --> ui["Visual Explorer\n(GET /)"]
  db --> hooks["Webhook Engine\n(HMAC-SHA256, SSRF Guard, Retries)"]
  hooks --> targets["External JSON Endpoints\n& Discord Embeds"]
```

---

## Verified Engineering Benchmarks

All figures measured on local PostgreSQL 18.7 (`snca_fleet`) against live December 2026 releases (`Parc_Automobile_202612.xml`, `Operations_Delta_202611.xml`):

| Metric | Measured Result | Notes |
| --- | ---: | --- |
| Full `Parc` XML stream + `COPY` load | **`77.63 s`** (`8,167 rows/s`) | `850.33 MB` / `633,954` rows, active B-tree indexes |
| Peak memory during `850 MB` ingest | **`42.52 MB` heap** (`132.11 MB` RSS) | Flat memory via backpressure-aware `pg-copy-streams` |
| Full `Delta` XML stream + `COPY` load | **`3.04 s`** (`7,580 rows/s`) | `31.61 MB` / `23,072` rows |
| Fleet fuel breakdown (`633,954` rows) | `123.01 ms` → **`2.29 ms`** | **53.7× speedup** via `mv_parc_summary` (`1.3 MB`) |
| Top 10 `M1` brands query | `100.80 ms` → **`0.57 ms`** | **177.2× speedup** via `Bitmap Index Scan` |
| `M1` operational leasing share | `105.09 ms` → **`0.15 ms`** | **705.3× speedup** via `mv_parc_summary` |
| Nov 2026 new `M1` EV share (`CODEOP='N'`) | `1.39 ms` → **`0.24 ms`** | **5.9× speedup** via `mv_delta_summary` (`608 kB`) |
| Deep cursor page (`id > 500,000`, `LIMIT 25`) | **`0.29 ms`** | Keyset pagination on `parc_vehicles_pkey` (8 buffers) |
| Dirty brand values auto-normalized (`Parc`) | **`46,166` rows** (`7.28%`) | Plus `2,044` model cleanups & `203` bodywork typo fixes |

**Live Dataset Highlight (`2026-11` / `2026-12`):** Luxembourg's active fleet totals **633,954** vehicles (`437,420` `M1` passenger cars; `10.24%` overall / `12.72%` `M1` operational leasing). In November 2026, pure BEVs hit **`44.35%`** (`1,633` / `3,682`) of new `M1` registrations, and combined plug-ins (`BEV` + `PHEV`) reached **`50.11%`**.

---

## Quick Start

### Option A: Docker Compose

```bash
cp .env.example .env
# Edit .env and set a strong ADMIN_API_KEY

docker compose up -d --build
docker compose exec api node dist/migrate.js
docker compose exec api node dist/ingest.js --dataset delta --no-webhooks
docker compose exec api node dist/ingest.js --dataset parc --no-webhooks
```

### Option B: Local Node.js + PostgreSQL 18

```bash
npm install
cp .env.example .env
# Ensure DATABASE_URL points to a local database named `snca_fleet`

npm run db:migrate
npm run ingest -- --dataset delta --no-webhooks
npm run ingest -- --dataset parc --no-webhooks
npm run dev
```

Open:
- **Visual Explorer Dashboard:** `http://localhost:3000/`
- **Interactive Scalar API Docs:** `http://localhost:3000/docs`
- **Raw OpenAPI 3.1 JSON:** `http://localhost:3000/openapi.json`
- **Health Check:** `http://localhost:3000/health`

Run checks & automation:
```bash
npm run typecheck
npm run build
npm test
npm run watch:once -- --dry-run
```

---

## API & Webhook Quick Examples

```bash
# 1. Active fleet overview (materialized view, ~2 ms)
curl -s "http://localhost:3000/api/v1/stats/fleet" | jq

# 2. November 2026 new M1 passenger car registrations & EV market share
curl -s "http://localhost:3000/api/v1/stats/deltas?operation_code=N&category_eu=M1" | jq

# 3. Register an HMAC-signed webhook (requires X-Admin-Key)
curl -s -X POST "http://localhost:3000/api/v1/webhooks" \
  -H "Content-Type: application/json" \
  -H "X-Admin-Key: $ADMIN_API_KEY" \
  -d '{
    "name": "Fleet Analytics Consumer",
    "target_url": "https://example.com/webhooks/snca",
    "format": "json",
    "events": ["parc.ingested", "delta.ingested"]
  }' | jq
```

### Verifying `X-SNCA-Signature` (Node.js)

Every `json` webhook delivery includes `X-SNCA-Event`, `X-SNCA-Delivery-Id`, `X-SNCA-Timestamp`, and `X-SNCA-Signature: sha256=<hex>` signed over `${timestamp}.${rawBody}`:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifySncaWebhook(secret, timestamp, rawBody, signatureHeader) {
  const expected =
    "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader ?? "", "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
```

---

## Project Layout & Docs

- [`public/index.html`](public/index.html) — Live single-page Luxembourg Vehicle Registry Explorer (`GET /`)
- [`src/ingest.ts`](src/ingest.ts) — Streaming XML → PostgreSQL `COPY` ingester + concurrent MV refresh + webhook dispatch
- [`src/watcher.ts`](src/watcher.ts) — `data.public.lu` update detector (`npm run watch:once`)
- [`src/lib/webhooks.ts`](src/lib/webhooks.ts) — SSRF guard, HMAC-SHA256 signer, Discord embed formatter, retry engine
- [`scripts/probe_xml.ts`](scripts/probe_xml.ts) — HTTP streaming XML benchmark & dirty-data profiler
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — Docker Compose, `systemd` service/timer, and `crontab` guide
- [`docs/dev-log/`](docs/dev-log/) — Detailed step-by-step engineering reports (`STEP1_REPORT.md`–`STEP4_REPORT.md`)

---

## Data Attribution & License

- **Source Data:** Société Nationale de Circulation Automobile (SNCA), Luxembourg — published on [`data.public.lu`](https://data.public.lu) (`parc-automobile-du-luxembourg` and `operations-delta-des-vehicules-au-luxembourg`) under **CC0 1.0** (Public Domain Dedication).
- **Code License:** [MIT](LICENSE)
