import test from 'node:test';
const testEnvironment = process.env as Record<string, string | undefined>;
import assert from 'node:assert/strict';
import { backendUrl, boundedBody, routeAllowed, validOrigin } from '../src/lib/server/policy';
test('finite proxy surface rejects traversal, callbacks, arbitrary hosts and internal tools', () => {
  for (const path of [
    'http://example.test',
    'tasks/../internal/assistant/context',
    'tasks/%2e%2e/internal',
    'tasks\\foo',
    'internal/operations/metrics',
    'internal/assistant/context',
    'integrations/gmail/callback',
    'integrations/gmail/connect',
    'auth/login',
    'documents//x',
    'tasks?admin=true',
  ])
    assert.equal(routeAllowed('GET', path), false, path);
  assert.equal(routeAllowed('POST', 'internal/ai-service/status'), false);
  assert.equal(routeAllowed('GET', 'internal/ai-service/status'), true);
  assert.equal(routeAllowed('GET', 'chat/approvals'), true);
  assert.equal(routeAllowed('POST', 'chat/approvals/abc/decision'), true);
  assert.equal(routeAllowed('GET', 'integrations/gmail/accounts/abc/drafts'), true);
  assert.equal(routeAllowed('POST', 'documents'), true);
  assert.equal(routeAllowed('DELETE', 'account/sessions/abc'), true);
});
test('CSRF origin policy requires a configured exact origin', () => {
  delete process.env.LIFEFLOW_WEB_ORIGIN;
  assert.equal(validOrigin(null), false);
  assert.equal(validOrigin('null'), false);
  assert.equal(validOrigin('https://evil.test'), false);
  assert.equal(validOrigin('http://127.0.0.1:3000.evil.test'), false);
  assert.equal(validOrigin('http://127.0.0.1:3000'), true);
  assert.equal(validOrigin('http://localhost:3000'), true);
  process.env.LIFEFLOW_WEB_ORIGIN = 'https://lifeflow.example.test';
  assert.equal(validOrigin('http://localhost:3000'), false);
  assert.equal(validOrigin('https://lifeflow.example.test'), true);
  delete process.env.LIFEFLOW_WEB_ORIGIN;
});
test('backend URL rejects credentials, query strings and non-TLS remote production targets', () => {
  const previous = testEnvironment.NODE_ENV;
  for (const url of [
    'file:///tmp/api',
    'http://user:secret@127.0.0.1:3001/api',
    'http://127.0.0.1/api?key=x',
    'http://127.0.0.1/not-api',
  ]) {
    process.env.LIFEFLOW_API_URL = url;
    assert.throws(backendUrl);
  }
  testEnvironment.NODE_ENV = 'production';
  process.env.LIFEFLOW_API_URL = 'http://remote.example.test/api';
  assert.throws(backendUrl);
  process.env.LIFEFLOW_API_URL = 'http://127.0.0.1:3001/api';
  assert.equal(backendUrl(), process.env.LIFEFLOW_API_URL);
  delete process.env.LIFEFLOW_API_URL;
  if (previous === undefined) delete testEnvironment.NODE_ENV;
  else testEnvironment.NODE_ENV = previous;
});
test('body limit rejects both declared and chunked overflows before forwarding', async () => {
  await assert.rejects(
    boundedBody(
      new Request('http://example.test', {
        method: 'POST',
        headers: { 'Content-Length': '40' },
        body: 'tiny',
      }),
      10,
    ),
    /BODY_TOO_LARGE/,
  );
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      c.enqueue(new Uint8Array(7));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    boundedBody(
      new Request('http://example.test', {
        method: 'POST',
        body: stream,
        duplex: 'half',
      } as RequestInit),
      10,
    ),
    /BODY_TOO_LARGE/,
  );
  assert.equal(cancelled, true);
  const body = await boundedBody(
    new Request('http://example.test', { method: 'POST', body: 'olá' }),
    10,
  );
  assert.equal(new TextDecoder().decode(body), 'olá');
});
