import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./env.js";
import { pool } from "./db/index.js";
import { redis } from "./lib/redis.js";
import { errorHandler } from "./middleware/error.js";
import { healthRouter } from "./routes/health.js";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((origin) => origin.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: "1mb" }));

  app.use("/health", healthRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Route not found" });
  });

  app.use(errorHandler);
  return app;
}

const app = createApp();
const server = app.listen(env.PORT, () => {
  console.log(`LinkPulse API listening on http://localhost:${env.PORT}`);
});

async function shutdown(signal: string) {
  console.log(`[api] received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await Promise.allSettled([
      pool.end(),
      redis.status === "ready" ? redis.quit() : Promise.resolve(),
    ]);
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
