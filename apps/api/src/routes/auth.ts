import { Router } from "express";
import { z } from "zod";
import { hashPassword, signAuthToken, verifyPassword } from "../lib/crypto.js";
import { isPgUniqueViolation } from "../lib/slug.js";
import { clearAuthCookie, requireAuth, setAuthCookie } from "../middleware/auth.js";
import { HttpError } from "../middleware/error.js";
import { validateBody } from "../middleware/validate.js";
import type { LinkPulseStore } from "../services/store.js";

const RegisterSchema = z.object({
  email: z.string().trim().email("Valid email is required").toLowerCase(),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
  name: z
    .string()
    .trim()
    .min(1, "Name cannot be empty")
    .max(80, "Name must be at most 80 characters")
    .optional(),
});

const LoginSchema = z.object({
  email: z.string().trim().email("Valid email is required").toLowerCase(),
  password: z.string().min(1, "Password is required"),
});

export function createAuthRouter(store: LinkPulseStore): Router {
  const router = Router();

  router.post("/register", validateBody(RegisterSchema), async (req, res) => {
    const { email, password, name } = req.body as z.infer<typeof RegisterSchema>;
    const passwordHash = await hashPassword(password);

    try {
      const user = await store.createUser({
        email,
        passwordHash,
        name: name ?? null,
      });

      const token = signAuthToken({ sub: user.id, email: user.email });
      setAuthCookie(res, token);

      res.status(201).json({ user, token });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new HttpError(409, "An account with this email already exists");
      }
      throw err;
    }
  });

  router.post("/login", validateBody(LoginSchema), async (req, res) => {
    const { email, password } = req.body as z.infer<typeof LoginSchema>;
    const existing = await store.findUserByEmail(email);
    if (!existing) {
      throw new HttpError(401, "Invalid email or password");
    }

    const valid = await verifyPassword(existing.passwordHash, password);
    if (!valid) {
      throw new HttpError(401, "Invalid email or password");
    }

    const token = signAuthToken({ sub: existing.id, email: existing.email });
    setAuthCookie(res, token);

    res.status(200).json({
      user: {
        id: existing.id,
        email: existing.email,
        name: existing.name,
        createdAt: existing.createdAt,
      },
      token,
    });
  });

  router.post("/logout", (_req, res) => {
    clearAuthCookie(res);
    res.status(200).json({ ok: true });
  });

  router.get("/me", requireAuth, async (req, res) => {
    const userId = req.user?.id;
    if (!userId) {
      throw new HttpError(401, "Authentication required");
    }
    const user = await store.findUserById(userId);
    if (!user) {
      throw new HttpError(404, "User account not found");
    }
    res.status(200).json({ user });
  });

  return router;
}
