import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "../env.js";
import * as schema from "./schema.js";

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 2500,
});

export const db = drizzle(pool, { schema });

export interface DependencyCheck {
  status: "ok" | "error";
  latencyMs: number;
  error?: string;
}

export async function checkDatabaseHealth(): Promise<DependencyCheck> {
  const start = performance.now();
  try {
    await pool.query("SELECT 1");
    return {
      status: "ok",
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
    };
  } catch (err) {
    return {
      status: "error",
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      error: err instanceof Error ? err.message : "Database ping failed",
    };
  }
}
