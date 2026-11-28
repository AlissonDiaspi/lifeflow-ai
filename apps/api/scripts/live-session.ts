import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const sessionFile = join(tmpdir(), 'lifeflow-phase3-session.json');
type Session = { accessToken: string; refreshToken: string; createdAt: string };
let session: Session | undefined;
export class LiveHttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown,
  ) {
    super('Live API returned HTTP ' + status);
  }
}
function load() {
  return (session ??= JSON.parse(
    readFileSync(sessionFile, 'utf8').replace(/^\uFEFF/, ''),
  ) as Session);
}
export async function liveApi<T = unknown>(
  path: string,
  method = 'GET',
  body?: unknown,
  timeout = 65000,
): Promise<T> {
  if (
    method === 'POST' &&
    (/\/send(?:\/|$)/.test(path) ||
      (/\/approvals\/[^/]+\/decision$/.test(path) &&
        typeof body === 'object' &&
        body !== null &&
        (body as { approved?: unknown }).approved === true))
  )
    throw new Error('Real sending is disabled in the homologation runner');
  const request = () =>
    fetch('http://127.0.0.1:3001/api' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + load().accessToken,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    });
  let response = await request();
  if (response.status === 401) {
    const refresh = await fetch('http://127.0.0.1:3001/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: load().refreshToken }),
      signal: AbortSignal.timeout(15000),
    });
    if (!refresh.ok)
      throw new LiveHttpError(refresh.status, {
        code: 'SESSION_REFRESH_FAILED',
      });
    const value = (await refresh.json()) as {
      accessToken: string;
      refreshToken: string;
    };
    session = { ...load(), ...value };
    writeFileSync(sessionFile, JSON.stringify(session), 'utf8');
    response = await request();
  }
  const result: unknown = await response.json();
  if (!response.ok) throw new LiveHttpError(response.status, result);
  return result as T;
}
export async function liveIdentity() {
  const me = await liveApi<{ id: string }>('/auth/me');
  const accounts = await liveApi<{ id: string; email: string }[]>(
    '/integrations/gmail/accounts',
  );
  if (accounts.length !== 1)
    throw new Error('Expected one Gmail account; account selection required');
  return { userId: me.id, accountId: accounts[0].id };
}
export async function closeLiveSession() {
  const response = await fetch('http://127.0.0.1:3001/api/auth/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: load().refreshToken }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new LiveHttpError(response.status, { code: 'SESSION_LOGOUT_FAILED' });
  unlinkSync(sessionFile);
  session = undefined;
}
