import { Router } from "express";
import { checkDatabaseHealth } from "../db/index.js";
import { checkRedisHealth } from "../lib/redis.js";

export const healthRouter = Router();

healthRouter.get("/", async (_req, res) => {
  const [postgres, redis] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
  ]);

  const healthy = postgres.status === "ok" && redis.status === "ok";

  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    service: "linkpulse-api",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    checks: {
      postgres,
      redis,
    },
  });
});
