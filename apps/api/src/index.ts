import { createApp } from "./app.js";
import { pool } from "./db/index.js";
import { env } from "./env.js";
import { redis } from "./lib/redis.js";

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
