"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Database, RefreshCw, Server } from "lucide-react";

interface DependencyCheck {
  status: "ok" | "error";
  latencyMs: number;
  error?: string;
}

interface HealthResponse {
  status: "ok" | "degraded";
  service: string;
  timestamp: string;
  uptimeSeconds: number;
  checks: {
    postgres: DependencyCheck;
    redis: DependencyCheck;
  };
}

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export function HealthStatusCard() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const runHealthProbe = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/health`, { cache: "no-store" });
      const data = (await res.json()) as HealthResponse;
      return { health: data, error: null as string | null };
    } catch {
      return {
        health: null as HealthResponse | null,
        error: `Unable to reach API at ${API_URL}/health`,
      };
    }
  }, []);

  const handleRecheck = async () => {
    setLoading(true);
    setFetchError(null);
    const result = await runHealthProbe();
    setHealth(result.health);
    setFetchError(result.error);
    setLoading(false);
  };

  useEffect(() => {
    let active = true;
    void runHealthProbe().then((result) => {
      if (!active) return;
      setHealth(result.health);
      setFetchError(result.error);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [runHealthProbe]);

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-white">Live Infrastructure Probe</h2>
        </div>

        <button
          type="button"
          onClick={() => void handleRecheck()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-200 hover:border-cyan-500/50 hover:text-white disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Re-check
        </button>
      </div>

      {fetchError ? (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
          <p className="font-semibold">{fetchError}</p>
          <p className="mt-1 text-amber-300/80">
            Start the API server with <code className="font-mono">npm run dev:api</code> after
            launching PostgreSQL and Redis.
          </p>
        </div>
      ) : health ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Server className="h-3.5 w-3.5 text-cyan-400" />
                Express API
              </span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                  health.status === "ok"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
              >
                {health.status}
              </span>
            </div>
            <p className="mt-1.5 font-mono text-xs text-slate-300">
              Uptime: {health.uptimeSeconds}s
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5 text-emerald-400" />
                PostgreSQL
              </span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                  health.checks.postgres.status === "ok"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-rose-500/15 text-rose-300"
                }`}
              >
                {health.checks.postgres.status}
              </span>
            </div>
            <p className="mt-1.5 font-mono text-xs text-slate-300">
              {health.checks.postgres.status === "ok"
                ? `${health.checks.postgres.latencyMs} ms`
                : (health.checks.postgres.error ?? "Unavailable")}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5 text-amber-400" />
                Redis
              </span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                  health.checks.redis.status === "ok"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-rose-500/15 text-rose-300"
                }`}
              >
                {health.checks.redis.status}
              </span>
            </div>
            <p className="mt-1.5 font-mono text-xs text-slate-300">
              {health.checks.redis.status === "ok"
                ? `${health.checks.redis.latencyMs} ms`
                : (health.checks.redis.error ?? "Unavailable")}
            </p>
          </div>
        </div>
      ) : (
        <p className="mt-4 font-mono text-xs text-slate-400">Checking {API_URL}/health...</p>
      )}
    </div>
  );
}
