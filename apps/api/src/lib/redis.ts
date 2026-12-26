import { Redis } from "ioredis";
import { env } from "../env.js";
import type { DependencyCheck } from "../db/index.js";

export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  connectTimeout: 2000,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  retryStrategy: (times) => {
    if (env.NODE_ENV === "test") return null;
    return Math.min(times * 250, 3000);
  },
});

redis.on("error", (err) => {
  if (env.NODE_ENV !== "test") {
    console.warn("[redis] connection warning:", err.message);
  }
});

export async function ensureRedisConnected(client: Redis = redis): Promise<boolean> {
  if (client.status === "ready") return true;
  if (client.status === "connecting" || client.status === "connect") {
    return false;
  }
  try {
    await client.connect();
    return (client.status as string) === "ready";
  } catch {
    return false;
  }
}

export async function checkRedisHealth(): Promise<DependencyCheck> {
  const start = performance.now();
  try {
    if (redis.status === "wait" || redis.status === "end") {
      await redis.connect();
    }
    const pong = await redis.ping();
    return {
      status: pong === "PONG" ? "ok" : "error",
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
    };
  } catch (err) {
    return {
      status: "error",
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      error: err instanceof Error ? err.message : "Redis ping failed",
    };
  }
}
