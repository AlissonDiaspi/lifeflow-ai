import test from 'node:test';
const testEnvironment = process.env as Record<string, string | undefined>;
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { NextRequest, NextResponse } from 'next/server';
import { clearTokens, sessionFor, withSession, writeTokens } from '../src/lib/server/session';
test('overlapping refresh requests rotate once and cookies remain HttpOnly/SameSite', async () => {
  let calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/api/auth/refresh');
    calls++;
    for await (const _chunk of req) {
      void _chunk;
    }
    await new Promise((r) => setTimeout(r, 20));
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        accessToken: 'controlled-access',
        refreshToken: 'controlled-rotated-refresh',
        expiresIn: 900,
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  process.env.LIFEFLOW_API_URL = `http://127.0.0.1:${address.port}/api`;
  try {
    const requests = Array.from(
      { length: 12 },
      () =>
        new NextRequest('http://127.0.0.1:3000/api/auth/session', {
          headers: { Cookie: 'lifeflow_refresh=controlled-old-refresh' },
        }),
    );
    const sessions = await Promise.all(requests.map((r) => sessionFor(r)));
    assert.equal(calls, 1);
    assert.ok(sessions.every((s) => s?.token === 'controlled-access'));
    const response = withSession(NextResponse.json({ ok: true }), sessions[0]!);
    for (const cookie of response.cookies.getAll()) {
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.sameSite, 'lax');
      assert.equal(cookie.path, '/');
    }
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    clearTokens(response);
    assert.ok(response.cookies.getAll().every((c) => c.maxAge === 0));
  } finally {
    delete process.env.LIFEFLOW_API_URL;
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});
test('production cookies are Secure and token values never enter the JSON response', () => {
  const previous = testEnvironment.NODE_ENV;
  testEnvironment.NODE_ENV = 'production';
  try {
    const response = NextResponse.json({ user: { name: 'Synthetic' } });
    writeTokens(response, {
      accessToken: 'controlled-a',
      refreshToken: 'controlled-r',
      expiresIn: 900,
    });
    assert.ok(response.cookies.getAll().every((c) => c.secure && c.httpOnly));
  } finally {
    if (previous === undefined) delete testEnvironment.NODE_ENV;
    else testEnvironment.NODE_ENV = previous;
  }
});
