import { Router } from "express";
import { z } from "zod";
import { noopSlugCache, type SlugCache } from "../lib/cache.js";
import { hashPassword } from "../lib/crypto.js";
import {
  generateShortSlug,
  isPgUniqueViolation,
  isReservedSlug,
} from "../lib/slug.js";
import { requireAuth } from "../middleware/auth.js";
import { HttpError } from "../middleware/error.js";
import {
  createRateLimitMiddleware,
  noopSlidingWindowLimiter,
  type SlidingWindowLimiter,
} from "../middleware/rateLimit.js";
import { validateBody, validateParams } from "../middleware/validate.js";
import type { LinkPulseStore, UpdateLinkParams } from "../services/store.js";

const MAX_SLUG_ATTEMPTS = 5;
const CREATE_LINK_LIMIT = 20;
const CREATE_LINK_WINDOW_MS = 60_000;

const SafeHttpUrlSchema = z
  .string()
  .trim()
  .min(1, "targetUrl is required")
  .max(2048, "targetUrl is too long")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "targetUrl must be a valid http:// or https:// URL");

const CustomSlugSchema = z
  .string()
  .trim()
  .regex(
    /^[a-zA-Z0-9_-]{3,32}$/,
    "customSlug must be 3-32 URL-safe characters (letters, numbers, -, _)"
  )
  .refine((value) => !isReservedSlug(value), "customSlug is reserved");

const FutureDateSchema = z
  .string()
  .datetime({ message: "expiresAt must be an ISO-8601 timestamp" })
  .refine(
    (value) => Date.parse(value) > Date.now(),
    "expiresAt must be in the future"
  );

const CreateLinkSchema = z.object({
  targetUrl: SafeHttpUrlSchema,
  customSlug: CustomSlugSchema.optional(),
  title: z.string().trim().min(1).max(140).optional(),
  password: z
    .string()
    .min(4, "Link password must be at least 4 characters")
    .max(128)
    .optional(),
  expiresAt: FutureDateSchema.optional(),
});

const UpdateLinkSchema = z
  .object({
    targetUrl: SafeHttpUrlSchema.optional(),
    title: z.string().trim().min(1).max(140).nullable().optional(),
    password: z
      .string()
      .min(4, "Link password must be at least 4 characters")
      .max(128)
      .nullable()
      .optional(),
    expiresAt: FutureDateSchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided to update",
  });

const LinkIdParamsSchema = z.object({
  id: z.string().uuid("Invalid link id"),
});

export function createLinksRouter(
  store: LinkPulseStore,
  cache: SlugCache = noopSlugCache,
  rateLimiter: SlidingWindowLimiter = noopSlidingWindowLimiter
): Router {
  const router = Router();
  router.use(requireAuth);

  const createRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    limit: CREATE_LINK_LIMIT,
    windowMs: CREATE_LINK_WINDOW_MS,
    keyGenerator: (req) => `rl:create:${req.user?.id ?? req.ip ?? "anon"}`,
  });

  router.get("/", async (req, res) => {
    const userId = req.user!.id;
    const userLinks = await store.listLinksByUser(userId);
    res.status(200).json({ links: userLinks });
  });

  router.post("/", createRateLimit, validateBody(CreateLinkSchema), async (req, res) => {
    const userId = req.user!.id;
    const body = req.body as z.infer<typeof CreateLinkSchema>;

    const passwordHash = body.password ? await hashPassword(body.password) : null;
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    const title = body.title ?? null;

    if (body.customSlug) {
      try {
        const created = await store.createLink({
          userId,
          slug: body.customSlug,
          targetUrl: body.targetUrl,
          title,
          passwordHash,
          expiresAt,
        });
        await cache.invalidateSlug(created.slug);
        res.status(201).json({ link: created });
        return;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new HttpError(409, "Custom slug is already taken");
        }
        throw err;
      }
    }

    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
      const candidateSlug = generateShortSlug();
      if (isReservedSlug(candidateSlug)) continue;

      try {
        const created = await store.createLink({
          userId,
          slug: candidateSlug,
          targetUrl: body.targetUrl,
          title,
          passwordHash,
          expiresAt,
        });
        await cache.invalidateSlug(created.slug);
        res.status(201).json({ link: created });
        return;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          continue;
        }
        throw err;
      }
    }

    throw new HttpError(
      500,
      "Unable to allocate a unique short code after retries"
    );
  });

  router.patch(
    "/:id",
    validateParams(LinkIdParamsSchema),
    validateBody(UpdateLinkSchema),
    async (req, res) => {
      const userId = req.user!.id;
      const { id } = res.locals.validatedParams as z.infer<typeof LinkIdParamsSchema>;
      const body = req.body as z.infer<typeof UpdateLinkSchema>;

      const existing = await store.findLinkById(id);
      if (!existing) {
        throw new HttpError(404, "Link not found");
      }
      if (existing.userId !== userId) {
        throw new HttpError(403, "You do not own this link");
      }

      const patch: UpdateLinkParams = {};
      if (body.targetUrl !== undefined) patch.targetUrl = body.targetUrl;
      if (body.title !== undefined) patch.title = body.title;
      if (body.isActive !== undefined) patch.isActive = body.isActive;
      if (body.expiresAt !== undefined) {
        patch.expiresAt = body.expiresAt === null ? null : new Date(body.expiresAt);
      }
      if (body.password !== undefined) {
        patch.passwordHash =
          body.password === null ? null : await hashPassword(body.password);
      }

      const updated = await store.updateLink(id, patch);
      if (!updated) {
        throw new HttpError(404, "Link not found");
      }

      await cache.invalidateSlug(existing.slug);
      if (updated.slug !== existing.slug) {
        await cache.invalidateSlug(updated.slug);
      }

      res.status(200).json({ link: updated });
    }
  );

  router.delete(
    "/:id",
    validateParams(LinkIdParamsSchema),
    async (req, res) => {
      const userId = req.user!.id;
      const { id } = res.locals.validatedParams as z.infer<typeof LinkIdParamsSchema>;

      const existing = await store.findLinkById(id);
      if (!existing) {
        throw new HttpError(404, "Link not found");
      }
      if (existing.userId !== userId) {
        throw new HttpError(403, "You do not own this link");
      }

      await store.deleteLink(id);
      await cache.invalidateSlug(existing.slug);
      res.status(204).end();
    }
  );

  return router;
}
