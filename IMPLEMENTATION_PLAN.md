# LinkPulse (`linkpulse`) — Link Shortener & Click Analytics Engine

> **Stack:** Next.js (App Router, TypeScript, Tailwind CSS) · Node.js + Express (TypeScript) · PostgreSQL + Drizzle ORM · Redis (`ioredis`) · Docker Compose
>
> **Who this guide is for:** You already know React, TypeScript, Next.js, and client-side UI patterns. This document first walks you through **every backend concept used in this project in the exact order you should learn them**, and then gives you the full architecture, schema, API contract, and step-by-step build plan.

---

## Part 1: Backend Learning Path (Read in This Exact Order)

Each concept below builds directly on the previous one. Don't jump straight to Redis or async queues—read **Steps 1 → 17** in sequence so every design choice in the codebase makes intuitive sense.

### Stage A — How a Backend Server & HTTP Actually Work

1. **HTTP Mechanics, Status Codes & `301` vs `302` Redirects**
   - **What to learn:** Request/response lifecycle, HTTP headers (`Location`, `User-Agent`, `Referer`, `X-Forwarded-For`, `Cache-Control`, `Retry-After`), and status code families (`2xx`, `3xx`, `4xx`, `5xx`).
   - **Why it matters here:**
     - `301 Moved Permanently` tells the browser *"never ask the server for this short link again—cache the destination locally."* That **breaks click analytics** after the first click and makes editing or expiring a short link impossible for returning visitors.
     - `302 Found` (combined with `Cache-Control: no-store` or `private, no-cache, max-age=0`) forces every click to hit your backend first so you can enforce expiration/passwords and record analytics accurately.
   - **Frontend mental-model bridge:** On the frontend you call `fetch()` and read `res.status` and JSON. On the backend you *decide* what status code, headers, and redirect `Location` the browser receives.

2. **Node.js Runtime & Event Loop (Single-Threaded Non-Blocking I/O)**
   - **What to learn:** How Node.js runs JavaScript on one main thread using an Event Loop and libuv async I/O, why `async/await` doesn't block other requests while waiting on PostgreSQL/Redis, and why synchronous CPU-heavy work freezes the server.
   - **Why it matters here:** A redirect server handles many fast concurrent lookups. Understanding non-blocking I/O explains why firing off a click-tracking write asynchronously lets you return the `302` immediately without waiting for PostgreSQL disk writes.
   - **Frontend mental-model bridge:** Same event loop and microtask/macrotask concepts as the browser, except you're orchestrating network sockets, database pools, and timers instead of DOM events.

3. **Express.js Architecture, Routing & Middleware Pipeline**
   - **What to learn:** How Express routes (`app.get`, `app.post`, `express.Router()`), middleware chains `(req, res, next)`, CORS (`cors`), security headers (`helmet`), JSON body parsing (`express.json()`), and centralized error middleware `(err, req, res, next)` work.
   - **Why it matters here:** Every incoming request flows through ordered middleware: *Request ID / Timing → CORS → Rate Limiter → Auth Guard → Validation → Route Handler → Error Handler*.
   - **Frontend mental-model bridge:** Think of middleware like nested React Layouts/Wrappers, except executed per HTTP request before the final route handler sends a response.

4. **Runtime Input Validation & API Contracts (`Zod`)**
   - **What to learn:** Why TypeScript types vanish at runtime, how malicious or malformed payloads bypass frontend form checks (via `curl` or Postman), and how to validate `req.body`, `req.params`, and `req.query` at the API boundary.
   - **Why it matters here:** Prevents **Open Redirect / XSS payloads** (rejecting `javascript:alert(1)` or non-`http(s)` target URLs), enforces valid custom slugs (`^[a-zA-Z0-9_-]{3,32}$`), and verifies `expiresAt` is in the future.
   - **Frontend mental-model bridge:** Same `Zod` schemas you use in React forms, except now acting as the authoritative security gate on the server.

---

