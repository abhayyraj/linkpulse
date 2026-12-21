import { customAlphabet } from "nanoid";

// Base62 alphabet avoids '-' / '_' ambiguity in auto-generated slugs
const BASE62_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

const generateBase62Id = customAlphabet(BASE62_ALPHABET, 7);

export const RESERVED_SLUGS = new Set([
  "api",
  "auth",
  "dashboard",
  "gate",
  "health",
  "login",
  "register",
]);

export function generateShortSlug(): string {
  return generateBase62Id();
}

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.trim().toLowerCase());
}

/**
 * Checks whether an error (directly or wrapped inside DrizzleQueryError.cause)
 * corresponds to PostgreSQL unique_violation (SQLSTATE 23505).
 */
export function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const record = err as { code?: unknown; cause?: unknown };
  if (record.code === "23505") return true;
  if (typeof record.cause === "object" && record.cause !== null) {
    return (record.cause as { code?: unknown }).code === "23505";
  }
  return false;
}
