-- Step 4: Webhook subscriptions & audited delivery log

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  target_url TEXT NOT NULL,
  format     TEXT NOT NULL DEFAULT 'json' CHECK (format IN ('json', 'discord')),
  events     TEXT[] NOT NULL CHECK (
    cardinality(events) > 0
    AND events <@ ARRAY['parc.ingested', 'delta.ingested']::TEXT[]
  ),
  secret     TEXT NOT NULL,
  is_active  BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id               BIGSERIAL PRIMARY KEY,
  subscription_id  UUID NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  ingestion_run_id BIGINT REFERENCES ingestion_runs(id) ON DELETE SET NULL,
  event_type       TEXT NOT NULL CHECK (event_type IN ('parc.ingested', 'delta.ingested', 'webhook.test')),
  payload          JSONB NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempt_count    INTEGER NOT NULL DEFAULT 0,
  http_status      INTEGER,
  response_snippet TEXT,
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_sub_created
  ON webhook_deliveries (subscription_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status
  ON webhook_deliveries (status);