### Stage B — Persistence, Data Modeling & Concurrency (`PostgreSQL` + `Drizzle ORM`)

5. **Relational Databases & SQL Fundamentals (`PostgreSQL`)**
   - **What to learn:** Tables, columns, `PRIMARY KEY`, `FOREIGN KEY` (`ON DELETE CASCADE`), `NOT NULL`, `UNIQUE` constraints, and why a database persists safely across server restarts (unlike JS arrays/maps in RAM).
   - **Why it matters here:** `users`, `links`, and `clicks` have strict 1-to-many relationships (`1 user → many links → many clicks`).

6. **Connection Pooling, ORM (`Drizzle ORM`) & Schema Migrations**
   - **What to learn:** Why opening a brand-new TCP + TLS DB connection on every HTTP request destroys latency (and how `pg.Pool` reuses persistent connections), how Drizzle maps TypeScript schema files to type-safe SQL, and why schema changes live in versioned migration files (`drizzle-kit`).
   - **Why it matters here:** You get full compile-time TypeScript safety across DB queries while still seeing and learning the exact SQL (`SELECT`, `INSERT`, `JOIN`, `GROUP BY`) running underneath.

7. **Database Indexes (`B-Tree`, `UNIQUE`, Composite Indexes)**
   - **What to learn:** Full table scan (`Seq Scan`, $O(N)$) vs B-Tree index lookup ($O(\log N)$), write trade-offs (every extra index slightly slows `INSERT`s), and **column order in composite indexes**.
   - **Why it matters here:**
     - `links.slug` needs a `UNIQUE` index so looking up a short code stays fast even at millions of rows.
     - `clicks` needs a composite index on `(link_id, clicked_at)` so analytics queries filtered by link + date range don't scan the entire clicks table.

8. **Short-Code Generation (`Base62` vs `NanoID`) & Race-Condition-Safe Collisions**
   - **What to learn:**
     - **Base62** (`0-9`, `a-z`, `A-Z`): converting numeric IDs into compact strings (e.g., 7 Base62 chars = $62^7 \approx 3.5$ trillion combinations).
     - **NanoID**: cryptographically random URL-safe strings that don't leak link volume (sequential Base62 lets competitors count how many links you have).
     - **Check-Then-Insert Race Condition:** Why doing `SELECT` to check if a slug is free and then `INSERT` can fail when two requests generate the same slug at the same millisecond.
   - **Why it matters here:** Instead of relying only on a pre-check, you rely on PostgreSQL's `UNIQUE` constraint as the single source of truth, catch PostgreSQL error code `23505` (`unique_violation`), and retry generation up to $N$ times (e.g., 3–5 attempts).

---

### Stage C — Auth, Link Protection & Privacy

9. **Password Hashing (`argon2` / `bcrypt`) vs Fast Cryptographic Hashing (`HMAC-SHA256`)**
   - **What to learn:** Why passwords (both user login passwords and link password-gates) require **slow, salted adaptive hashing** (`argon2` or `bcrypt`) to defeat GPU brute-force attacks, whereas **anonymized visitor IPs** use fast keyed hashing (`HMAC-SHA256(secretSalt, ip)`).
   - **Why it matters here:** You never store plaintext passwords or raw user IPs in the `clicks` table, while still being able to count unique visitors per link.

10. **Authentication (`JWT` / HTTP-Only Cookies) & Ownership Authorization (Preventing IDOR)**
    - **What to learn:** Difference between **Authentication** (*"Who are you?"*) and **Authorization** (*"Do you own this link?"*), signing/verifying JWTs (or session cookies), and protecting against **IDOR (Insecure Direct Object Reference)**.
    - **Why it matters here:** Every `PATCH /api/links/:id`, `DELETE /api/links/:id`, and `GET /api/links/:id/analytics` query must filter by **both** `linkId` and `req.user.id`—never trust an ID from the URL alone.

