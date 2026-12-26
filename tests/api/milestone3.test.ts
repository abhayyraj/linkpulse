import crypto from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../apps/api/src/app.js";
import {
  createRedisSlugCache,
  NEGATIVE_CACHE_TTL_SECONDS,
  NULL_SENTINEL,
  POSITIVE_CACHE_TTL_SECONDS,
  slugCacheKey,
} from "../../apps/api/src/lib/cache.js";
import { createRedisSlidingWindowLimiter } from "../../apps/api/src/middleware/rateLimit.js";
import type {
  CreateLinkParams,
  LinkPulseStore,
  PublicLink,
  PublicUser,
  StoredLink,
  StoredUser,
  UpdateLinkParams,
} from "../../apps/api/src/services/store.js";

function createFakeRedis(nowFn: () => number = () => Date.now()) {
  const kv = new Map<string, { value: string; expiresAtMs: number | null; ttlSeconds: number | null }>();
  const zsets = new Map<string, Array<{ score: number; member: string }>>();

  const pruneKv = (key: string) => {
    const entry = kv.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs !== null && nowFn() >= entry.expiresAtMs) {
      kv.delete(key);
      return null;
    }
    return entry;
  };

  return {
    status: "ready" as const,
    kv,
    zsets,
    async connect() {},
    async get(key: string) {
      return pruneKv(key)?.value ?? null;
    },
    async set(key: string, value: string, mode?: string, ttlSeconds?: number) {
      const ex = mode === "EX" && typeof ttlSeconds === "number" ? ttlSeconds : null;
      kv.set(key, {
        value,
        ttlSeconds: ex,
        expiresAtMs: ex !== null ? nowFn() + ex * 1000 : null,
      });
      return "OK";
    },
    async del(...keys: string[]) {
      let deleted = 0;
      for (const k of keys) {
        if (kv.delete(k)) deleted += 1;
        if (zsets.delete(k)) deleted += 1;
      }
      return deleted;
    },
    async eval(
      _script: string,
      _numKeys: number,
      key: string,
      nowStr: string,
      windowStr: string,
      limitStr: string,
      member: string
    ) {
      const now = Number(nowStr);
      const windowMs = Number(windowStr);
      const limit = Number(limitStr);
      const cutoff = now - windowMs;

      const entries = (zsets.get(key) ?? []).filter((e) => e.score > cutoff);
      entries.sort((a, b) => a.score - b.score);

      if (entries.length >= limit) {
        const oldestScore = entries[0]?.score ?? now;
        const retryAfterMs = Math.max(1, oldestScore + windowMs - now);
        zsets.set(key, entries);
        return [0, 0, retryAfterMs];
      }

      entries.push({ score: now, member });
      entries.sort((a, b) => a.score - b.score);
      zsets.set(key, entries);
      return [1, Math.max(0, limit - entries.length), windowMs];
    },
  };
}

