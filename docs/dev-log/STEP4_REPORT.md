# Step 4 Report — Automated `data.public.lu` Watcher & Webhook Engine

> **Scope:** PostgreSQL webhook tables (`003_webhooks.sql`), SSRF-guarded / HMAC-SHA256-signed / retried webhook dispatcher (`src/lib/webhooks.ts`), admin-protected management routes (`src/routes/webhooks.ts`), automatic dispatch wired into `src/ingest.ts`, scheduled `data.public.lu` watcher (`src/watcher.ts`), and full integration test suite (`tests/webhooks.test.ts`). No frontend UI or deployment configs were created yet (Step 5).

---

## Webhook & Watcher Architecture Summary

### Database Tables Added (`db/migrations/003_webhooks.sql`)

| Table | Primary Key | Key Columns & Constraints | Indexes |
| --- | --- | --- | --- |
| `webhook_subscriptions` | `UUID` (`gen_random_uuid()`) | `name`, `target_url`, `format` (`json` \| `discord`), `events` (`TEXT[]` subset of `['parc.ingested', 'delta.ingested']`), `secret` (32-byte hex), `is_active` (`BOOLEAN`), `created_at`, `updated_at` | PK |
| `webhook_deliveries` | `BIGSERIAL` | `subscription_id` (`ON DELETE CASCADE`), `ingestion_run_id` (`ON DELETE SET NULL`), `event_type` (`parc.ingested` \| `delta.ingested` \| `webhook.test`), `payload` (`JSONB`), `status` (`pending` \| `delivered` \| `failed`), `attempt_count`, `http_status`, `response_snippet` (max 500 chars), `last_error`, `created_at`, `delivered_at` | `(subscription_id, created_at DESC)`, `(status)` |

### Admin-Protected Webhook Routes (`src/routes/webhooks.ts`)

All endpoints require `X-Admin-Key` verified with constant-time `crypto.timingSafeEqual` (`401 UNAUTHORIZED` if missing/wrong) and are documented in OpenAPI 3.1 / Scalar under security scheme `AdminApiKey`:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/webhooks` | Create subscription; returns 64-char hex signing `secret` **once** (`201`) |
| `GET` | `/api/v1/webhooks` | List subscriptions with masked secret (`whsec_****<last4>`) |
| `PATCH` | `/api/v1/webhooks/:id` | Toggle `is_active` or update `name`, `events`, or `format` |
| `DELETE` | `/api/v1/webhooks/:id` | Delete subscription (cascades to delivery logs) |
| `POST` | `/api/v1/webhooks/:id/test` | Send a live `webhook.test` delivery and return status, HTTP code, attempts, and latency |
| `GET` | `/api/v1/webhooks/:id/deliveries` | Inspect recent delivery logs (`limit` `1..100`, default `20`) |

### Security, Reliability & Automation Controls

- **Admin Auth:** `ADMIN_API_KEY` in `.env` (template in `.env.example`), compared via `crypto.timingSafeEqual`.
- **SSRF Guard (`validateWebhookUrl`):** Enforces `https://` unless `ALLOW_LOCAL_WEBHOOKS=true`; rejects embedded credentials, `localhost`/`*.local`, private/loopback/link-local/CGNAT/reserved IPv4 & IPv6 literals (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped `::ffff:*`), and resolves DNS right before every outbound fetch to block DNS rebinding.
- **HMAC-SHA256 Signing:** `json` format sends `X-SNCA-Event`, `X-SNCA-Delivery-Id`, `X-SNCA-Timestamp`, and `X-SNCA-Signature: sha256=<hex>` computed over `${timestamp}.${rawBody}`. Exported `verifyWebhookSignature()` uses constant-time comparison.
- **Discord Embed Format:** `format: "discord"` converts `parc.ingested`, `delta.ingested`, and `webhook.test` into clean Discord embeds with row counts, BEV/plug-in share, and top 3 brands.
- **Retry Policy:** Up to 3 total attempts with exponential backoff (`[2000ms, 10000ms]` prod default; overridable via `WEBHOOK_RETRY_DELAYS_MS` or options) on network/timeout errors, `429`, and `5xx`. Non-`429` `4xx` responses and redirects (`redirect: "manual"`) fail immediately without retrying. Per-request timeout: `10s`.
- **Ingest & Watcher Integration:** `src/ingest.ts` exports `runIngest()` and automatically dispatches `parc.ingested` / `delta.ingested` after `COMMIT` + `REFRESH MATERIALIZED VIEW CONCURRENTLY` (skippable with `--no-webhooks`). `src/watcher.ts` (`npm run watch:once`) checks `data.public.lu` for newer `(period_month, last_modified)` releases, supporting `--dry-run` and `--dataset parc|delta|all`.