11. **URL Safety, Reserved Slugs & Link Lifecycle (`404` vs `410`)**
    - **What to learn:** Reserved route blocklists (`api`, `auth`, `dashboard`, `health`, `links`) so users can't hijack app routes as custom slugs, `isActive` soft-disable, and returning `410 Gone` (or rendering an expired state) vs `404 Not Found`.

---

### Stage D — Caching & Traffic Protection (`Redis`)

12. **In-Memory Data Stores & Redis Fundamentals**
    - **What to learn:** Why reading from RAM (`~0.2–1 ms`) is 10–50x faster than querying PostgreSQL over disk/network, Redis core data types (`STRING`, `ZSET` sorted sets, `LIST`), and automatic key expiration (`TTL` / `EX`).
    - **Why it matters here:** Redis powers three distinct features in this project: redirect caching, rate limiting, and click buffering.

13. **The Cache-Aside Pattern, Cache Invalidation & Negative Caching**
    - **What to learn:**
      - **Cache-Aside Read Path:** Check Redis (`GET slug:{code}`) → **Cache Hit** returns immediately; **Cache Miss** queries PostgreSQL, stores result in Redis with a TTL (`SET ... EX 3600`), and returns.
      - **Write/Delete Invalidation:** When a user edits a link's destination, sets a password, disables it, or deletes it, you **must delete (`DEL`) or overwrite** the Redis key immediately so stale redirects don't persist.
      - **Negative Caching (Cache Penetration Protection):** Caching non-existent slugs as a short-lived sentinel (`"NOT_FOUND"` for 30–60s) so bots spamming random slugs can't hammer PostgreSQL.
    - **Why it matters here:** This is the exact pattern that drops redirect latency from ~15–40 ms down to single-digit milliseconds.

