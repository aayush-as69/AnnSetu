import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

// No silent fallback: a missing DATABASE_URL would otherwise point production at a default local
// database. Tests may use the conventional local test database; `next build` only loads modules.
const TEST_DEFAULT = "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
const isTest = !!process.env.VITEST || process.env.NODE_ENV === "test";
const isBuild = process.env.NEXT_PHASE === "phase-production-build";
const databaseUrl = process.env.DATABASE_URL || (isTest ? TEST_DEFAULT : null);
if (!databaseUrl && !isBuild) {
  throw new Error(
    "DATABASE_URL is not set. Copy .env.example to .env and point DATABASE_URL at your PostgreSQL database.",
  );
}

const globalForDb = globalThis;

export const pool = globalForDb.__annsetuPool ?? new Pool({ connectionString: databaseUrl || undefined, max: 20 });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__annsetuPool = pool;
}

export const db = drizzle(pool, { schema });
export { schema };
