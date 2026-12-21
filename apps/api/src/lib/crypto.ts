import { Algorithm, hash, verify } from "@node-rs/argon2";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../env.js";

export interface AuthTokenPayload {
  sub: string;
  email: string;
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return hash(plainPassword, {
    algorithm: Algorithm.Argon2id,
  });
}

export async function verifyPassword(
  storedHash: string,
  plainPassword: string
): Promise<boolean> {
  try {
    return await verify(storedHash, plainPassword);
  } catch {
    return false;
  }
}

export function signAuthToken(payload: AuthTokenPayload): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"],
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (
      typeof decoded === "object" &&
      decoded !== null &&
      typeof decoded.sub === "string" &&
      typeof (decoded as { email?: unknown }).email === "string"
    ) {
      return {
        sub: decoded.sub,
        email: (decoded as { email: string }).email,
      };
    }
    return null;
  } catch {
    return null;
  }
}
