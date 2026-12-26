import crypto from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../apps/api/src/app.js";
import { noopSlugCache } from "../../apps/api/src/lib/cache.js";
import { noopSlidingWindowLimiter } from "../../apps/api/src/middleware/rateLimit.js";
import type {
  CreateLinkParams,
  LinkPulseStore,
  PublicLink,
  PublicUser,
  StoredLink,
  StoredUser,
  UpdateLinkParams,
} from "../../apps/api/src/services/store.js";

function makePgUniqueError(message = "duplicate key value violates unique constraint") {
  return {
    message: "Failed query",
    cause: {
      code: "23505",
      message,
    },
  };
}

function createMemoryStore(options: { failFirstLinkInserts?: number } = {}): LinkPulseStore {
  const usersById = new Map<string, StoredUser>();
  const usersByEmail = new Map<string, StoredUser>();
  const linksById = new Map<string, StoredLink>();
  const linksBySlug = new Map<string, StoredLink>();
  let remainingCollisions = options.failFirstLinkInserts ?? 0;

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

  return {
    async createUser({ email, passwordHash, name }) {
      if (usersByEmail.has(email)) {
        throw makePgUniqueError("users_email_unique");
      }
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
      const found = usersById.get(id);
      return found ? toPublicUser(found) : null;
    },

    async listLinksByUser(userId) {
      return Array.from(linksById.values())
        .filter((l) => l.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map(toPublicLink);
    },

    async createLink(input: CreateLinkParams) {
      if (remainingCollisions > 0) {
        remainingCollisions -= 1;
        throw makePgUniqueError("links_slug_unique");
      }
      if (linksBySlug.has(input.slug)) {
        throw makePgUniqueError("links_slug_unique");
      }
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
      return linksBySlug.get(slug) ?? null;
    },

    async updateLink(id, patch: UpdateLinkParams) {
      const existing = linksById.get(id);
      if (!existing) return null;
      const updated: StoredLink = {
        ...existing,
        ...patch,
        updatedAt: new Date(),
      };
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
}

describe("Milestone 2 API: Auth, Link CRUD, Collisions & 302 Redirects", () => {
  it("registers, logs in, reads /api/auth/me with cookie or bearer, and handles duplicates", async () => {
    const app = createApp({
      store: createMemoryStore(),
      cache: noopSlugCache,
      rateLimiter: noopSlidingWindowLimiter,
    });

    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "Abhay@Example.com", password: "Password123!", name: "Abhay" });

    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe("abhay@example.com");
    expect(typeof reg.body.token).toBe("string");
    expect(reg.headers["set-cookie"]?.[0]).toContain("linkpulse_token=");
    expect(reg.headers["set-cookie"]?.[0]).toContain("HttpOnly");

    const dup = await request(app)
      .post("/api/auth/register")
      .send({ email: "abhay@example.com", password: "Password123!" });
    expect(dup.status).toBe(409);

    const badLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "abhay@example.com", password: "WrongPassword" });
    expect(badLogin.status).toBe(401);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: "abhay@example.com", password: "Password123!" });
    expect(login.status).toBe(200);

    const meBearer = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(meBearer.status).toBe(200);
    expect(meBearer.body.user.email).toBe("abhay@example.com");

    const unauth = await request(app).get("/api/auth/me");
    expect(unauth.status).toBe(401);
  });

  it("validates URLs & reserved slugs, retries 23505 slug collisions, and enforces ownership", async () => {
    const store = createMemoryStore({ failFirstLinkInserts: 2 });
    const app = createApp({
      store,
      cache: noopSlugCache,
      rateLimiter: noopSlidingWindowLimiter,
    });

    const userA = await request(app)
      .post("/api/auth/register")
      .send({ email: "a@test.dev", password: "Password123!" });
    const userB = await request(app)
      .post("/api/auth/register")
      .send({ email: "b@test.dev", password: "Password123!" });

    // Reject javascript: XSS payload and reserved slug
    const badUrl = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${userA.body.token}`)
      .send({ targetUrl: "javascript:alert(1)" });
    expect(badUrl.status).toBe(400);

    const reserved = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${userA.body.token}`)
      .send({ targetUrl: "https://example.com", customSlug: "API" });
    expect(reserved.status).toBe(400);

    // Auto-generated slug survives 2 simulated 23505 collisions and succeeds on 3rd attempt
    const createdAuto = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${userA.body.token}`)
      .send({ targetUrl: "https://example.com/docs", title: "Docs" });
    expect(createdAuto.status).toBe(201);
    expect(createdAuto.body.link.slug).toMatch(/^[0-9A-Za-z]{7}$/);

    // Custom slug + 409 conflict on duplicate
    const custom = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${userA.body.token}`)
      .send({ targetUrl: "https://example.com/launch", customSlug: "launch-26" });
    expect(custom.status).toBe(201);

    const dupCustom = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${userB.body.token}`)
      .send({ targetUrl: "https://evil.com", customSlug: "launch-26" });
    expect(dupCustom.status).toBe(409);

    // User B cannot update or delete User A's link (IDOR protection)
    const linkId = custom.body.link.id as string;
    const forbiddenPatch = await request(app)
      .patch(`/api/links/${linkId}`)
      .set("Authorization", `Bearer ${userB.body.token}`)
      .send({ targetUrl: "https://hijacked.example.com" });
    expect(forbiddenPatch.status).toBe(403);

    const forbiddenDelete = await request(app)
      .delete(`/api/links/${linkId}`)
      .set("Authorization", `Bearer ${userB.body.token}`);
    expect(forbiddenDelete.status).toBe(403);

    const okList = await request(app)
      .get("/api/links")
      .set("Authorization", `Bearer ${userA.body.token}`);
    expect(okList.status).toBe(200);
    expect(okList.body.links).toHaveLength(2);
  });

  it("serves 302 redirects with Cache-Control: no-store, 404/410 states, and password gates", async () => {
    const store = createMemoryStore();
    const app = createApp({
      store,
      cache: noopSlugCache,
      rateLimiter: noopSlidingWindowLimiter,
    });

    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "owner@test.dev", password: "Password123!" });
    const token = reg.body.token as string;

    // 1. Standard active link
    const standard = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${token}`)
      .send({ targetUrl: "https://nextjs.org/docs", customSlug: "next-docs" });
    expect(standard.status).toBe(201);

    const redirectRes = await request(app).get("/next-docs");
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.location).toBe("https://nextjs.org/docs");
    expect(redirectRes.headers["cache-control"]).toBe("no-store");
    expect(redirectRes.headers["server-timing"]).toMatch(/^db;dur=/);

    // 2. Missing and disabled link -> 404
    const missing = await request(app).get("/does-not-exist");
    expect(missing.status).toBe(404);

    await request(app)
      .patch(`/api/links/${standard.body.link.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ isActive: false });
    const paused = await request(app).get("/next-docs");
    expect(paused.status).toBe(404);

    // 3. Expired link -> 410 Gone
    const expFuture = new Date(Date.now() + 60_000).toISOString();
    const expLink = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${token}`)
      .send({
        targetUrl: "https://example.com/promo",
        customSlug: "promo-old",
        expiresAt: expFuture,
      });
    expect(expLink.status).toBe(201);
    // Simulate expiration directly in stored record
    const storedExp = await store.findLinkBySlug("promo-old");
    if (storedExp) storedExp.expiresAt = new Date(Date.now() - 5_000);

    const expiredRes = await request(app).get("/promo-old");
    expect(expiredRes.status).toBe(410);

    // 4. Password-gated link -> 302 to /gate/:slug, unlock via POST /:slug/unlock
    const gated = await request(app)
      .post("/api/links")
      .set("Authorization", `Bearer ${token}`)
      .send({
        targetUrl: "https://secret.example.com/deck",
        customSlug: "pitch-deck",
        password: "secret-pass",
      });
    expect(gated.status).toBe(201);
    expect(gated.body.link.hasPassword).toBe(true);

    const gateRedirect = await request(app).get("/pitch-deck");
    expect(gateRedirect.status).toBe(302);
    expect(gateRedirect.headers.location).toBe("http://localhost:3000/gate/pitch-deck");
    expect(gateRedirect.headers["cache-control"]).toBe("no-store");

    const badUnlock = await request(app)
      .post("/pitch-deck/unlock")
      .send({ password: "wrong" });
    expect(badUnlock.status).toBe(401);

    const okUnlock = await request(app)
      .post("/pitch-deck/unlock")
      .send({ password: "secret-pass" });
    expect(okUnlock.status).toBe(200);
    expect(okUnlock.body.targetUrl).toBe("https://secret.example.com/deck");
  });
});