function createSpyStore(): LinkPulseStore & { dbSlugLookups: number } {
  const usersById = new Map<string, StoredUser>();
  const usersByEmail = new Map<string, StoredUser>();
  const linksById = new Map<string, StoredLink>();
  const linksBySlug = new Map<string, StoredLink>();

  const toPublicUser = (u: StoredUser): PublicUser => ({
    id: u.id,
    email: u.email,
    name: u.name,
    createdAt: u.createdAt,
  });

  const toPublicLink = (l: StoredLink): PublicLink => ({
    id: l.id,
    slug: l.slug,
    targetUrl: l.targetUrl,
    title: l.title,
    hasPassword: Boolean(l.passwordHash),
    expiresAt: l.expiresAt,
    isActive: l.isActive,
    clickCount: 0,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
  });

  const store: LinkPulseStore & { dbSlugLookups: number } = {
    dbSlugLookups: 0,
    async createUser({ email, passwordHash, name }) {
      const user: StoredUser = {
        id: crypto.randomUUID(),
        email,
        name,
        passwordHash,
        createdAt: new Date(),
      };
      usersById.set(user.id, user);
      usersByEmail.set(email, user);
      return toPublicUser(user);
    },
    async findUserByEmail(email) {
      return usersByEmail.get(email) ?? null;
    },
    async findUserById(id) {
      const u = usersById.get(id);
      return u ? toPublicUser(u) : null;
    },
    async listLinksByUser(userId) {
      return Array.from(linksById.values())
        .filter((l) => l.userId === userId)
        .map(toPublicLink);
    },
    async createLink(input: CreateLinkParams) {
      const now = new Date();
      const row: StoredLink = {
        id: crypto.randomUUID(),
        userId: input.userId,
        slug: input.slug,
        targetUrl: input.targetUrl,
        title: input.title,
        passwordHash: input.passwordHash,
        expiresAt: input.expiresAt,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      linksById.set(row.id, row);
      linksBySlug.set(row.slug, row);
      return toPublicLink(row);
    },
    async findLinkById(id) {
      return linksById.get(id) ?? null;
    },
    async findLinkBySlug(slug) {
      store.dbSlugLookups += 1;
      return linksBySlug.get(slug) ?? null;
    },
    async updateLink(id, patch: UpdateLinkParams) {
      const existing = linksById.get(id);
      if (!existing) return null;
      const updated: StoredLink = { ...existing, ...patch, updatedAt: new Date() };
      linksById.set(id, updated);
      linksBySlug.set(updated.slug, updated);
      return toPublicLink(updated);
    },
    async deleteLink(id) {
      const existing = linksById.get(id);
      if (!existing) return false;
      linksById.delete(id);
      linksBySlug.delete(existing.slug);
      return true;
    },
  };

  return store;
}

describe("Milestone 3: Redis Cache-Aside, Invalidation & Sliding-Window Rate Limiting", () => {
  it("serves MISS -> HIT from Redis cache-aside, negative-caches 404s, and invalidates on write/delete", async () => {
    const store = createSpyStore();
    const fakeRedis = createFakeRedis();
    const cache = createRedisSlugCache(fakeRedis);
    const rateLimiter = createRedisSlidingWindowLimiter(fakeRedis);
    const app = createApp({ store, cache, rateLimiter });

    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "cache@test.dev", password: "Password123!" });
    const token = reg.body.token as string;

    // 1. Negative caching: missing slug hits DB once, caches __NULL__ for 60s, then hits Redis
    const miss404 = await request(app).get("/not-created-yet");
    expect(miss404.status).toBe(404);
    expect(miss404.headers["x-cache"]).toBe("MISS");
    expect(store.dbSlugLookups).toBe(1);
    expect(fakeRedis.kv.get(slugCacheKey("not-created-yet"))?.value).toBe(NULL_SENTINEL);
    expect(fakeRedis.kv.get(slugCacheKey("not-created-yet"))?.ttlSeconds).toBe(
      NEGATIVE_CACHE_TTL_SECONDS
    );

    const hit404 = await request(app).get("/not-created-yet");
    expect(hit404.status).toBe(404);
    expect(hit404.headers["x-cache"]).toBe("HIT");
    expect(store.dbSlugLookups).toBe(1);

    // 2. Creating a link with that same slug invalidates negative cache immediately
    const created = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${token}`)
      .send({ targetUrl: "https://example.com/v1", customSlug: "not-created-yet" });
    expect(created.status).toBe(201);
    expect(fakeRedis.kv.has(slugCacheKey("not-created-yet"))).toBe(false);

    // 3. First redirect -> MISS + populates Redis (3600s TTL); second redirect -> HIT (no DB hit)
    const firstRedirect = await request(app).get("/not-created-yet");
    expect(firstRedirect.status).toBe(302);
    expect(firstRedirect.headers.location).toBe("https://example.com/v1");
    expect(firstRedirect.headers["x-cache"]).toBe("MISS");
    expect(firstRedirect.headers["server-timing"]).toMatch(/^cache;dur=.*, db;dur=/);
    expect(store.dbSlugLookups).toBe(2);
    expect(fakeRedis.kv.get(slugCacheKey("not-created-yet"))?.ttlSeconds).toBe(
      POSITIVE_CACHE_TTL_SECONDS
    );

    const secondRedirect = await request(app).get("/not-created-yet");
    expect(secondRedirect.status).toBe(302);
    expect(secondRedirect.headers.location).toBe("https://example.com/v1");
    expect(secondRedirect.headers["x-cache"]).toBe("HIT");
    expect(secondRedirect.headers["server-timing"]).toMatch(/^cache;dur=/);
    expect(secondRedirect.headers["server-timing"]).not.toContain("db;dur=");
    expect(store.dbSlugLookups).toBe(2);

    // 4. PATCH invalidates Redis immediately so updated URL is served right away
    const linkId = created.body.link.id as string;
    const patched = await request(app)
      .patch(`/api/links/${linkId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ targetUrl: "https://example.com/v2" });
    expect(patched.status).toBe(200);
    expect(fakeRedis.kv.has(slugCacheKey("not-created-yet"))).toBe(false);

    const afterPatch = await request(app).get("/not-created-yet");
    expect(afterPatch.status).toBe(302);
    expect(afterPatch.headers.location).toBe("https://example.com/v2");
    expect(afterPatch.headers["x-cache"]).toBe("MISS");
    expect(store.dbSlugLookups).toBe(3);

    // 5. DELETE invalidates Redis immediately
    const delRes = await request(app)
      .delete(`/api/links/${linkId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(delRes.status).toBe(204);
    expect(fakeRedis.kv.has(slugCacheKey("not-created-yet"))).toBe(false);

    const afterDelete = await request(app).get("/not-created-yet");
    expect(afterDelete.status).toBe(404);
    expect(afterDelete.headers["x-cache"]).toBe("MISS");
  });

  it("enforces sliding-window expiry math without fixed-window boundary bursts", async () => {
    let nowMs = 1_000_000;
    const fakeRedis = createFakeRedis(() => nowMs);
    const limiter = createRedisSlidingWindowLimiter(fakeRedis, () => nowMs);

    // Limit = 3 per 60,000 ms
    expect((await limiter.consume("rl:test", 3, 60_000)).allowed).toBe(true); // t=0s
    nowMs += 10_000;
    expect((await limiter.consume("rl:test", 3, 60_000)).allowed).toBe(true); // t=10s
    nowMs += 40_000;
    const third = await limiter.consume("rl:test", 3, 60_000); // t=50s
    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);

    // t=55s: rejected; oldest timestamp (t=0s) expires at t=60s -> retryAfterSeconds=5
    nowMs += 5_000;
    const blocked = await limiter.consume("rl:test", 3, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(5);
    // Rejected request must NOT pollute ZSET
    expect(fakeRedis.zsets.get("rl:test")?.length).toBe(3);

    // t=61s: t=0s slid out, leaving t=10s and t=50s (2 active) -> 1 more allowed
    nowMs += 6_000;
    const afterSlide = await limiter.consume("rl:test", 3, 60_000);
    expect(afterSlide.allowed).toBe(true);
    expect(afterSlide.remaining).toBe(0);

    // Next at t=61s is blocked until t=10s + 60s = t=70s -> retryAfterSeconds=9
    const blockedAgain = await limiter.consume("rl:test", 3, 60_000);
    expect(blockedAgain.allowed).toBe(false);
    expect(blockedAgain.retryAfterSeconds).toBe(9);
  });

  it("rate-limits POST /api/links (20/min) and POST /:slug/unlock (10/5min) with 429 + Retry-After", async () => {
    const store = createSpyStore();
    const fakeRedis = createFakeRedis();
    const cache = createRedisSlugCache(fakeRedis);
    const rateLimiter = createRedisSlidingWindowLimiter(fakeRedis);
    const app = createApp({ store, cache, rateLimiter });

    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "spammer@test.dev", password: "Password123!" });
    const token = reg.body.token as string;

    // First create a password-gated link (counts as 1/20 on POST /api/links)
    const gated = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${token}`)
      .send({
        targetUrl: "https://secret.example.com",
        customSlug: "vault",
        password: "correct-horse",
      });
    expect(gated.status).toBe(201);
    expect(gated.headers["x-ratelimit-limit"]).toBe("20");
    expect(gated.headers["x-ratelimit-remaining"]).toBe("19");

    // Exhaust remaining 19 link creations
    for (let i = 0; i < 19; i += 1) {
      const res = await request(app)
        .post("/api/links")
        .set("Authorization", `Bearer ${token}`)
        .send({ targetUrl: `https://example.com/${i}` });
      expect(res.status).toBe(201);
    }

    // 21st request must be blocked with 429 + Retry-After
    const throttledCreate = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${token}`)
      .send({ targetUrl: "https://example.com/overflow" });
    expect(throttledCreate.status).toBe(429);
    expect(Number(throttledCreate.headers["retry-after"])).toBeGreaterThan(0);

    // Exhaust 10 unlock attempts on /vault/unlock
    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post("/vault/unlock")
        .send({ password: "wrong" });
      expect(res.status).toBe(401);
    }

    // 11th attempt (even with right password) is blocked with 429
    const throttledUnlock = await request(app)
      .post("/vault/unlock")
      .send({ password: "correct-horse" });
    expect(throttledUnlock.status).toBe(429);
    expect(Number(throttledUnlock.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("fails open cleanly (X-Cache: BYPASS) when Redis is unreachable", async () => {
    const store = createSpyStore();
    const brokenRedis = {
      status: "end" as const,
      async connect() {
        throw new Error("ECONNREFUSED");
      },
      async get() {
        throw new Error("ECONNREFUSED");
      },
      async set() {
        throw new Error("ECONNREFUSED");
      },
      async del() {
        throw new Error("ECONNREFUSED");
      },
      async eval() {
        throw new Error("ECONNREFUSED");
      },
    };

    const app = createApp({
      store,
      cache: createRedisSlugCache(brokenRedis),
      rateLimiter: createRedisSlidingWindowLimiter(brokenRedis),
    });

    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "resilient@test.dev", password: "Password123!" });
    const created = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${reg.body.token}`)
      .send({ targetUrl: "https://example.com/fallback", customSlug: "fallback" });
    expect(created.status).toBe(201);

    const redirect = await request(app).get("/fallback");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe("https://example.com/fallback");
    expect(redirect.headers["x-cache"]).toBe("BYPASS");
  });
});
