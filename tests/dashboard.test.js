const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
process.env.LOG_LEVEL = 'silent';

const app = require('../src/index');

function get(server, path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    http.get({ port, path }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function withServer(fn) {
  return async () => {
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    try { await fn(server); } finally { server.close(); }
  };
}

test('GET /dashboard serves the HTML page', withServer(async (server) => {
  const res = await get(server, '/dashboard');
  assert.strictEqual(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.match(res.body, /sample-microservice/);
}));

test('GET /dashboard/data returns identity and counters', withServer(async (server) => {
  const res = await get(server, '/dashboard/data');
  assert.strictEqual(res.status, 200);
  const d = JSON.parse(res.body);
  for (const key of ['version', 'commit', 'environment', 'pod', 'health', 'slo', 'totals', 'window1m', 'window5m', 'timeline', 'routes', 'recent', 'process', 'faultInjection']) {
    assert.ok(key in d, `missing ${key}`);
  }
  assert.strictEqual(d.environment, process.env.POD_NAMESPACE || 'local');
  assert.strictEqual(d.faultInjection, false);
  assert.strictEqual(res.headers['cache-control'], 'no-store');
  assert.strictEqual(d.timeline.length, 120);
  assert.strictEqual(d.slo.availabilityTarget, 99.5);
}));

test('user requests are counted, dashboard polling is not', withServer(async (server) => {
  const before = (JSON.parse((await get(server, '/dashboard/data')).body)).totals.requests;
  await get(server, '/');
  await get(server, '/dashboard/data');
  const d = JSON.parse((await get(server, '/dashboard/data')).body);
  assert.strictEqual(d.totals.requests - before, 1);
  assert.ok(d.routes.some((r) => r.method === 'GET' && r.route === '/'));
  assert.strictEqual(d.recent[0].route, '/');
  assert.ok(d.window1m.requests >= 1);
}));

test('a 5xx response lowers availability and counts as an error', async () => {
  const { dashboard } = app;
  const before = dashboard.totals.errors;
  dashboard.record({ requestId: 'test-err', method: 'GET', route: '/', status: 500, durationMs: 12 });
  const s = dashboard.snapshot({ faultInjection: false, faults: null });
  assert.strictEqual(s.totals.errors, before + 1);
  assert.ok(s.window5m.availability < 100);
  assert.strictEqual(s.recent[0].requestId, 'test-err');
});
