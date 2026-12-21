import { Router } from "express";
import { z } from "zod";
import { env } from "../env.js";
import { verifyPassword } from "../lib/crypto.js";
import { isReservedSlug } from "../lib/slug.js";
import { HttpError } from "../middleware/error.js";
import { validateBody } from "../middleware/validate.js";
import type { LinkPulseStore } from "../services/store.js";

const UnlockSchema = z.object({
  password: z.string().min(1, "Password is required"),
});

function normalizeSlugParam(param: string | string[] | undefined): string {
  if (typeof param === "string") return param;
  if (Array.isArray(param)) return param[0] ?? "";
  return "";
}

export function createRedirectRouter(store: LinkPulseStore): Router {
  const router = Router();

  router.get("/:slug", async (req, res) => {
    const slug = normalizeSlugParam(req.params.slug);
    if (!slug || isReservedSlug(slug)) {
      res.status(404).json({ error: "Route not found" });
      return;
    }

    const start = performance.now();
    const link = await store.findLinkBySlug(slug);
    const dbMs = Math.max(0.1, Number((performance.now() - start).toFixed(2)));

    res.setHeader("Server-Timing", `db;dur=${dbMs}`);
    res.setHeader("X-Cache", "BYPASS");
    res.setHeader("Cache-Control", "no-store");

    if (!link || !link.isActive) {
      res.status(404).json({ error: "Link not found" });
      return;
    }

    if (link.expiresAt !== null && link.expiresAt.getTime() <= Date.now()) {
      res.status(410).json({ error: "Link expired" });
      return;
    }

    if (link.passwordHash) {
      const gateUrl = `${env.WEB_BASE_URL.replace(/\/$/, "")}/gate/${encodeURIComponent(link.slug)}`;
      res.redirect(302, gateUrl);
      return;
    }

    res.redirect(302, link.targetUrl);
  });

  router.post("/:slug/unlock", validateBody(UnlockSchema), async (req, res) => {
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
  });

  return router;
}
