import dotenv from "dotenv";
dotenv.config({ override: false });

import { buildApp } from "./app.js";

async function start(): Promise<void> {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "0.0.0.0";

  const app = await buildApp({ logger: true, trustProxy: true });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    await app.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port, host });
  app.log.info(`Scalar API docs available at http://localhost:${port}/docs`);
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
