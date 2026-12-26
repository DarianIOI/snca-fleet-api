import "dotenv/config";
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

export function createPool(): pg.Pool {
  return new Pool({ connectionString: getDatabaseUrl() });
}

export function createClient(): pg.Client {
  return new Client({ connectionString: getDatabaseUrl() });
}
