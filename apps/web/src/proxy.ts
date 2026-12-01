import { NextRequest, NextResponse } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './lib/server/policy';
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV !== 'production' ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`;
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const response =
    request.nextUrl.pathname.startsWith('/app') &&
    !request.cookies.has(ACCESS_COOKIE) &&
    !request.cookies.has(REFRESH_COOKIE)
      ? NextResponse.redirect(new URL('/login', request.url))
      : NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  if (request.nextUrl.pathname.startsWith('/app') || request.nextUrl.pathname.startsWith('/api'))
    response.headers.set('Cache-Control', 'no-store');
  return response;
}
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'] };
