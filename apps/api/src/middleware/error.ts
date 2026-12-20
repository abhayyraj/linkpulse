import type { ErrorRequestHandler } from "express";
import { env } from "../env.js";

export class HttpError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = err instanceof HttpError ? err.status : 500;
  const message =
    err instanceof HttpError
      ? err.message
      : env.NODE_ENV === "production"
        ? "Internal server error"
        : err instanceof Error
          ? err.message
          : "Internal server error";

  if (status >= 500) {
    console.error("[api] unhandled error:", err);
  }

  res.status(status).json({
    error: message,
    ...(err instanceof HttpError && err.details !== undefined
      ? { details: err.details }
      : {}),
  });
};
