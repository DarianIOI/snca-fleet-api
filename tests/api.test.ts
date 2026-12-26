import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { buildPgConfig } from "../src/db.js";

describe("SNCA Fleet & Delta Normalizer REST API", () => {
  let app: FastifyInstance;

  before(async () => {
    app = await buildApp({ logger: false, rateLimitMax: 1000 });
    await app.ready();
  });

  after(async () => {
    await app.close();
  });

  it("GET /health reports database connectivity and latest completed snapshots", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.status, "ok");
    assert.equal(body.database, "connected");
    assert.equal(body.latest.parc.month, "2026-12");
    assert.equal(body.latest.parc.row_count, 633954);
    assert.equal(body.latest.delta.month, "2026-11");
    assert.equal(body.latest.delta.row_count, 23072);
  });

  it("GET /api/v1/meta/runs and /api/v1/meta/months return ingestion metadata", async () => {
    const runsRes = await app.inject({ method: "GET", url: "/api/v1/meta/runs?dataset=parc&limit=5" });
    assert.equal(runsRes.statusCode, 200);
    const runsBody = runsRes.json();
    assert.ok(Array.isArray(runsBody.data));
    assert.ok(runsBody.data.length >= 1);
    assert.equal(runsBody.data[0].dataset_type, "parc");

    const monthsRes = await app.inject({ method: "GET", url: "/api/v1/meta/months" });
    assert.equal(monthsRes.statusCode, 200);
    const monthsBody = monthsRes.json();
    assert.ok(monthsBody.parc_months.includes("2026-12"));
    assert.ok(monthsBody.delta_months.includes("2026-11"));
  });

  it("GET /api/v1/stats/fleet resolves latest month, filters M1/brand, and sets Cache-Control", async () => {
    const allRes = await app.inject({ method: "GET", url: "/api/v1/stats/fleet" });
    assert.equal(allRes.statusCode, 200);
    assert.match(String(allRes.headers["cache-control"]), /max-age=300/);
    const allBody = allRes.json();
    assert.equal(allBody.month, "2026-12");
    assert.equal(allBody.total_vehicles, 633954);
    assert.equal(allBody.top_brands.length, 10);

    const m1Res = await app.inject({
      method: "GET",
      url: "/api/v1/stats/fleet?month=2026-12&category_eu=M1",
    });
    assert.equal(m1Res.statusCode, 200);
    assert.match(String(m1Res.headers["cache-control"]), /max-age=3600/);
    const m1Body = m1Res.json();
    assert.equal(m1Body.total_vehicles, 437420);
    assert.equal(m1Body.leasing.operational_leasing_count, 55650);
    assert.equal(m1Body.leasing.operational_leasing_pct, 12.72);

    const mercRes = await app.inject({
      method: "GET",
      url: "/api/v1/stats/fleet?category_eu=M1&brand=mercedes",
    });
    assert.equal(mercRes.statusCode, 200);
    const mercBody = mercRes.json();
    assert.equal(mercBody.filters.brand, "MERCEDES-BENZ");
    assert.equal(mercBody.total_vehicles, 39322);
  });

  it("GET /api/v1/stats/deltas verifies November 2026 new M1 EV market share", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/stats/deltas?operation_code=N&category_eu=M1",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.month, "2026-11");
    assert.equal(body.total_operations, 3682);
    assert.equal(body.ev_share.bev_count, 1633);
    assert.equal(body.ev_share.bev_pct, 44.35);
    assert.equal(body.ev_share.phev_count, 212);
    assert.equal(body.ev_share.combined_plugin_count, 1845);
    assert.equal(body.ev_share.combined_plugin_pct, 50.11);
  });

  it("GET /api/v1/brands returns ranked leaderboards and merged raw_variants", async () => {
    const parcRes = await app.inject({
      method: "GET",
      url: "/api/v1/brands?category_eu=M1&limit=5",
    });
    assert.equal(parcRes.statusCode, 200);
    const parcBody = parcRes.json();
    assert.equal(parcBody.dataset, "parc");
    assert.equal(parcBody.data.length, 5);
    assert.equal(parcBody.data[0].rank, 1);
    assert.equal(parcBody.data[0].brand_normalized, "VOLKSWAGEN");

    const merc = parcBody.data.find(
      (b: { brand_normalized: string }) => b.brand_normalized === "MERCEDES-BENZ",
    );
    assert.ok(merc, "Expected MERCEDES-BENZ in top 5 M1 brands");
    assert.ok(merc.raw_variants.includes("MERCEDES"));
    assert.ok(merc.raw_variants.includes("MERCEDES-BENZ"));

    const deltaRes = await app.inject({
      method: "GET",
      url: "/api/v1/brands?dataset=delta&operation_code=N&limit=5",
    });
    assert.equal(deltaRes.statusCode, 200);
    const deltaBody = deltaRes.json();
    assert.equal(deltaBody.dataset, "delta");
    assert.equal(deltaBody.month, "2026-11");
    assert.equal(deltaBody.data.length, 5);
  });

  it("GET /api/v1/models returns fast ranked models with fuel, brand, and delta filters", async () => {
    const defaultRes = await app.inject({ method: "GET", url: "/api/v1/models" });
    assert.equal(defaultRes.statusCode, 200);
    const defaultBody = defaultRes.json();
    assert.equal(defaultBody.dataset, "parc");
    assert.equal(defaultBody.month, "2026-12");
    assert.equal(defaultBody.data.length, 10);
    assert.equal(defaultBody.data[0].rank, 1);
    assert.ok(defaultBody.data[0].brand_normalized);
    assert.ok(defaultBody.data[0].model_normalized);
    assert.ok(defaultBody.total_matched > 0);

    const bevRes = await app.inject({
      method: "GET",
      url: "/api/v1/models?fuel_group=BEV&limit=5",
    });
    assert.equal(bevRes.statusCode, 200);
    const bevBody = bevRes.json();
    assert.equal(bevBody.filters.fuel_group, "BEV");
    assert.equal(bevBody.data.length, 5);
    assert.ok(bevBody.data[0].count >= bevBody.data[1].count);

    const mercRes = await app.inject({
      method: "GET",
      url: "/api/v1/models?brand=mercedes&limit=5",
    });
    assert.equal(mercRes.statusCode, 200);
    const mercBody = mercRes.json();
    assert.equal(mercBody.filters.brand, "MERCEDES-BENZ");
    assert.ok(mercBody.data.length > 0);
    for (const row of mercBody.data as Array<{ brand_normalized: string }>) {
      assert.equal(row.brand_normalized, "MERCEDES-BENZ");
    }

    const deltaRes = await app.inject({
      method: "GET",
      url: "/api/v1/models?dataset=delta&operation_code=N&limit=5",
    });
    assert.equal(deltaRes.statusCode, 200);
    const deltaBody = deltaRes.json();
    assert.equal(deltaBody.dataset, "delta");
    assert.equal(deltaBody.month, "2026-11");
    assert.equal(deltaBody.filters.operation_code, "N");
    assert.equal(deltaBody.data.length, 5);

    const badOp = await app.inject({
      method: "GET",
      url: "/api/v1/models?dataset=parc&operation_code=N",
    });
    assert.equal(badOp.statusCode, 400);

    const missingMonth = await app.inject({
      method: "GET",
      url: "/api/v1/models?month=2019-01",
    });
    assert.equal(missingMonth.statusCode, 404);
  });

  it("GET /api/v1/vehicles walks 2 consecutive cursor pages with zero overlap and supports filters", async () => {
    const p1Res = await app.inject({
      method: "GET",
      url: "/api/v1/vehicles?category_eu=M1&fuel_group=BEV&limit=10",
    });
    assert.equal(p1Res.statusCode, 200);
    const p1 = p1Res.json();
    assert.equal(p1.data.length, 10);
    assert.equal(p1.page.has_more, true);
    assert.equal(p1.page.next_cursor, p1.data[9].id);

    const p2Res = await app.inject({
      method: "GET",
      url: `/api/v1/vehicles?category_eu=M1&fuel_group=BEV&limit=10&cursor=${p1.page.next_cursor}`,
    });
    assert.equal(p2Res.statusCode, 200);
    const p2 = p2Res.json();
    assert.equal(p2.data.length, 10);

    const p1Ids = new Set<number>(p1.data.map((r: { id: number }) => r.id));
    for (const row of p2.data as Array<{ id: number }>) {
      assert.equal(p1Ids.has(row.id), false, `Duplicate id ${row.id} across pages`);
      assert.ok(row.id > p1.page.next_cursor);
    }

    const filteredRes = await app.inject({
      method: "GET",
      url: "/api/v1/vehicles?category_eu=M1&leasing=true&min_power_kw=150&min_year=2024&max_year=2026&limit=5",
    });
    assert.equal(filteredRes.statusCode, 200);
    const filtered = filteredRes.json();
    assert.ok(filtered.data.length > 0);
    for (const row of filtered.data as Array<{
      is_leasing_operational: boolean;
      power_kw: number;
      first_registration_date: string;
    }>) {
      assert.equal(row.is_leasing_operational, true);
      assert.ok(row.power_kw >= 150);
      assert.ok(row.first_registration_date >= "2024-01-01");
      assert.ok(row.first_registration_date <= "2026-12-31");
    }
  });

  it("GET /api/v1/deltas walks 2 consecutive cursor pages with zero overlap", async () => {
    const p1Res = await app.inject({
      method: "GET",
      url: "/api/v1/deltas?operation_code=N&limit=10",
    });
    assert.equal(p1Res.statusCode, 200);
    const p1 = p1Res.json();
    assert.equal(p1.data.length, 10);
    assert.equal(p1.page.has_more, true);

    const p2Res = await app.inject({
      method: "GET",
      url: `/api/v1/deltas?operation_code=N&limit=10&cursor=${p1.page.next_cursor}`,
    });
    assert.equal(p2Res.statusCode, 200);
    const p2 = p2Res.json();
    assert.equal(p2.data.length, 10);

    const p1Ids = new Set<number>(p1.data.map((r: { id: number }) => r.id));
    for (const row of p2.data as Array<{ id: number; operation_code: string }>) {
      assert.equal(row.operation_code, "N");
      assert.equal(p1Ids.has(row.id), false);
      assert.ok(row.id > p1.page.next_cursor);
    }
  });

  it("returns structured 400 validation errors on bad query parameters", async () => {
    const badUrls = [
      "/api/v1/stats/fleet?month=2026-99",
      "/api/v1/vehicles?limit=500",
      "/api/v1/vehicles?fuel_group=NUCLEAR",
      "/api/v1/deltas?cursor=-5",
      "/api/v1/brands?dataset=parc&operation_code=N",
      "/api/v1/vehicles?min_year=2026&max_year=2020",
    ];
    for (const url of badUrls) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 400, `Expected 400 for ${url}, got ${res.statusCode}`);
      const body = res.json();
      assert.ok(body.error);
      assert.ok(body.message);
    }
  });

  it("returns 404 for unknown months", async () => {
    const urls = [
      "/api/v1/stats/fleet?month=2019-01",
      "/api/v1/vehicles?month=2019-01",
      "/api/v1/deltas?month=2019-01",
    ];
    for (const url of urls) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 404, `Expected 404 for ${url}, got ${res.statusCode}`);
      assert.equal(res.json().error, "NOT_FOUND");
    }
  });

  it("serves OpenAPI 3.1 JSON at /openapi.json and Scalar docs at /docs", async () => {
    const specRes = await app.inject({ method: "GET", url: "/openapi.json" });
    assert.equal(specRes.statusCode, 200);
    const spec = specRes.json();
    assert.equal(spec.openapi, "3.1.0");
    for (const route of [
      "/health",
      "/api/v1/meta/runs",
      "/api/v1/meta/months",
      "/api/v1/stats/fleet",
      "/api/v1/stats/deltas",
      "/api/v1/brands",
      "/api/v1/models",
      "/api/v1/vehicles",
      "/api/v1/deltas",
    ]) {
      assert.ok(route in spec.paths, `Expected OpenAPI spec to contain ${route}`);
    }

    let docsRes = await app.inject({ method: "GET", url: "/docs" });
    if (docsRes.statusCode === 301 || docsRes.statusCode === 302) {
      const loc = String(docsRes.headers.location ?? "/docs/");
      docsRes = await app.inject({ method: "GET", url: loc });
    }
    assert.equal(docsRes.statusCode, 200);
    assert.match(String(docsRes.headers["content-type"]), /text\/html/i);
    assert.match(docsRes.body, /scalar|openapi\.json/i);
  });

  it("serves Visual Explorer dashboard at GET / and blocks dotfiles like /.env", async () => {
    const homeRes = await app.inject({ method: "GET", url: "/" });
    assert.equal(homeRes.statusCode, 200);
    assert.match(String(homeRes.headers["content-type"]), /text\/html/i);
    assert.match(homeRes.body, /Luxembourg Vehicle Registry Explorer/);
    assert.match(homeRes.body, /id="lang-en"/);
    assert.match(homeRes.body, /id="lang-fr"/);
    assert.match(homeRes.body, /100 % électrique/);
    assert.match(homeRes.body, /Hybride rechargeable/);
    assert.match(homeRes.body, /Non spécifié/);
    assert.match(homeRes.body, /id="model-list"/);

    const envRes = await app.inject({ method: "GET", url: "/.env" });
    assert.equal(envRes.statusCode, 404);
  });

  it("configures Neon SSL cleanly and honors trustProxy headers", async () => {
    const neonReq = buildPgConfig(
      "postgresql://user:pass@ep-cool.eu-central-1.aws.neon.tech/neondb?sslmode=require",
    );
    assert.deepEqual(neonReq.ssl, { rejectUnauthorized: true });

    const neonBare = buildPgConfig(
      "postgresql://user:pass@ep-cool.eu-central-1.aws.neon.tech/neondb",
    );
    assert.deepEqual(neonBare.ssl, { rejectUnauthorized: true });

    const disabled = buildPgConfig("postgresql://postgres:postgres@localhost:5432/snca_fleet?sslmode=disable");
    assert.equal(disabled.ssl, false);

    const local = buildPgConfig("postgresql://postgres:postgres@localhost:5432/snca_fleet");
    assert.equal(local.ssl, undefined);

    const proxyApp = await buildApp({ logger: false, rateLimitMax: 1000 });
    proxyApp.get("/__test_proxy_ip", async (req) => ({ ip: req.ip }));
    await proxyApp.ready();
    try {
      const proxiedRes = await proxyApp.inject({
        method: "GET",
        url: "/__test_proxy_ip",
        headers: { "x-forwarded-for": "203.0.113.42" },
      });
      assert.equal(proxiedRes.statusCode, 200);
      assert.equal(proxiedRes.json().ip, "203.0.113.42");
    } finally {
      await proxyApp.close();
    }
  });
});
