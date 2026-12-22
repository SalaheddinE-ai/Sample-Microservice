const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const promClient = require('prom-client');
const { version } = require('../package.json');
const log = require('./logger');

const app = express();

// Prometheus client and registry
const register = new promClient.Registry();
promClient.collectDefaultMetrics({ register });

const httpRequests = new promClient.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status'],
  registers: [register],
});

// Latency SLI: share of requests served in <= 300 ms (bucket le="0.3").
const httpDuration = new promClient.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5],
  registers: [register],
});

// Probes, scrapes and dashboard polling are not user traffic: no access log,
// no injected faults and no dashboard counters for them.
const QUIET_PATHS = new Set(['/health', '/metrics', '/dashboard/data']);

// Identity shown on the dashboard. The pod name is the container hostname;
// the namespace (dev, staging, prod) comes from the Downward API.
const instance = {
  version: version || '1.0.0',
  commit: (process.env.GIT_SHA || 'local').slice(0, 7),
  environment: process.env.POD_NAMESPACE || 'local',
  pod: os.hostname(),
  startedAt: new Date().toISOString(),
};

// In-process counters for the dashboard (this pod only; Prometheus has the
// cluster-wide view).
const stats = { requests: 0, errors: 0, totalMs: 0 };
const dashboardHtml = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');

// Fault injection, for the alerting demo only. Enabled with FAULT_INJECTION=true
// (dev overlay); otherwise the /simulate endpoints do not exist.
const faultInjectionEnabled = process.env.FAULT_INJECTION === 'true';
const faults = { errorRate: 0, latencyMs: 0, until: 0 };

function faultsActive() {
  return Date.now() < faults.until;
}

// Request id, metrics and access log
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  const requestId = req.get('x-request-id') || crypto.randomUUID();
  res.set('x-request-id', requestId);

  res.on('finish', () => {
    try {
      // Matched route template only: raw paths would create one series per URL.
      const route = (req.route && req.route.path) || 'unmatched';
      const status = String(res.statusCode);
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;

      httpRequests.labels(req.method, route, status).inc();
      httpDuration.labels(req.method, route, status).observe(seconds);

      if (!QUIET_PATHS.has(req.path)) {
        stats.requests += 1;
        stats.totalMs += seconds * 1000;
        if (res.statusCode >= 500) stats.errors += 1;
        const fields = {
          requestId,
          method: req.method,
          route,
          status: res.statusCode,
          durationMs: Math.round(seconds * 1000),
        };
        if (res.statusCode >= 500) log.error(fields, 'request failed');
        else log.info(fields, 'request completed');
      }
    } catch (e) {
      // Metrics and logs must not break HTTP responses
    }
  });

  next();
});

// Injected faults apply to user traffic only
app.use((req, res, next) => {
  if (!faultsActive() || QUIET_PATHS.has(req.path)
    || req.path.startsWith('/simulate') || req.path.startsWith('/dashboard')) {
    return next();
  }
  const delay = faults.latencyMs;
  const fail = Math.random() < faults.errorRate;
  const respond = () => (fail
    ? res.status(500).json({ error: 'injected failure' })
    : next());
  return delay > 0 ? setTimeout(respond, delay) : respond();
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    application: 'sample-microservice',
    version: version || '1.0.0',
    status: 'running',
  });
});

// Visual dashboard: version, environment, pod, live counters
app.get('/dashboard', (req, res) => {
  res.type('html').send(dashboardHtml);
});

app.get('/dashboard/data', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ...instance,
    uptimeSeconds: Math.round(process.uptime()),
    faultInjection: faultInjectionEnabled,
    faults: faultsActive()
      ? { errorRate: faults.errorRate, latencyMs: faults.latencyMs, until: new Date(faults.until).toISOString() }
      : null,
    stats: {
      requests: stats.requests,
      errors: stats.errors,
      errorRatePercent: stats.requests ? Math.round((stats.errors / stats.requests) * 1000) / 10 : 0,
      avgLatencyMs: stats.requests ? Math.round(stats.totalMs / stats.requests) : 0,
    },
  });
});

// Health endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'healthy' });
});

if (faultInjectionEnabled) {
  const minutesFrom = (q) => Math.min(Math.max(Number(q.minutes) || 10, 1), 60);

  app.get('/simulate/error', (req, res) => {
    faults.errorRate = Math.min(Math.max(Number(req.query.rate) || 0.5, 0), 1);
    faults.until = Date.now() + minutesFrom(req.query) * 60_000;
    log.warn({ errorRate: faults.errorRate, until: new Date(faults.until).toISOString() }, 'fault injection: errors');
    res.json({ errorRate: faults.errorRate, until: new Date(faults.until).toISOString() });
  });

  app.get('/simulate/latency', (req, res) => {
    faults.latencyMs = Math.min(Math.max(Number(req.query.ms) || 500, 0), 5000);
    faults.until = Date.now() + minutesFrom(req.query) * 60_000;
    log.warn({ latencyMs: faults.latencyMs, until: new Date(faults.until).toISOString() }, 'fault injection: latency');
    res.json({ latencyMs: faults.latencyMs, until: new Date(faults.until).toISOString() });
  });

  app.get('/simulate/reset', (req, res) => {
    Object.assign(faults, { errorRate: 0, latencyMs: 0, until: 0 });
    log.warn({}, 'fault injection: reset');
    res.json({ reset: true });
  });
}

// Prometheus metrics endpoint
app.get('/metrics', async (req, res) => {
  try {
    res.set('Content-Type', register.contentType);
    const metrics = await register.metrics();
    res.end(metrics);
  } catch (err) {
    res.status(500).send('Could not collect metrics');
  }
});

// Start server only when executed directly
const port = process.env.PORT || 3000;

if (require.main === module) {
  app.listen(port, '0.0.0.0', () => {
    log.info({ port, faultInjection: faultInjectionEnabled }, 'sample-microservice listening');
  });
}

module.exports = app;
module.exports.faults = faults;
module.exports.stats = stats;
