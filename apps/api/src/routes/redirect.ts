import { Router } from "express";
import { z } from "zod";
import { env } from "../env.js";
import { noopSlugCache, type SlugCache } from "../lib/cache.js";
import { verifyPassword } from "../lib/crypto.js";
import { isReservedSlug } from "../lib/slug.js";
import { HttpError } from "../middleware/error.js";
import {
  createRateLimitMiddleware,
  noopSlidingWindowLimiter,
  type SlidingWindowLimiter,
} from "../middleware/rateLimit.js";
import { validateBody } from "../middleware/validate.js";
import type { LinkPulseStore } from "../services/store.js";

const UNLOCK_LIMIT = 10;
const UNLOCK_WINDOW_MS = 300_000;

const UnlockSchema = z.object({
  password: z.string().min(1, "Password is required"),
});

function normalizeSlugParam(param: string | string[] | undefined): string {
  if (typeof param === "string") return param;
  if (Array.isArray(param)) return param[0] ?? "";
  return "";
}

function formatMs(start: number): number {
  return Math.max(0.1, Number((performance.now() - start).toFixed(2)));
}

interface RedirectTarget {
  slug: string;
  targetUrl: string;
  hasPassword: boolean;
  expiresAtMs: number | null;
  isActive: boolean;
}

function sendResolvedRedirect(
  res: import("express").Response,
  entry: RedirectTarget
): void {
  if (!entry.isActive) {
    res.status(404).json({ error: "Link not found" });
    return;
  }
  if (entry.expiresAtMs !== null && entry.expiresAtMs <= Date.now()) {
    res.status(410).json({ error: "Link expired" });
    return;
  }
  if (entry.hasPassword) {
    const gateUrl = `${env.WEB_BASE_URL.replace(/\/$/, "")}/gate/${encodeURIComponent(entry.slug)}`;
    res.redirect(302, gateUrl);
    return;
  }
  res.redirect(302, entry.targetUrl);
}

export function createRedirectRouter(
  store: LinkPulseStore,
  cache: SlugCache = noopSlugCache,
  rateLimiter: SlidingWindowLimiter = noopSlidingWindowLimiter
): Router {
  const router = Router();

  const unlockRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    limit: UNLOCK_LIMIT,
    windowMs: UNLOCK_WINDOW_MS,
    keyGenerator: (req) => {
      const slug = normalizeSlugParam(req.params.slug);
      return `rl:unlock:${slug}:${req.ip ?? "anon"}`;
    },
  });

  router.get("/:slug", async (req, res) => {
    const slug = normalizeSlugParam(req.params.slug);
    if (!slug || isReservedSlug(slug)) {
      res.status(404).json({ error: "Route not found" });
      return;
    }

    res.setHeader("Cache-Control", "no-store");

    const cacheStart = performance.now();
    const cached = await cache.getSlug(slug);
    const cacheMs = formatMs(cacheStart);

    if (cached.status === "negative_hit") {
      res.setHeader("X-Cache", "HIT");
      res.setHeader("Server-Timing", `cache;dur=${cacheMs}`);
      res.status(404).json({ error: "Link not found" });
      return;
    }

    if (cached.status === "hit") {
      const entry = cached.value;
      res.setHeader("X-Cache", "HIT");
      res.setHeader("Server-Timing", `cache;dur=${cacheMs}`);
      sendResolvedRedirect(res, {
        slug: entry.slug,
        targetUrl: entry.targetUrl,
        hasPassword: entry.hasPassword,
        expiresAtMs: entry.expiresAt ? Date.parse(entry.expiresAt) : null,
        isActive: entry.isActive,
      });
      return;
    }

    const dbStart = performance.now();
    const link = await store.findLinkBySlug(slug);
    const dbMs = formatMs(dbStart);

    const isMiss = cached.status === "miss";
    res.setHeader("X-Cache", isMiss ? "MISS" : "BYPASS");
    res.setHeader(
      "Server-Timing",
      isMiss ? `cache;dur=${cacheMs}, db;dur=${dbMs}` : `db;dur=${dbMs}`
    );

    if (!link) {
      if (isMiss) {
        await cache.setNotFound(slug);
      }
      res.status(404).json({ error: "Link not found" });
      return;
    }

    if (isMiss) {
      await cache.setSlug({
        id: link.id,
        slug: link.slug,
        targetUrl: link.targetUrl,
        hasPassword: Boolean(link.passwordHash),
        expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
        isActive: link.isActive,
      });
    }

    sendResolvedRedirect(res, {
      slug: link.slug,
      targetUrl: link.targetUrl,
      hasPassword: Boolean(link.passwordHash),
      expiresAtMs: link.expiresAt ? link.expiresAt.getTime() : null,
      isActive: link.isActive,
    });
  });

  router.post(
    "/:slug/unlock",
    unlockRateLimit,
    validateBody(UnlockSchema),
    async (req, res) => {
      const slug = normalizeSlugParam(req.params.slug);
      if (!slug || isReservedSlug(slug)) {
        throw new HttpError(404, "Link not found");
      }

      const { password } = req.body as z.infer<typeof UnlockSchema>;
      const link = await store.findLinkBySlug(slug);

      if (!link || !link.isActive) {
        throw new HttpError(404, "Link not found");
      }

      if (link.expiresAt !== null && link.expiresAt.getTime() <= Date.now()) {
        throw new HttpError(410, "Link expired");
      }

      if (!link.passwordHash) {
        res.setHeader("Cache-Control", "no-store");
        res.status(200).json({ targetUrl: link.targetUrl });
        return;
      }

      const ok = await verifyPassword(link.passwordHash, password);
      if (!ok) {
        throw new HttpError(401, "Invalid link password");
      }

      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({ targetUrl: link.targetUrl });
    }
  );

  return router;
}
