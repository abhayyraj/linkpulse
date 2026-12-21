import type { RequestHandler } from "express";
import type { ZodTypeAny } from "zod";
import { HttpError } from "./error.js";

function formatZodIssues(issues: Array<{ path: (string | number)[]; message: string }>) {
  return issues.map((issue) => ({
    field: issue.path.join(".") || "body",
    message: issue.message,
  }));
}

export function validateBody<TSchema extends ZodTypeAny>(
  schema: TSchema
): RequestHandler {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return next(
        new HttpError(400, "Validation failed", formatZodIssues(parsed.error.issues))
      );
    }
    req.body = parsed.data;
    next();
  };
}

export function validateParams<TSchema extends ZodTypeAny>(
  schema: TSchema
): RequestHandler {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      return next(
        new HttpError(
          400,
          "Invalid route parameters",
          formatZodIssues(parsed.error.issues)
        )
      );
    }
    res.locals.validatedParams = parsed.data;
    next();
  };
}
