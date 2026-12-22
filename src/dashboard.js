// Live dashboard data for this pod: request history, per-route stats,
// latency percentiles, SLIs over short windows and process health.
// Prometheus keeps the cluster-wide, long-term view; this is the demo view.
const os = require('node:os');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const HISTORY_MS = 10 * 60_000;
const MAX_ENTRIES = 20_000;
const LATENCY_SLO_MS = 300;
const AVAILABILITY_TARGET = 99.5;
const LATENCY_TARGET = 95;

const instance = {
  version: require('../package.json').version,
  commit: (process.env.GIT_SHA || 'local').slice(0, 7),
  environment: process.env.POD_NAMESPACE || 'local',
  pod: os.hostname(),
  node: process.env.NODE_NAME || null,
  runtime: process.version,
  startedAt: new Date().toISOString(),
};

const totals = { requests: 0, errors: 0, totalMs: 0 };
const routes = new Map();
let history = [];

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
let lastLoop = { meanMs: 0, p99Ms: 0 };
setInterval(() => {
  lastLoop = { meanMs: round(loopDelay.mean / 1e6, 1), p99Ms: round(loopDelay.percentile(99) / 1e6, 1) };
  loopDelay.reset();
}, 10_000).unref();

let lastCpu = { usage: process.cpuUsage(), at: process.hrtime.bigint() };

function round(n, digits = 0) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

function record({ requestId, method, route, status, durationMs }) {
  const now = Date.now();
  const error = status >= 500;
  totals.requests += 1;
  totals.totalMs += durationMs;
  if (error) totals.errors += 1;

  const key = `${method} ${route}`;
  const r = routes.get(key) || { method, route, requests: 0, errors: 0, totalMs: 0, maxMs: 0 };
  r.requests += 1;
  r.totalMs += durationMs;
  r.maxMs = Math.max(r.maxMs, durationMs);
  if (error) r.errors += 1;
  routes.set(key, r);

  history.push({ t: now, requestId, method, route, status, durationMs });
  if (history.length > MAX_ENTRIES || history[0].t < now - HISTORY_MS) {
    history = history.filter((e) => e.t >= now - HISTORY_MS).slice(-MAX_ENTRIES);
  }
}

function windowStats(sinceMs) {
  const from = Date.now() - sinceMs;
  const entries = history.filter((e) => e.t >= from);
  const durations = entries.map((e) => e.durationMs).sort((a, b) => a - b);
  const errors = entries.filter((e) => e.status >= 500).length;
  const fast = entries.filter((e) => e.durationMs <= LATENCY_SLO_MS).length;
  const n = entries.length;
  return {
    requests: n,
    errors,
    rps: round(n / (sinceMs / 1000), 2),
    availability: n ? round(((n - errors) / n) * 100, 2) : 100,
    latencySli: n ? round((fast / n) * 100, 2) : 100,
    p50: round(percentile(durations, 50)),
    p95: round(percentile(durations, 95)),
    p99: round(percentile(durations, 99)),
  };
}

// One point per second over the last two minutes, for the charts.
function timeline(seconds = 120) {
  const end = Math.floor(Date.now() / 1000);
  const buckets = Array.from({ length: seconds }, (_, i) => ({ t: (end - seconds + 1 + i) * 1000, requests: 0, errors: 0, d: [] }));
  const start = buckets[0].t;
  for (const e of history) {
    if (e.t < start) continue;
    const b = buckets[Math.floor((e.t - start) / 1000)];
    if (!b) continue;
    b.requests += 1;
    if (e.status >= 500) b.errors += 1;
    b.d.push(e.durationMs);
  }
  return buckets.map((b) => {
    const sorted = b.d.sort((x, y) => x - y);
    return { t: b.t, requests: b.requests, errors: b.errors, p95: round(percentile(sorted, 95)) };
  });
}

function processStats() {
  const now = process.hrtime.bigint();
  const usage = process.cpuUsage();
  const elapsedUs = Number(now - lastCpu.at) / 1000;
  const cpuUs = (usage.user - lastCpu.usage.user) + (usage.system - lastCpu.usage.system);
  lastCpu = { usage, at: now };
  const mem = process.memoryUsage();
  return {
    uptimeSeconds: Math.round(process.uptime()),
    cpuPercent: elapsedUs > 0 ? round((cpuUs / elapsedUs) * 100, 1) : 0,
    rssMb: round(mem.rss / 1048576, 1),
    heapUsedMb: round(mem.heapUsed / 1048576, 1),
    heapTotalMb: round(mem.heapTotal / 1048576, 1),
    eventLoopLagMs: lastLoop,
  };
}

function snapshot({ faultInjection, faults }) {
  const w5 = windowStats(5 * 60_000);
  const w1 = windowStats(60_000);
  let health = 'healthy';
  if (w1.requests >= 10 && (w1.availability < AVAILABILITY_TARGET || w1.latencySli < LATENCY_TARGET)) health = 'degraded';
  if (w1.requests >= 10 && w1.availability < 90) health = 'critical';
  return {
    ...instance,
    health,
    slo: { availabilityTarget: AVAILABILITY_TARGET, latencyTarget: LATENCY_TARGET, latencyThresholdMs: LATENCY_SLO_MS },
    faultInjection,
    faults,
    totals: {
      requests: totals.requests,
      errors: totals.errors,
      avgLatencyMs: totals.requests ? round(totals.totalMs / totals.requests) : 0,
    },
    window1m: w1,
    window5m: w5,
    timeline: timeline(),
    routes: [...routes.values()]
      .map((r) => ({
        method: r.method,
        route: r.route,
        requests: r.requests,
        errorRate: round((r.errors / r.requests) * 100, 1),
        avgMs: round(r.totalMs / r.requests),
        maxMs: round(r.maxMs),
      }))
      .sort((a, b) => b.requests - a.requests)
      .slice(0, 12),
    recent: history.slice(-30).reverse().map((e) => ({ ...e, durationMs: round(e.durationMs, 1) })),
    process: processStats(),
  };
}

module.exports = { record, snapshot, instance, totals };
