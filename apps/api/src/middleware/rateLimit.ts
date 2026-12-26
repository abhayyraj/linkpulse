import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";
import type { Redis } from "ioredis";
import { ensureRedisConnected } from "../lib/redis.js";

export interface SlidingWindowResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetEpochSeconds: number;
  retryAfterSeconds: number;
}

export interface SlidingWindowLimiter {
  consume(key: string, limit: number, windowMs: number): Promise<SlidingWindowResult>;
}

/**
 * Atomic Redis Lua sliding-window log:
 * 1. Prune entries older than (nowMs - windowMs)
 * 2. Count active entries in the current window
 * 3. If under limit, ZADD unique member at score=nowMs and refresh PEXPIRE
 * 4. If at/over limit, compute exact retryAfterMs from the oldest entry without polluting ZSET
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

local cutoff = now - window
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local current = redis.call('ZCARD', key)

if current >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = now
  if oldest[2] then
    oldestScore = tonumber(oldest[2])
  end
  local retryAfterMs = math.max(1, (oldestScore + window) - now)
  return {0, 0, retryAfterMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
local remaining = math.max(0, limit - (current + 1))
return {1, remaining, window}
`;

export function createRedisSlidingWindowLimiter(
  client: Pick<Redis, "eval" | "status" | "connect">,
  nowFn: () => number = () => Date.now()
): SlidingWindowLimiter {
  return {
    async consume(key, limit, windowMs) {
      const nowMs = nowFn();
      const ready = client.status === "ready" || (await ensureRedisConnected(client as Redis));
      if (!ready) {
        return {
          allowed: true,
          limit,
          remaining: limit,
          resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
          retryAfterSeconds: 0,
        };
      }

      try {
        const member = `${nowMs}:${crypto.randomUUID()}`;
        const raw = (await client.eval(
          SLIDING_WINDOW_LUA,
          1,
          key,
          String(nowMs),
          String(windowMs),
          String(limit),
          member
        )) as [number, number, number];

        const allowed = Number(raw[0]) === 1;
        const remaining = Number(raw[1] ?? 0);
        const msUntilReset = Math.max(1, Number(raw[2] ?? windowMs));

        return {
          allowed,
          limit,
          remaining,
          resetEpochSeconds: Math.ceil((nowMs + msUntilReset) / 1000),
          retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(msUntilReset / 1000)),
        };
      } catch {
        // Fail open if Redis errors during rate limit evaluation
        return {
          allowed: true,
          limit,
          remaining: limit,
          resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
          retryAfterSeconds: 0,
        };
      }
    },
  };
}

export const noopSlidingWindowLimiter: SlidingWindowLimiter = {
  async consume(_key, limit, windowMs) {
    return {
      allowed: true,
      limit,
      remaining: limit,
      resetEpochSeconds: Math.ceil((Date.now() + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  },
};

export interface RateLimitMiddlewareOptions {
  limiter: SlidingWindowLimiter;
  limit: number;
  windowMs: number;
  keyGenerator: (req: Request) => string;
}

export function createRateLimitMiddleware({
  limiter,
  limit,
  windowMs,
  keyGenerator,
}: RateLimitMiddlewareOptions): RequestHandler {
  return async (req, res, next) => {
    const key = keyGenerator(req);
    const result = await limiter.consume(key, limit, windowMs);

    res.setHeader("X-RateLimit-Limit", String(result.limit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    res.setHeader("X-RateLimit-Reset", String(result.resetEpochSeconds));

    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      res.status(429).json({
        error: "Too many requests",
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }

    next();
  };
}
