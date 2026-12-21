import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./env.js";
import { errorHandler } from "./middleware/error.js";
import { createAuthRouter } from "./routes/auth.js";
import { healthRouter } from "./routes/health.js";
import { createLinksRouter } from "./routes/links.js";
import { createRedirectRouter } from "./routes/redirect.js";
import { pgStore, type LinkPulseStore } from "./services/store.js";

export interface AppDependencies {
  store?: LinkPulseStore;
}

export function createApp(deps: AppDependencies = {}) {
  const store = deps.store ?? pgStore;
  const app = express();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((origin) => origin.trim()),
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: "1mb" }));

  app.get("/", (_req, res) => {
    res.status(200).json({
      service: "linkpulse-api",
      status: "ok",
      health: "/health",
    });
  });

  app.use("/health", healthRouter);
  app.use("/api/auth", createAuthRouter(store));
  app.use("/api/links", createLinksRouter(store));
  app.use("/", createRedirectRouter(store));

  app.use((_req, res) => {
    res.status(404).json({ error: "Route not found" });
  });

  app.use(errorHandler);
  return app;
}
