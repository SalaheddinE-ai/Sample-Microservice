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
  for (const key of ['version', 'commit', 'environment', 'pod', 'uptimeSeconds', 'faultInjection', 'stats']) {
    assert.ok(key in d, `missing ${key}`);
  }
  assert.strictEqual(d.environment, process.env.POD_NAMESPACE || 'local');
  assert.strictEqual(d.faultInjection, false);
  assert.strictEqual(res.headers['cache-control'], 'no-store');
}));

test('user requests are counted, dashboard polling is not', withServer(async (server) => {
  const before = (JSON.parse((await get(server, '/dashboard/data')).body)).stats.requests;
  await get(server, '/');
  await get(server, '/dashboard/data');
  const after = (JSON.parse((await get(server, '/dashboard/data')).body)).stats.requests;
  assert.strictEqual(after - before, 1);
}));
