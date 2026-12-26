import { fileURLToPath } from "node:url";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import scalarApiReference from "@scalar/fastify-api-reference";
import Fastify, { type FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type pg from "pg";
import { createPool } from "./db.js";
import { errorHandler } from "./lib/errors.js";
import { brandsRoutes } from "./routes/brands.js";
import { healthRoutes } from "./routes/health.js";
import { metaRoutes } from "./routes/meta.js";
import { modelsRoutes } from "./routes/models.js";
import { statsRoutes } from "./routes/stats.js";
import { vehiclesRoutes } from "./routes/vehicles.js";
import { webhooksRoutes } from "./routes/webhooks.js";

export interface BuildAppOptions {
  pool?: pg.Pool;
  logger?: boolean;
  trustProxy?: boolean;
  rateLimitMax?: number;
  adminApiKey?: string;
  allowLocalWebhooks?: boolean;
  webhookRetryDelaysMs?: number[];
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const ownsPool = !options.pool;
  const pool = options.pool ?? createPool();

  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: options.trustProxy ?? true,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);

  await app.register(cors, {
    origin: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"],
  });

  await app.register(rateLimit, {
    max: options.rateLimitMax ?? 120,
    timeWindow: "1 minute",
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "SNCA Fleet & Delta Normalizer API",
        description:
          "REST API over Luxembourg's SNCA vehicle registry (`data.public.lu`): normalized active fleet snapshots (`Parc Automobile`), monthly operations (`Opérations Delta`), and admin-protected HMAC-signed webhooks.",
        version: "1.0.0",
      },
      components: {
        securitySchemes: {
          AdminApiKey: {
            type: "apiKey",
            in: "header",
            name: "X-Admin-Key",
            description: "Admin API key required for `/api/v1/webhooks` management routes.",
          },
        },
      },
      tags: [
        { name: "Health", description: "Database connectivity and latest dataset snapshots" },
        { name: "Metadata", description: "Ingestion audit runs and available monthly periods" },
        { name: "Statistics", description: "Fast materialized-view analytics & EV shares" },
        { name: "Brands", description: "Canonical brand leaderboards and merged raw variants" },
        { name: "Models", description: "Top normalized vehicle models across fleet and deltas" },
        { name: "Vehicles", description: "Cursor-paginated search on active fleet snapshots" },
        { name: "Deltas", description: "Cursor-paginated search on monthly delta operations" },
        { name: "Webhooks", description: "Admin-protected webhook subscriptions and delivery logs" },
      ],
    },
    transform: jsonSchemaTransform,
  });

  app.get("/openapi.json", { schema: { hide: true } }, async () => {
    return app.swagger();
  });

  await app.register(scalarApiReference, {
    routePrefix: "/docs",
    configuration: {
      url: "/openapi.json",
      title: "SNCA Fleet & Delta Normalizer API",
    },
  });

  await app.register(fastifyStatic, {
    root: fileURLToPath(new URL("../public", import.meta.url)),
    prefix: "/",
    dotfiles: "ignore",
  });

  await app.register(healthRoutes, { pool });
  await app.register(metaRoutes, { pool });
  await app.register(statsRoutes, { pool });
  await app.register(brandsRoutes, { pool });
  await app.register(modelsRoutes, { pool });
  await app.register(vehiclesRoutes, { pool });
  await app.register(webhooksRoutes, {
    pool,
    adminApiKey: options.adminApiKey,
    allowLocalWebhooks: options.allowLocalWebhooks,
    retryDelaysMs: options.webhookRetryDelaysMs,
  });

  if (ownsPool) {
    app.addHook("onClose", async () => {
      await pool.end();
    });
  }

  return app;
}
