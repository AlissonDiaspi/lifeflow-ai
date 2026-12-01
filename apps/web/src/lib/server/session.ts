import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE, backendUrl } from './policy';

type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };
type Session = { token: string; rotated?: Tokens };
const refreshing = new Map<string, { promise: Promise<Tokens | null>; until: number }>();
const options = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.LIFEFLOW_SECURE_COOKIES === 'true' || process.env.NODE_ENV === 'production',
  path: '/',
});
export function writeTokens(response: NextResponse, tokens: Tokens) {
  response.cookies.set(ACCESS_COOKIE, tokens.accessToken, {
    ...options(),
    maxAge: tokens.expiresIn,
  });
  response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, { ...options(), maxAge: 7 * 86400 });
}
export function clearTokens(response: NextResponse) {
  for (const name of [ACCESS_COOKIE, REFRESH_COOKIE])
    response.cookies.set(name, '', { ...options(), maxAge: 0 });
}
export function noStore(response: NextResponse) {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
function expiring(token?: string) {
  try {
    return (
      !token ||
      JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp * 1000 <
        Date.now() + 30000
    );
  } catch {
    return true;
  }
}
export async function sessionFor(request: NextRequest): Promise<Session | null> {
  const access = request.cookies.get(ACCESS_COOKIE)?.value;
  // Expiry decoding is only scheduling. The API validates signature, ownership and revocation.
  if (access && !expiring(access)) return { token: access };
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!refreshToken || refreshToken.length > 256) return null;
  const key = createHash('sha256').update(refreshToken).digest('hex');
  const now = Date.now();
  for (const [k, v] of refreshing) if (v.until < now) refreshing.delete(k);
  let cached = refreshing.get(key);
  if (!cached) {
    if (refreshing.size >= 1000) throw new Error('REFRESH_CAPACITY');
    const promise = fetch(backendUrl() + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    }).then(async (r) => {
      if (r.status === 401) return null;
      if (!r.ok) throw new Error('REFRESH_UNAVAILABLE');
      const tokens = (await r.json()) as Tokens;
      if (typeof tokens.accessToken !== 'string' || typeof tokens.refreshToken !== 'string')
        throw new Error('INVALID_SESSION');
      return tokens;
    });
    cached = { promise, until: now + 15000 };
    refreshing.set(key, cached);
    void promise.catch(() => refreshing.delete(key));
  }
  const rotated = await cached.promise;
  return rotated ? { token: rotated.accessToken, rotated } : null;
}
export function withSession(response: NextResponse, session: Session) {
  if (session.rotated) writeTokens(response, session.rotated);
  return noStore(response);
}
