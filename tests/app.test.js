
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.LOG_LEVEL = 'silent';
const app = require('../src/index');

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');

  await new Promise((resolve) => {
    server.once('listening', resolve);
  });

  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
});

test('GET / should return application information', async () => {
  const response = await fetch(`${baseUrl}/`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.application, 'sample-microservice');
  assert.equal(body.version, '1.0.0');
  assert.equal(body.status, 'running');
});

test('GET /health should return healthy status', async () => {
  const response = await fetch(`${baseUrl}/health`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, { status: 'healthy' });
});

test('GET /metrics should expose Prometheus metrics', async () => {
  const response = await fetch(`${baseUrl}/metrics`);
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get('content-type'),
    /text\/plain/
  );
  assert.match(body, /http_requests_total/);
  assert.match(body, /process_cpu_seconds_total/);
});

test('GET /metrics should expose the latency histogram with the 300 ms bucket', async () => {
  await fetch(`${baseUrl}/`);
  const body = await (await fetch(`${baseUrl}/metrics`)).text();

  assert.match(body, /http_request_duration_seconds_bucket\{le="0.3",method="GET",route="\/",status="200"\}/);
  assert.match(body, /http_request_duration_seconds_count/);
});

test('unknown paths are counted under a single "unmatched" route', async () => {
  await fetch(`${baseUrl}/does-not-exist-1`);
  await fetch(`${baseUrl}/does-not-exist-2`);
  const body = await (await fetch(`${baseUrl}/metrics`)).text();

  assert.match(body, /http_requests_total\{method="GET",route="unmatched",status="404"\} 2/);
  assert.doesNotMatch(body, /does-not-exist/);
});

test('every response carries a request id, and a given one is kept', async () => {
  const generated = await fetch(`${baseUrl}/`);
  assert.match(generated.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);

  const kept = await fetch(`${baseUrl}/`, { headers: { 'x-request-id': 'abc-123' } });
  assert.equal(kept.headers.get('x-request-id'), 'abc-123');
});

test('fault injection endpoints do not exist unless enabled', async () => {
  const response = await fetch(`${baseUrl}/simulate/error`);
  assert.equal(response.status, 404);
});
