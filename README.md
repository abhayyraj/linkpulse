# LinkPulse

Link Shortener & Click Analytics Engine built with **Next.js (App Router, TypeScript, Tailwind CSS)**, **Node.js + Express**, **PostgreSQL + Drizzle ORM**, and **Redis**.

See [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) for the ordered backend learning roadmap, system architecture, schema blueprint, and milestone plan.

## Local Setup (Milestone 1)

1. Start PostgreSQL 16 and Redis 7:
   ```bash
   docker compose up -d
   ```
2. Copy environment variables:
   ```bash
   cp .env.example apps/api/.env
   cp .env.example apps/web/.env.local
   ```
3. Install dependencies and apply database migrations:
   ```bash
   npm install
   npm run db:migrate
   ```
4. Run the API (`:4000`) and Web app (`:3000`):
   ```bash
   npm run dev:api
   npm run dev:web
   ```
5. Verify API health (`GET http://localhost:4000/health`) returns `200 OK` with PostgreSQL and Redis connected.
6. Run Milestone 2 & 3 API tests and compare before/after Redis redirect benchmarks:
   ```bash
   npm test
   npm run bench:redirect -- --url=http://localhost:4000/your-slug --label=baseline-db
   npm run bench:redirect -- --url=http://localhost:4000/your-slug --label=redis-cache
   ```
