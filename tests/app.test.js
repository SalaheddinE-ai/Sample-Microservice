
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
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
