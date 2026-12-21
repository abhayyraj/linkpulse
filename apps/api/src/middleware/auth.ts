import type { CookieOptions, Request, RequestHandler, Response } from "express";
import { env } from "../env.js";
import { verifyAuthToken } from "../lib/crypto.js";
import { HttpError } from "./error.js";

export interface AuthenticatedUser {
  id: string;
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function getAuthCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

export function setAuthCookie(res: Response, token: string): void {
  res.cookie(env.AUTH_COOKIE_NAME, token, getAuthCookieOptions());
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(env.AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
  });
}

function extractToken(req: Request): string | null {
  const cookieToken = (req.cookies as Record<string, unknown> | undefined)?.[
    env.AUTH_COOKIE_NAME
  ];
  if (typeof cookieToken === "string" && cookieToken.length > 0) {
    return cookieToken;
  }

  const authHeader = req.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }

  return null;
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  const token = extractToken(req);
  if (!token) {
    return next(new HttpError(401, "Authentication required"));
  }

  const payload = verifyAuthToken(token);
  if (!payload) {
    return next(new HttpError(401, "Invalid or expired authentication token"));
  }

  req.user = {
    id: payload.sub,
    email: payload.email,
  };
  next();
};
