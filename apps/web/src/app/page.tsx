import { Link2, ShieldCheck, Zap } from "lucide-react";
import { HealthStatusCard } from "@/components/HealthStatusCard";

export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center gap-8 px-4 py-12 sm:px-6">
      <section className="space-y-4">
        <span className="inline-flex items-center gap-2 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 font-mono text-xs text-cyan-300">
          <Link2 className="h-3.5 w-3.5" />
          LINKPULSE · MILESTONE 1 SCAFFOLD
        </span>
        <h1 className="text-3xl font-bold tracking-tight text-white sm:text-5xl">
          Link Shortener &amp; Click Analytics Engine
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">
          Custom branded short links with Base62/NanoID collision safety, Redis cache-aside{" "}
          <code className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-cyan-300">
            302
          </code>{" "}
          redirects, sliding-window rate limits, and decoupled PostgreSQL analytics.
        </p>
      </section>

      <HealthStatusCard />

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Zap className="h-4 w-4 text-amber-400" />
            Cache-Aside Redirects
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Hot slug lookups served from Redis with immediate invalidation on updates and deletes.
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Zod &amp; Drizzle Schema
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Strict startup env validation and indexed PostgreSQL tables for users, links, and clicks.
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Link2 className="h-4 w-4 text-cyan-400" />
            Next: Milestone 2
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Auth, NanoID collision retries, Link CRUD, and baseline DB-only redirect benchmarks.
          </p>
        </div>
      </section>
    </main>
  );
}
