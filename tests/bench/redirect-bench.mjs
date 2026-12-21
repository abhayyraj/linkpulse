import fs from "node:fs/promises";
import path from "node:path";
import autocannon from "autocannon";

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

async function main() {
  const url = getArg("url", process.env.BENCH_URL ?? "http://localhost:4000/docs");
  const label = getArg("label", "baseline-db");
  const connections = Number(getArg("connections", process.env.BENCH_CONNECTIONS ?? "50"));
  const duration = Number(getArg("duration", process.env.BENCH_DURATION ?? "10"));
  const outPath = getArg(
    "out",
    path.resolve(process.cwd(), "tests", "bench", `${label}.json`)
  );

  console.log(
    `Running autocannon benchmark (${label}): url=${url}, connections=${connections}, duration=${duration}s`
  );

  const result = await autocannon({
    url,
    connections,
    duration,
    pipelining: 1,
    headers: {
      "cache-control": "no-cache",
    },
  });

  const summary = {
    label,
    url,
    timestamp: new Date().toISOString(),
    connections,
    durationSeconds: duration,
    requestsPerSecAvg: result.requests.average,
    totalRequests: result.requests.total,
    status3xx: result["3xx"] ?? 0,
    non2xx: result.non2xx,
    errors: result.errors,
    timeouts: result.timeouts,
    latencyMs: {
      p50: result.latency.p50,
      p90: result.latency.p90,
      p95: result.latency.p97_5,
      p99: result.latency.p99,
      mean: result.latency.average,
      max: result.latency.max,
    },
  };

  console.log("\nBenchmark Summary:");
  console.table({
    "Req/s (avg)": summary.requestsPerSecAvg,
    "p50 (ms)": summary.latencyMs.p50,
    "p95/97.5 (ms)": summary.latencyMs.p95,
    "p99 (ms)": summary.latencyMs.p99,
    "mean (ms)": summary.latencyMs.mean,
    "3xx redirects": summary.status3xx,
    errors: summary.errors,
  });

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf-8");
  console.log(`Saved benchmark report -> ${outPath}`);
}

main().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
