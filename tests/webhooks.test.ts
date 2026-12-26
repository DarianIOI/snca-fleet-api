import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createPool } from "../src/db.js";
import {
  dispatchEventWebhooks,
  validateWebhookUrl,
  verifyWebhookSignature,
} from "../src/lib/webhooks.js";

const TEST_ADMIN_KEY = "test-admin-key-step4";

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  rawBody: string;
}

describe("Webhook Engine & Admin Routes", () => {
  let app: FastifyInstance;
  let strictApp: FastifyInstance;
  let pool: ReturnType<typeof createPool>;
  let mockServer: http.Server;
  let mockBaseUrl: string;
  let captured: CapturedRequest[] = [];
  let responder: (req: http.IncomingMessage, attemptIndex: number) => { status: number; body: string };
  const createdIds: string[] = [];

  before(async () => {
    pool = createPool();
    captured = [];
    responder = () => ({ status: 200, body: JSON.stringify({ ok: true }) });

    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const attemptIndex = captured.length;
        captured.push({
          method: req.method ?? "",
          url: req.url ?? "",
          headers: req.headers,
          rawBody,
        });
        const reply = responder(req, attemptIndex);
        res.writeHead(reply.status, { "Content-Type": "application/json" });
        res.end(reply.body);
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const addr = mockServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    app = await buildApp({
      pool,
      logger: false,
      rateLimitMax: 1000,
      adminApiKey: TEST_ADMIN_KEY,
      allowLocalWebhooks: true,
      webhookRetryDelaysMs: [50, 100],
    });
    await app.ready();

    strictApp = await buildApp({
      pool,
      logger: false,
      rateLimitMax: 1000,
      adminApiKey: TEST_ADMIN_KEY,
      allowLocalWebhooks: false,
      webhookRetryDelaysMs: [50, 100],
    });
    await strictApp.ready();
  });

  after(async () => {
    for (const id of createdIds) {
      await pool.query("DELETE FROM webhook_subscriptions WHERE id = $1", [id]).catch(() => {});
    }
    await app.close();
    await strictApp.close();
    await new Promise<void>((resolve, reject) =>
      mockServer.close((err) => (err ? reject(err) : resolve())),
    );
    await pool.end();
  });

  it("rejects unauthenticated and invalid X-Admin-Key requests with 401", async () => {
    const missing = await app.inject({ method: "GET", url: "/api/v1/webhooks" });
    assert.equal(missing.statusCode, 401);
    assert.equal(missing.json().error, "UNAUTHORIZED");

    const wrong = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": "wrong-key" },
    });
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json().error, "UNAUTHORIZED");
  });

  it("SSRF guard blocks local, private, link-local, and HTTP URLs when allowLocalWebhooks=false", async () => {
    const blockedUrls = [
      "http://127.0.0.1:9999/hook",
      "http://169.254.169.254/latest/meta-data",
      "https://10.0.0.1/hook",
      "https://172.16.5.4/hook",
      "https://192.168.1.10/hook",
      "https://localhost/hook",
      "https://[::1]/hook",
    ];

    for (const url of blockedUrls) {
      await assert.rejects(() => validateWebhookUrl(url, { allowLocal: false, resolveDns: false }));

      const res = await strictApp.inject({
        method: "POST",
        url: "/api/v1/webhooks",
        headers: { "x-admin-key": TEST_ADMIN_KEY },
        payload: {
          name: "SSRF Test",
          target_url: url,
          format: "json",
          events: ["delta.ingested"],
        },
      });
      assert.equal(res.statusCode, 400, `Expected 400 for blocked URL ${url}`);
    }
  });

  it("supports full CRUD lifecycle and reveals signing secret only once on creation", async () => {
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      payload: {
        name: "Lifecycle Hook",
        target_url: `${mockBaseUrl}/lifecycle`,
        format: "json",
        events: ["parc.ingested", "delta.ingested"],
      },
    });
    assert.equal(createRes.statusCode, 201);
    const created = createRes.json();
    createdIds.push(created.id);
    assert.match(created.secret, /^[0-9a-f]{64}$/);

    const listRes = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(listRes.statusCode, 200);
    const item = listRes.json().data.find((w: { id: string }) => w.id === created.id);
    assert.ok(item);
    assert.equal("secret" in item, false);
    assert.equal(item.secret_masked, `whsec_****${created.secret.slice(-4)}`);

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/webhooks/${created.id}`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      payload: {
        name: "Lifecycle Hook Updated",
        is_active: false,
        events: ["delta.ingested"],
      },
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().name, "Lifecycle Hook Updated");
    assert.equal(patchRes.json().is_active, false);
    assert.deepEqual(patchRes.json().events, ["delta.ingested"]);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/webhooks/${created.id}`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(delRes.json().deleted, true);

    const deliveriesAfterDelete = await app.inject({
      method: "GET",
      url: `/api/v1/webhooks/${created.id}/deliveries`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(deliveriesAfterDelete.statusCode, 404);
  });

  it("delivers signed webhook.test events and verifies HMAC-SHA256 signatures", async () => {
    captured = [];
    responder = () => ({ status: 200, body: '{"received":true}' });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      payload: {
        name: "HMAC Test Hook",
        target_url: `${mockBaseUrl}/test-hook`,
        format: "json",
        events: ["delta.ingested"],
      },
    });
    const sub = createRes.json();
    createdIds.push(sub.id);

    const testRes = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/${sub.id}/test`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(testRes.statusCode, 200);
    const delivery = testRes.json();
    assert.equal(delivery.status, "delivered");
    assert.equal(delivery.http_status, 200);
    assert.equal(delivery.attempt_count, 1);

    assert.equal(captured.length, 1);
    const req = captured[0];
    const timestamp = String(req.headers["x-snca-timestamp"]);
    const signature = String(req.headers["x-snca-signature"]);
    assert.equal(req.headers["x-snca-event"], "webhook.test");
    assert.equal(req.headers["x-snca-delivery-id"], String(delivery.delivery_id));
    assert.equal(verifyWebhookSignature(sub.secret, timestamp, req.rawBody, signature), true);
    assert.equal(
      verifyWebhookSignature(sub.secret, timestamp, req.rawBody + " ", signature),
      false,
    );
  });

  it("retries 503 responses up to attempt 3 and stops after 1 attempt on 400", async () => {
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      payload: {
        name: "Retry Proof Hook",
        target_url: `${mockBaseUrl}/retry-hook`,
        format: "json",
        events: ["delta.ingested"],
      },
    });
    const sub = createRes.json();
    createdIds.push(sub.id);

    // Fail twice with 503, succeed on attempt 3
    captured = [];
    responder = (_req, idx) =>
      idx < 2
        ? { status: 503, body: "temporary outage" }
        : { status: 200, body: '{"recovered":true}' };

    const retryRes = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/${sub.id}/test`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(retryRes.statusCode, 200);
    const retryBody = retryRes.json();
    assert.equal(retryBody.status, "delivered");
    assert.equal(retryBody.attempt_count, 3);
    assert.equal(retryBody.http_status, 200);
    assert.equal(captured.length, 3);

    // Non-retryable 400 must fail immediately on attempt 1
    captured = [];
    responder = () => ({ status: 400, body: "bad payload" });

    const failRes = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/${sub.id}/test`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(failRes.statusCode, 200);
    const failBody = failRes.json();
    assert.equal(failBody.status, "failed");
    assert.equal(failBody.attempt_count, 1);
    assert.equal(failBody.http_status, 400);
    assert.equal(captured.length, 1);

    const logsRes = await app.inject({
      method: "GET",
      url: `/api/v1/webhooks/${sub.id}/deliveries?limit=10`,
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(logsRes.statusCode, 200);
    assert.equal(logsRes.json().data.length, 2);
  });

  it("dispatches delta.ingested with live 2026-11 summary stats to JSON and Discord subscribers", async () => {
    captured = [];
    responder = () => ({ status: 200, body: '{"ok":true}' });

    const jsonSubRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      payload: {
        name: "Delta JSON Hook",
        target_url: `${mockBaseUrl}/delta-json`,
        format: "json",
        events: ["delta.ingested"],
      },
    });
    const jsonSub = jsonSubRes.json();
    createdIds.push(jsonSub.id);

    const discordSubRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      payload: {
        name: "Delta Discord Hook",
        target_url: `${mockBaseUrl}/delta-discord`,
        format: "discord",
        events: ["delta.ingested"],
      },
    });
    const discordSub = discordSubRes.json();
    createdIds.push(discordSub.id);

    const summary = await dispatchEventWebhooks(pool, "delta.ingested", "2026-11", null, {
      allowLocal: true,
      retryDelaysMs: [50, 100],
    });
    assert.ok(summary.matched_subscriptions >= 2);
    assert.ok(summary.delivered >= 2);

    const jsonReq = captured.find((c) => c.url === "/delta-json");
    assert.ok(jsonReq, "Expected JSON webhook delivery");
    assert.equal(
      verifyWebhookSignature(
        jsonSub.secret,
        String(jsonReq.headers["x-snca-timestamp"]),
        jsonReq.rawBody,
        String(jsonReq.headers["x-snca-signature"]),
      ),
      true,
    );
    const jsonPayload = JSON.parse(jsonReq.rawBody);
    assert.equal(jsonPayload.event, "delta.ingested");
    assert.equal(jsonPayload.period_month, "2026-11");
    assert.equal(jsonPayload.summary.total_operations, 23072);
    assert.equal(jsonPayload.summary.new_m1_registrations.bev_count, 1633);
    assert.equal(jsonPayload.summary.new_m1_registrations.bev_pct, 44.35);
    assert.equal(jsonPayload.summary.new_m1_registrations.combined_plugin_pct, 50.11);

    const discordReq = captured.find((c) => c.url === "/delta-discord");
    assert.ok(discordReq, "Expected Discord webhook delivery");
    const discordPayload = JSON.parse(discordReq.rawBody);
    assert.equal(discordPayload.username, "SNCA Fleet Watcher");
    assert.ok(Array.isArray(discordPayload.embeds));
    assert.match(discordPayload.embeds[0].title, /2026-11/);
    const fieldsText = JSON.stringify(discordPayload.embeds[0].fields);
    assert.match(fieldsText, /44\.35%/);
  });

  it("documents webhook routes and AdminApiKey security scheme in OpenAPI 3.1", async () => {
    const res = await app.inject({ method: "GET", url: "/openapi.json" });
    assert.equal(res.statusCode, 200);
    const spec = res.json();
    assert.ok(spec.components?.securitySchemes?.AdminApiKey);
    for (const path of [
      "/api/v1/webhooks",
      "/api/v1/webhooks/{id}",
      "/api/v1/webhooks/{id}/test",
      "/api/v1/webhooks/{id}/deliveries",
    ]) {
      assert.ok(path in spec.paths, `Expected ${path} in OpenAPI spec`);
    }
  });
});
