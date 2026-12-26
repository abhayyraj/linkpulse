import type { Redis } from "ioredis";
import { ensureRedisConnected } from "./redis.js";

export const POSITIVE_CACHE_TTL_SECONDS = 3600;
export const NEGATIVE_CACHE_TTL_SECONDS = 60;
export const NULL_SENTINEL = "__NULL__";

export interface CachedSlugData {
  id: string;
  slug: string;
  targetUrl: string;
  hasPassword: boolean;
  expiresAt: string | null;
  isActive: boolean;
}

export type SlugCacheLookup =
  | { status: "hit"; value: CachedSlugData }
  | { status: "negative_hit" }
  | { status: "miss" }
  | { status: "bypass" };

export interface SlugCache {
  getSlug(slug: string): Promise<SlugCacheLookup>;
  setSlug(data: CachedSlugData): Promise<void>;
  setNotFound(slug: string): Promise<void>;
  invalidateSlug(slug: string): Promise<void>;
}

export function slugCacheKey(slug: string): string {
  return `link:slug:${slug}`;
}

export function computePositiveTtlSeconds(expiresAtIso: string | null, nowMs = Date.now()): number {
  if (!expiresAtIso) return POSITIVE_CACHE_TTL_SECONDS;
  const expiresMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresMs)) return POSITIVE_CACHE_TTL_SECONDS;
  if (expiresMs <= nowMs) return NEGATIVE_CACHE_TTL_SECONDS;
  const remainingSeconds = Math.ceil((expiresMs - nowMs) / 1000);
  return Math.max(1, Math.min(POSITIVE_CACHE_TTL_SECONDS, remainingSeconds));
}

export function createRedisSlugCache(
  client: Pick<Redis, "get" | "set" | "del" | "status" | "connect">
): SlugCache {
  async function canUseRedis(): Promise<boolean> {
    if (client.status === "ready") return true;
    return ensureRedisConnected(client as Redis);
  }

  return {
    async getSlug(slug) {
      try {
        if (!(await canUseRedis())) {
          return { status: "bypass" };
        }
        const raw = await client.get(slugCacheKey(slug));
        if (raw === null) {
          return { status: "miss" };
        }
        if (raw === NULL_SENTINEL) {
          return { status: "negative_hit" };
        }
        const parsed = JSON.parse(raw) as CachedSlugData;
        if (!parsed || typeof parsed.targetUrl !== "string") {
          return { status: "miss" };
        }
        return { status: "hit", value: parsed };
      } catch {
        return { status: "bypass" };
      }
    },

    async setSlug(data) {
      try {
        if (!(await canUseRedis())) return;
        const ttl = computePositiveTtlSeconds(data.expiresAt);
        await client.set(slugCacheKey(data.slug), JSON.stringify(data), "EX", ttl);
      } catch {
        // Cache write errors must never break redirect responses
      }
    },

    async setNotFound(slug) {
      try {
        if (!(await canUseRedis())) return;
        await client.set(slugCacheKey(slug), NULL_SENTINEL, "EX", NEGATIVE_CACHE_TTL_SECONDS);
      } catch {
        // Fail open on cache error
      }
    },

    async invalidateSlug(slug) {
      try {
        if (!(await canUseRedis())) return;
        await client.del(slugCacheKey(slug));
      } catch {
        // Best-effort invalidation when Redis is unavailable
      }
    },
  };
}

export const noopSlugCache: SlugCache = {
  async getSlug() {
    return { status: "bypass" };
  },
  async setSlug() {},
  async setNotFound() {},
  async invalidateSlug() {},
};