14. **Rate Limiting Algorithms (`Sliding Window` in Redis)**
    - **What to learn:** Fixed Window vs Token Bucket vs **Sliding Window Log/Counter**, why Fixed Window allows $2\times$ traffic bursts across minute boundaries, and how Redis `ZSET` commands (`ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `EXPIRE`) execute atomically via pipeline/Lua script.
    - **Why it matters here:** Protects `POST /api/links` from link-creation spam and `POST /:slug/unlock` from password brute-forcing, returning `429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers.

---

### Stage E — Decoupled Analytics, SQL Aggregation & Benchmarking

15. **Synchronous vs Asynchronous Processing (Decoupled Click Ingestion)**
    - **What to learn:** Why doing `ua-parser-js` + IP hashing + PostgreSQL `INSERT` synchronously inside `GET /:slug` adds latency and couples redirect uptime to DB write load.
    - **How it works here:**
      1. Redirect handler captures raw metadata (`slug`, `linkId`, `userAgent`, `referer`, `ip`, `timestamp`) and pushes a lightweight JSON payload into Redis (`RPUSH clicks:queue ...`) — or fires an in-process non-blocking buffer — then **immediately sends `302`**.
      2. A background worker loop pops batches (`LPOP` / `LRANGE` + `LTRIM` or Redis Streams / BullMQ), parses `User-Agent`, hashes IP, bulk-inserts rows into PostgreSQL `clicks`, and updates aggregate counts.
      3. Graceful shutdown (`SIGINT` / `SIGTERM`) drains remaining queued events before the process exits.

16. **Time-Series SQL Analytics (`DATE_TRUNC`, `GROUP BY`, UTC Handling)**
    - **What to learn:** Aggregating raw click rows on the database server (`DATE_TRUNC('hour', clicked_at)` and `COUNT(*) GROUP BY ...`) rather than fetching 100,000 rows into Node/React and looping in JavaScript.
    - **Why it matters here:** Powers fast hourly trends, top referrers, and device/browser breakdowns across custom date ranges (`24h`, `7d`, `30d`), always storing `UTC` in PostgreSQL and converting timezones on the frontend.

17. **Load Testing, Tail Latency (`p50`, `p95`, `p99`) & Observability**
    - **What to learn:** Why mean/average latency hides performance spikes, what **p95 / p99 tail latency** reveals, exposing `Server-Timing` / `X-Cache: HIT | MISS` headers, and running `autocannon` or `k6` load tests.
    - **Why it matters here:** Gives you real benchmark numbers (*Postgres-only vs. Redis cache-aside*) that you can cite directly in interviews and your README.

---

## Part 2: System Architecture & Stack

### Architecture Diagram

```mermaid
flowchart LR
    Browser["User / Visitor Browser"]
    Web["Next.js Web App<br/>(Dashboard, Charts, QR, Password Gate)"]
    API["Node.js + Express API<br/>(Zod, Auth, Rate Limiter, Redirector)"]
    Redis["Redis 7<br/>(Slug Cache, Sliding Window ZSET, Click Queue)"]
    Worker["Click Ingestion Worker<br/>(Batch Pop, UA Parse, IP Hash)"]
    PG["PostgreSQL 16<br/>(users, links, clicks + B-Tree Indexes)"]

    Browser -->|"Dashboard / Analytics / Auth"| Web
    Web -->|"REST JSON API"| API
    Browser -->|"GET /:slug (Click Short Link)"| API
    API -->|"1. Check Cache-Aside (GET slug:...)"| Redis
    API -->|"2. On Miss: Lookup Slug"| PG
    API -->|"3. Enqueue Raw Click Event (RPUSH)"| Redis
    API -->|"4. Return HTTP 302 (Single-Digit ms)"| Browser
    Redis -->|"5. Pop Batch Events"| Worker
    Worker -->|"6. Bulk INSERT clicks"| PG
    API -->|"7. Aggregated Analytics Queries"| PG
```

### Tech Stack

| Layer | Choice | Purpose |
| :--- | :--- | :--- |
| **Frontend** | Next.js 16 (App Router), React, TypeScript, Tailwind CSS | Dashboard, optimistic link edits, date-range analytics charts, copy toast, QR generator, password-gate UI |
| **Backend API** | Node.js, Express, TypeScript, Zod | REST endpoints, sliding-window rate limiter, auth middleware, ultra-fast `302` redirect handler |
| **Database** | PostgreSQL 16 + Drizzle ORM (`drizzle-kit`, `pg`) | Relational persistence (`users`, `links`, `clicks`), unique constraints, composite analytics indexes |
| **Cache & Queue** | Redis 7 + `ioredis` | Cache-aside `slug -> link` lookups, sliding-window rate limits (`ZSET`), decoupled click ingestion list/stream |
| **Security & Parsing** | `argon2` (or `bcryptjs`), `jsonwebtoken`, `nanoid`, `ua-parser-js`, `helmet` | Password hashing, JWT auth, collision-safe slug generation, device/browser/OS extraction |
| **Local Infra & Testing** | Docker Compose, Vitest, `supertest`, `autocannon` | Reproducible Postgres + Redis containers, API integration tests, before/after latency benchmarking |

### Planned Folder Structure

```text
linkpulse/
├── docker-compose.yml              # PostgreSQL 16 + Redis 7 for local dev
├── IMPLEMENTATION_PLAN.md          # This guide & implementation roadmap
├── package.json                    # Workspace scripts (dev, test, bench)
├── apps/
│   ├── api/                        # Node.js + Express + TypeScript backend
│   │   ├── package.json
│   │   ├── drizzle.config.ts
│   │   └── src/
│   │       ├── index.ts            # Express entry + graceful shutdown
│   │       ├── env.ts              # Zod-validated server env vars
│   │       ├── db/
│   │       │   ├── index.ts        # pg.Pool + Drizzle instance
│   │       │   ├── schema.ts       # users, links, clicks tables & indexes
│   │       │   └── migrations/     # Generated SQL migrations
│   │       ├── lib/
│   │       │   ├── redis.ts        # ioredis client + cache helpers
│   │       │   ├── slug.ts         # NanoID / Base62 + reserved slug check
│   │       │   ├── crypto.ts       # Password hashing + HMAC IP hashing
│   │       │   └── ua.ts           # User-Agent & referrer normalization
│   │       ├── middleware/
│   │       │   ├── auth.ts         # JWT verification (req.user)
│   │       │   ├── rateLimit.ts    # Redis sliding-window limiter
│   │       │   ├── validate.ts     # Generic Zod request validator
│   │       │   └── error.ts        # Centralized JSON error handler
│   │       ├── routes/
│   │       │   ├── health.ts       # GET /health (Postgres + Redis ping)
│   │       │   ├── auth.ts         # Register, login, logout, me
│   │       │   ├── links.ts        # CRUD + analytics aggregation
│   │       │   └── redirect.ts     # GET /:slug + POST /:slug/unlock
│   │       └── workers/
│   │           └── clickFlusher.ts # Drains Redis click queue -> Postgres
│   └── web/                        # Next.js (App Router, TS, Tailwind)
│       ├── package.json
│       └── src/
│           ├── app/
│           │   ├── page.tsx                # Landing / quick shortener CTA
│           │   ├── login/page.tsx          # Auth page
│           │   ├── dashboard/page.tsx      # Link management + QR + optimistic edits
│           │   ├── dashboard/[id]/page.tsx # Per-link analytics charts & filters
│           │   └── gate/[slug]/page.tsx    # Password-protected link prompt
│           ├── components/                 # Link table, QR modal, charts, toasts
│           └── lib/                        # Typed API client + optimistic helpers
└── tests/
    ├── api/                        # Integration tests (collisions, rate limits, 302)
    └── bench/                      # autocannon script (DB-only vs Redis cache-aside)
```

---

## Part 3: Database Schema & Redis Key Blueprint

### PostgreSQL Tables

| Table | Key Columns & Constraints | Indexes |
| :--- | :--- | :--- |
| `users` | `id` (UUID PK), `email` (TEXT UNIQUE NOT NULL), `name` (TEXT), `password_hash` (TEXT NOT NULL), `created_at` (TIMESTAMPTZ) | `UNIQUE(email)` |
| `links` | `id` (UUID PK), `user_id` (UUID FK → `users.id`), `slug` (VARCHAR(64) UNIQUE NOT NULL), `target_url` (TEXT NOT NULL), `title` (TEXT), `password_hash` (TEXT NULL), `expires_at` (TIMESTAMPTZ NULL), `is_active` (BOOLEAN DEFAULT true), `created_at`, `updated_at` | `UNIQUE(slug)`, `INDEX(user_id, created_at DESC)` |
| `clicks` | `id` (BIGSERIAL PK), `link_id` (UUID FK → `links.id` ON DELETE CASCADE), `clicked_at` (TIMESTAMPTZ NOT NULL), `referrer` (TEXT), `device_type` (TEXT), `browser` (TEXT), `os` (TEXT), `ip_hash` (TEXT) | `INDEX(link_id, clicked_at DESC)` |

### Redis Keys

| Key Pattern | Redis Type | TTL | Purpose |
| :--- | :--- | :--- | :--- |
| `link:slug:{slug}` | `STRING` (JSON or `"__NULL__"`) | `3600s` (or `60s` for negative cache) | Cache-aside payload `{ id, targetUrl, expiresAt, hasPassword, isActive }` |
| `rl:create:{userOrIp}` | `ZSET` (score = timestamp ms) | Window size (e.g., `60s`) | Sliding-window rate limit for `POST /api/links` |
| `rl:unlock:{slug}:{ip}` | `ZSET` (score = timestamp ms) | `300s` | Brute-force protection on password-gated redirects |
| `clicks:queue` | `LIST` | None (drained continuously) | Decoupled raw click queue (`RPUSH` on redirect, popped in batches by worker) |

---

## Part 4: REST API Contract

| Method & Path | Auth | Behavior & Key Status Codes |
| :--- | :--- | :--- |
| `GET /health` | Public | Verifies PostgreSQL `SELECT 1` and Redis `PING` (`200` / `503`). |
| `POST /api/auth/register` | Public | Validates email + password (`Zod`), hashes password (`argon2`), returns `201` + JWT cookie/token. |
| `POST /api/auth/login` | Public | Verifies credentials, issues signed JWT (`200` / `401`). |
| `GET /api/links` | Required | Lists user's links with aggregated total click counts (`200`). |
| `POST /api/links` | Required + Rate Limited | Creates short link (`customSlug` or auto-generated `NanoID` with `23505` collision retry), optional `password` and `expiresAt` (`201`, `409` custom slug taken, `429` rate limited). |
| `PATCH /api/links/:id` | Owner Only | Updates `targetUrl`, `title`, `expiresAt`, `isActive`, or `password`, and **invalidates `link:slug:{slug}` in Redis** (`200`, `403`, `404`). |
| `DELETE /api/links/:id` | Owner Only | Deletes link (cascades clicks) and **deletes `link:slug:{slug}` in Redis** (`204`). |
| `GET /api/links/:id/analytics` | Owner Only | Returns total clicks, unique visitors (`COUNT(DISTINCT ip_hash)`), hourly bucket series (`DATE_TRUNC`), top referrers, and device/browser/OS counts filtered by `?from=&to=` (`200`). |
| `GET /:slug` | Public | Checks Redis cache-aside → validates `isActive` & `expiresAt` (`410` if expired, `404` if missing) → if `hasPassword`, redirects to frontend `/gate/:slug` → otherwise pushes click event to `clicks:queue` and returns **`302 Found`** with `Cache-Control: no-store`. |
| `POST /:slug/unlock` | Public + Rate Limited | Verifies link password (`argon2`), records click event asynchronously, and returns `{ targetUrl }` (`200`, `401`, `429`). |

---

## Part 5: Phased Implementation Plan

### Milestone 1: Local Infrastructure, Express Skeleton & Database Schema
**Goal:** PostgreSQL and Redis running in Docker, Express server starting cleanly, and Drizzle migrations applied.

- [x] **Step 1.1 — Initialize Repo & Docker Compose:**
  - Create `docker-compose.yml` with `postgres:16-alpine` and `redis:7-alpine` (with persistent volumes and healthchecks).
  - Scaffold `apps/api` (`express`, `typescript`, `tsx`, `zod`, `dotenv`, `helmet`, `cors`) and `apps/web` (`create-next-app` with TypeScript + Tailwind CSS).
- [x] **Step 1.2 — Environment Validation & Express Bootstrap:**
  - Create `apps/api/src/env.ts` using Zod so missing `DATABASE_URL`, `REDIS_URL`, or `JWT_SECRET` fail immediately on startup.
  - Build `GET /health` checking both PostgreSQL and Redis connectivity.
- [ ] **Step 1.3 — Drizzle Schema & Initial Migration:**
  - [x] Define `users`, `links`, and `clicks` in `apps/api/src/db/schema.ts` with `UNIQUE(slug)` and composite index `(link_id, clicked_at)`.
  - [x] Run `drizzle-kit generate` (created `apps/api/src/db/migrations/0000_mixed_vulture.sql`).
  - [ ] Run `docker compose up -d` and `npm run db:migrate` once Docker Desktop / Redis is installed locally.

### Milestone 2: Auth, Link CRUD & Collision-Safe Redirects (Without Redis Yet)
**Goal:** Full end-to-end link creation, ownership protection, password gates, expirations, and DB-backed `302` redirects.

- [x] **Step 2.1 — Auth & Ownership Guards:**
  - Implement `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me` with Argon2id (`@node-rs/argon2`) password hashing and HTTP-only JWT cookie + Bearer token middleware `requireAuth`.
- [x] **Step 2.2 — Short-Code Generator & Collision Retry:**
  - Implement `slug.ts` with Base62 `NanoID` (7 chars) + reserved slug blocklist (`api`, `auth`, `dashboard`, `gate`, `health`, `login`, `register`).
  - Wrap link insertion in a collision retry loop catching PostgreSQL error `23505` (and returning `409 Conflict` if a user-requested custom slug is taken).
- [x] **Step 2.3 — Link CRUD & Baseline `GET /:slug` Redirect:**
  - Implement `GET/POST/PATCH/DELETE /api/links` enforcing `user_id = req.user.id` ownership checks (`403` / `404`).
  - Implement `GET /:slug` (plus `POST /:slug/unlock`) querying PostgreSQL directly, validating `isActive` + `expiresAt` (`410`), handling password-gated links, and returning `302` with `Cache-Control: no-store` and `Server-Timing`.
- [ ] **Step 2.4 — Baseline Benchmark (Pre-Redis):**
  - [x] Add `tests/bench/redirect-bench.mjs` (`npm run bench:redirect`) using `autocannon`.
  - [ ] Run `autocannon` against `GET /:slug` (DB-only mode with live Postgres) and save baseline `p50`, `p95`, `p99`, and `req/sec` numbers into `tests/bench/baseline-db.json`.

### Milestone 3: Redis Cache-Aside, Invalidation & Sliding-Window Rate Limiting
**Goal:** Single-digit millisecond cached redirects, consistent cache invalidation, and spam protection.

- [x] **Step 3.1 — Cache-Aside Redirect Layer:**
  - Add `ioredis` client (`apps/api/src/lib/redis.ts`) and `SlugCache` (`apps/api/src/lib/cache.ts`).
  - Update `GET /:slug`: check `GET link:slug:{slug}` first (`X-Cache: HIT`), fall back to PostgreSQL on miss (`X-Cache: MISS`) and populate Redis with TTL (plus 60s negative cache `"__NULL__"` for 404s, failing open with `X-Cache: BYPASS` if Redis is down).
  - Add `Server-Timing` header showing cache/DB lookup duration in ms.
- [x] **Step 3.2 — Cache Invalidation Hooks:**
  - Ensure `POST /api/links` (clears negative cache), `PATCH /api/links/:id`, and `DELETE /api/links/:id` delete `link:slug:{slug}` from Redis immediately.
- [x] **Step 3.3 — Sliding-Window Rate Limiter:**
  - Implement `rateLimit.ts` using an atomic Redis Lua `ZSET` script (`ZREMRANGEBYSCORE` → `ZCARD` → `ZADD` → `PEXPIRE`) so boundary bursts cannot bypass the limit.
  - Attach to `POST /api/links` (20 links/min) and `POST /:slug/unlock` (10 attempts/5 min), returning `429` + `Retry-After` and `X-RateLimit-*` headers.
- [ ] **Step 3.4 — Post-Redis Benchmark:**
  - [x] Upgrade `tests/bench/redirect-bench.mjs` to auto-compare `--label=redis-cache` against `tests/bench/baseline-db.json`.
  - [ ] Re-run `autocannon` on `GET /:slug` against the warm Redis cache with Docker Postgres + Redis running and compare `p50`, `p95`, `p99`, and `req/sec` vs Milestone 2.

### Milestone 4: Decoupled Click Ingestion & SQL Analytics API
**Goal:** Zero-drag click tracking and fast aggregated analytics queries.

- [ ] **Step 4.1 — Async Click Queue Producer (`RPUSH`):**
  - Update `GET /:slug` and `POST /:slug/unlock` to push `{ linkId, clickedAt, userAgent, referer, rawIp }` to Redis `clicks:queue` via non-blocking fire-and-forget (with fallback error logging so a Redis blip never breaks a user's `302` redirect).
- [ ] **Step 4.2 — Background Batch Worker (`clickFlusher.ts`):**
  - Drain up to e.g. 100 events every 2 seconds (or when batch hits threshold): parse `User-Agent` (`ua-parser-js` → `device_type`, `browser`, `os`), normalize referrer domain (`Direct` when empty), compute `HMAC-SHA256` IP hash, and execute one bulk `INSERT INTO clicks (...) VALUES ...`.
  - Wire `SIGINT` / `SIGTERM` handler to flush remaining buffered clicks before exit.
- [ ] **Step 4.3 — Analytics Aggregation Endpoint (`GET /api/links/:id/analytics`):**
  - Support `?from=&to=` date-range filters and run SQL aggregations (`DATE_TRUNC('hour', clicked_at)` or `'day'`, top referrers, device/browser/OS breakdown, total + unique clicks).

### Milestone 5: Next.js Frontend Dashboard & UX Polish
**Goal:** Crisp, responsive frontend matching production link-shortener UX.

- [ ] **Step 5.1 — Dashboard & Link Creation Flow:**
  - Build `/dashboard` with link creation modal/form (target URL, optional custom slug, expiration date picker, optional password gate), instant copy-to-clipboard with toast feedback, and `429` rate-limit UI messaging.
- [ ] **Step 5.2 — Optimistic Edits & Instant QR Code Generation:**
  - Implement optimistic UI updates for toggling active status, editing destination/title, and deleting links (rolling back cleanly on API errors).
  - Add one-click QR code preview & PNG/SVG download (`qrcode`) for every short link.
- [ ] **Step 5.3 — Analytics Dashboard (`/dashboard/[id]`) & Password Gate (`/gate/[slug]`):**
  - Build date-range filter pills (`24h`, `7d`, `30d`, custom), hourly/daily click trend chart, referrer bar list, and device/browser breakdown cards.
  - Build `/gate/[slug]` password unlock screen + clean `404` / `410 Expired` pages.

### Milestone 6: Automated Tests, Benchmarks & Production Deployment
**Goal:** Verifiable quality, repeatable benchmarks, and live deployment.

- [ ] **Step 6.1 — Backend Integration Tests (`Vitest` + `supertest`):**
  - Test `302` redirect + `Cache-Control: no-store`, cache hit vs miss + invalidation on `PATCH`/`DELETE`, `23505` slug collision retry, sliding-window `429`, expired link `410`, and decoupled click flush into PostgreSQL.
- [ ] **Step 6.2 — README & Benchmark Table:**
  - Document architecture, local setup (`docker compose up -d`), and your measured **Before vs. After Redis** latency comparison table (`p50`, `p95`, `p99`, RPS).
- [ ] **Step 6.3 — Production Deploy:**
  - Deploy `apps/web` to **Vercel**, `apps/api` to **Railway / Render**, PostgreSQL to **Neon / Supabase**, and Redis to **Upstash** (or managed Redis).

---

## Part 6: Interview Talking Points You'll Be Ready to Defend

1. **Why `302` instead of `301`?**
   - Browsers aggressively cache `301 Moved Permanently` on disk. If a user clicks your short link twice, the second click bypasses your backend completely—breaking click analytics, expiration enforcement, and destination URL updates. Returning `302 Found` with `Cache-Control: no-store` guarantees every click hits your redirect tier.
2. **Why `UNIQUE` constraint retry instead of `SELECT` before `INSERT`?**
   - Checking `SELECT` first creates a Time-of-Check to Time-of-Use (TOCTOU) race condition under concurrent requests. Letting PostgreSQL enforce uniqueness atomically and retrying on `23505` guarantees zero duplicate-slug bugs without table locks.
3. **Why decouple click tracking from the redirect response?**
   - User-Agent parsing, crypto IP hashing, and relational `INSERT`s shouldn't block the user's navigation. Enqueueing raw click metadata to Redis and flushing batches asynchronously keeps `GET /:slug` latency flat even during traffic spikes.
4. **How did Redis caching affect redirect latency?**
   - Cite your measured Milestone 2 vs. Milestone 3 `autocannon` results (`p50` / `p95` / `p99` ms and throughput `req/sec`), and explain how you prevent stale redirects (`DEL` on `PATCH`/`DELETE`) and cache penetration (short-TTL negative caching).
