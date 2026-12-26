# Deployment Guide

This guide covers running **SNCA Fleet & Delta Normalizer API** via Docker Compose or natively on a Linux VPS with `systemd` timers.

---

## Option 1: Docker Compose (Recommended for Self-Hosting)

1. Copy `.env.example` to `.env` and set a strong `ADMIN_API_KEY`:
   ```bash
   cp .env.example .env
   ```
   Leave `ALLOW_LOCAL_WEBHOOKS=false` in production so SSRF protection blocks private/loopback IPs and plain `http://` targets.

2. Start PostgreSQL 18 and the API container:
   ```bash
   docker compose up -d --build
   ```

3. Run migrations and perform the initial full ingest inside the `api` container:
   ```bash
   docker compose exec api node dist/migrate.js
   docker compose exec api node dist/ingest.js --dataset delta --no-webhooks
   docker compose exec api node dist/ingest.js --dataset parc --no-webhooks
   ```

4. Verify health and UI:
   - Explorer Dashboard: `http://localhost:3000/`
   - Interactive Scalar API Docs: `http://localhost:3000/docs`
   - Health Check: `http://localhost:3000/health`

5. Schedule the watcher daily (e.g. from host `crontab -e`):
   ```cron
   0 7 * * * cd /opt/snca-fleet-api && /usr/bin/docker compose exec -T api node dist/watcher.js >> /var/log/snca-watcher.log 2>&1
   ```

---

## Option 2: Native Linux Server / VPS (`systemd` + Timer)

Assuming the repo lives at `/opt/snca-fleet-api`, Node.js 22+ and PostgreSQL 18 are installed, and `.env` is configured:

1. Build once:
   ```bash
   cd /opt/snca-fleet-api
   npm ci
   npm run build
   node dist/migrate.js
   ```

2. Create `/etc/systemd/system/snca-fleet-api.service`:
   ```ini
   [Unit]
   Description=SNCA Fleet & Delta Normalizer API
   After=network.target postgresql.service

   [Service]
   Type=simple
   User=node
   WorkingDirectory=/opt/snca-fleet-api
   EnvironmentFile=/opt/snca-fleet-api/.env
   ExecStart=/usr/bin/node dist/server.js
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=multi-user.target
   ```

3. Create `/etc/systemd/system/snca-fleet-watcher.service`:
   ```ini
   [Unit]
   Description=SNCA data.public.lu Watcher (single check)
   After=network-online.target postgresql.service
   Wants=network-online.target

   [Service]
   Type=oneshot
   User=node
   WorkingDirectory=/opt/snca-fleet-api
   EnvironmentFile=/opt/snca-fleet-api/.env
   ExecStart=/usr/bin/node dist/watcher.js
   ```

4. Create `/etc/systemd/system/snca-fleet-watcher.timer`:
   ```ini
   [Unit]
   Description=Run SNCA Watcher daily at 07:00 UTC

   [Timer]
   OnCalendar=*-*-* 07:00:00 UTC
   Persistent=true

   [Install]
   WantedBy=timers.target
   ```

5. Enable and start both units:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now snca-fleet-api.service
   sudo systemctl enable --now snca-fleet-watcher.timer
   sudo systemctl list-timers snca-fleet-watcher.timer
   ```

Alternatively, trigger the watcher from `crontab -e`:
```cron
0 7 * * * cd /opt/snca-fleet-api && /usr/bin/npm run watch:once >> /var/log/snca-watcher.log 2>&1
```
