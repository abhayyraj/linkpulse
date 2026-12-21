import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://linkpulse:linkpulse@localhost:5432/linkpulse",
      REDIS_URL: "redis://localhost:6379",
      JWT_SECRET: "vitest-super-secret-key-at-least-32-chars",
      WEB_BASE_URL: "http://localhost:3000",
      CORS_ORIGIN: "http://localhost:3000",
    },
  },
});
