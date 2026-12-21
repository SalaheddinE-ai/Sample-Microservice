// Runs in its own process (node --test isolates files), so the flag below is
// read when the app module loads.
process.env.FAULT_INJECTION = 'true';
process.env.LOG_LEVEL = 'silent';

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/index');

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

afterEach(async () => {
  await fetch(`${baseUrl}/simulate/reset`);
});

test('rate=1 makes every user request fail with 500', async () => {
  const set = await (await fetch(`${baseUrl}/simulate/error?rate=1&minutes=1`)).json();
  assert.equal(set.errorRate, 1);

  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'injected failure' });
});

test('probes and scrapes are never affected', async () => {
  await fetch(`${baseUrl}/simulate/error?rate=1&minutes=1`);

  assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/metrics`)).status, 200);
});

test('reset restores normal responses', async () => {
  await fetch(`${baseUrl}/simulate/error?rate=1&minutes=1`);
  await fetch(`${baseUrl}/simulate/reset`);

  assert.equal((await fetch(`${baseUrl}/`)).status, 200);
});

test('injected latency is applied and bounded', async () => {
  const set = await (await fetch(`${baseUrl}/simulate/latency?ms=999999&minutes=1`)).json();
  assert.equal(set.latencyMs, 5000);

  await fetch(`${baseUrl}/simulate/latency?ms=150&minutes=1`);
  const start = Date.now();
  await fetch(`${baseUrl}/`);
  assert.ok(Date.now() - start >= 140);
});

test('injected errors are labelled as 5xx in the metrics', async () => {
  await fetch(`${baseUrl}/simulate/error?rate=1&minutes=1`);
  await fetch(`${baseUrl}/`);
  const body = await (await fetch(`${baseUrl}/metrics`)).text();

  assert.match(body, /http_requests_total\{method="GET",route="unmatched",status="500"\} \d+/);
});
