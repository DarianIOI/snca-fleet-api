import dotenv from "dotenv";
dotenv.config({ override: false });

import pg from "pg";

const { Client, Pool } = pg;

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url || url.trim().length === 0) {
    throw new Error(
      "DATABASE_URL is not set. Create a .env file (see .env.example) or export DATABASE_URL.",
    );
  }
  return url;
}

export function buildPgConfig(connectionString: string = getDatabaseUrl()): pg.ClientConfig {
  let ssl: pg.ClientConfig["ssl"] | undefined;

  try {
    const parsed = new URL(connectionString);
    const sslMode = (
      parsed.searchParams.get("sslmode") ??
      process.env.PGSSLMODE ??
      ""
    ).toLowerCase();
    const isNeonHost = parsed.hostname.toLowerCase().endsWith(".neon.tech");

    if (sslMode === "disable") {
      ssl = false;
    } else if (sslMode === "no-verify") {
      ssl = { rejectUnauthorized: false };
    } else if (
      sslMode === "require" ||
      sslMode === "verify-ca" ||
      sslMode === "verify-full" ||
      sslMode === "prefer" ||
      isNeonHost
    ) {
      ssl = { rejectUnauthorized: true };
    }
  } catch {
    // Non-URL connection strings fall back to pg's default parsing
  }

  return ssl !== undefined ? { connectionString, ssl } : { connectionString };
}

export function createPool(): pg.Pool {
  const pool = new Pool({
    ...buildPgConfig(),
    max: Number(process.env.PG_POOL_MAX) || 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  // Prevent unhandled error crashes when serverless DBs (e.g. Neon) close idle connections
  pool.on("error", (err) => {
    console.error("[pg pool] idle client error:", err.message);
  });

  return pool;
}

export function createClient(): pg.Client {
  return new Client(buildPgConfig());
}