---

## Live Watcher Dry-Run Output

Executed `npm run watch:once -- --dry-run` against live `data.public.lu`:

```text
> snca-fleet-api@0.1.0 watch:once
> tsx src/watcher.ts --dry-run

[watcher] Checking data.public.lu for updates (datasets=parc,delta, dryRun=true, webhooks=true)
[up-to-date] parc (2026-12) | file=Parc_Automobile_202612.xml | last_modified=2026-12-04T08:40:49.639000+00:00 | local_run=#4 (633,954 rows)
[up-to-date] delta (2026-11) | file=Operations_Delta_202611.xml | last_modified=2026-12-04T08:35:49.366000+00:00 | local_run=#3 (23,072 rows)
[watcher] All checked datasets are already up to date.
```

---

## Sample Signed Webhook Payload & Headers

Captured from a live `delta.ingested` (`2026-11`, run `#3`) delivery to a local receiver (`verifyWebhookSignature()` returned **`true`**, `http_status = 200`, `attempt_count = 1`, `latency_ms = 32`):

### HTTP Headers

```http
Content-Type: application/json
User-Agent: snca-fleet-api-webhook/1.0
X-SNCA-Event: delta.ingested
X-SNCA-Delivery-Id: 8
X-SNCA-Timestamp: 1798285110
X-SNCA-Signature: sha256=b2a92207b9d19694db244431cd03080a10483fd2a32cc78e709120ace1567460
```

### JSON Body

```json
{
  "event": "delta.ingested",
  "dataset": "delta",
  "period_month": "2026-11",
  "ingestion_run_id": 3,
  "emitted_at": "2026-12-26T11:38:30.328Z",
  "summary": {
    "total_operations": 23072,
    "by_operation_code": [
      { "operation_code": "H", "operations": 9706, "pct_share": 42.07 },
      { "operation_code": "N", "operations": 4589, "pct_share": 19.89 },
      { "operation_code": "T", "operations": 3667, "pct_share": 15.89 },
      { "operation_code": "E1", "operations": 2930, "pct_share": 12.7 },
      { "operation_code": "I", "operations": 1865, "pct_share": 8.08 },
      { "operation_code": "E", "operations": 315, "pct_share": 1.37 }
    ],
    "new_m1_registrations": {
      "total": 3682,
      "bev_count": 1633,
      "bev_pct": 44.35,
      "phev_count": 212,
      "phev_pct": 5.76,
      "combined_plugin_count": 1845,
      "combined_plugin_pct": 50.11,
      "by_fuel_group": [
        { "fuel_group": "BEV", "registrations": 1633, "pct_share": 44.35 },
        { "fuel_group": "HEV", "registrations": 1001, "pct_share": 27.19 },
        { "fuel_group": "PETROL", "registrations": 609, "pct_share": 16.54 },
        { "fuel_group": "DIESEL", "registrations": 223, "pct_share": 6.06 },
        { "fuel_group": "PHEV", "registrations": 212, "pct_share": 5.76 },
        { "fuel_group": "GAS_ALT", "registrations": 4, "pct_share": 0.11 }
      ]
    },
    "top_new_m1_brands": [
      { "brand_normalized": "BMW", "registrations": 500, "pct_share": 13.58 },
      { "brand_normalized": "VOLKSWAGEN", "registrations": 495, "pct_share": 13.44 },
      { "brand_normalized": "MERCEDES-BENZ", "registrations": 340, "pct_share": 9.23 }
    ]
  }
}
```

---

## Verification Results

- `npm run db:migrate`: **Passed** (`003_webhooks.sql` applied; `001_init.sql` & `002_materialized_views.sql` skipped)
- `npm run typecheck` (`tsc --noEmit`): **Passed** (0 errors)
- `npm test`: **Passed** (**30/30** tests across 8 suites, 0 failures, `2.04s`):
  - `tests/normalize.test.ts`: **13/13** passed
  - `tests/api.test.ts`: **10/10** passed
  - `tests/webhooks.test.ts`: **7/7** passed (`401` auth guard, SSRF blocking across 7 private/local/HTTP URLs, full CRUD + one-time secret masking, HMAC-SHA256 verification + tamper rejection, `503×2 → 200` retry proof with `attempt_count = 3` + immediate `400` stop at `attempt_count = 1`, live `delta.ingested` JSON + Discord payloads, OpenAPI 3.1 `AdminApiKey` documentation)
- `npm run watch:once -- --dry-run`: **Passed** (correctly detected both `parc 2026-12` and `delta 2026-11` are up to date)
- Temporary test subscriptions were cleaned up; `.env` remains gitignored; no frontend UI or deployment configs were created.
