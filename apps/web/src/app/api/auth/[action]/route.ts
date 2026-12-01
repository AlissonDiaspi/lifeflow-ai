import { NextRequest, NextResponse } from 'next/server';
import {
  backendUrl,
  boundedBody,
  MAX_JSON,
  validOrigin,
  REFRESH_COOKIE,
} from '@/lib/server/policy';
import { clearTokens, noStore, sessionFor, withSession, writeTokens } from '@/lib/server/session';
export const runtime = 'nodejs';
export async function POST(request: NextRequest, context: { params: Promise<{ action: string }> }) {
  if (!validOrigin(request.headers.get('origin')))
    return noStore(NextResponse.json({ message: 'Origem não permitida.' }, { status: 403 }));
  const { action } = await context.params;
  if (!['login', 'register', 'logout'].includes(action))
    return new NextResponse(null, { status: 404 });
  try {
    if (action === 'logout') {
      const session = await sessionFor(request);
      const refreshToken =
        session?.rotated?.refreshToken ?? request.cookies.get(REFRESH_COOKIE)?.value;
      if (refreshToken) {
        const upstream = await fetch(backendUrl() + '/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
          signal: AbortSignal.timeout(10000),
          cache: 'no-store',
          redirect: 'error',
        });
        if (!upstream.ok)
          return noStore(
            NextResponse.json(
              { message: 'Não foi possível revogar a sessão. Tente novamente.' },
              { status: 503 },
            ),
          );
      }
      const response = NextResponse.json({ loggedOut: true });
      clearTokens(response);
      return noStore(response);
    }
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return new NextResponse(null, { status: 415 });
    const body = await boundedBody(request, MAX_JSON);
    const result = await fetch(backendUrl() + '/auth/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    const data = await result.json();
    if (!result.ok)
      return noStore(
        NextResponse.json(
          {
            code: data.code,
            message:
              result.status === 401
                ? 'E-mail ou senha incorretos.'
                : result.status === 409
                  ? 'Este e-mail já está cadastrado.'
                  : result.status === 429
                    ? 'Muitas tentativas. Aguarde um minuto.'
                    : 'Verifique os campos e tente novamente.',
          },
          { status: result.status },
        ),
      );
    const response = NextResponse.json({ user: data.user ?? data }, { status: result.status });
    if (action === 'login') writeTokens(response, data);
    return noStore(response);
  } catch (error) {
    return noStore(
      NextResponse.json(
        {
          message:
            error instanceof Error && error.message === 'BODY_TOO_LARGE'
              ? 'Dados muito grandes.'
              : 'Não foi possível conectar ao LifeFlow.',
        },
        { status: error instanceof Error && error.message === 'BODY_TOO_LARGE' ? 413 : 503 },
      ),
    );
  }
}
export async function GET(request: NextRequest, context: { params: Promise<{ action: string }> }) {
  if ((await context.params).action !== 'session') return new NextResponse(null, { status: 404 });
  try {
    const session = await sessionFor(request);
    if (!session) {
      const response = NextResponse.json({ message: 'Entre na sua conta.' }, { status: 401 });
      clearTokens(response);
      return noStore(response);
    }
    const result = await fetch(backendUrl() + '/auth/me', {
      headers: { Authorization: 'Bearer ' + session.token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    const response = NextResponse.json(
      result.ok ? { user: await result.json() } : { message: 'Sessão indisponível.' },
      { status: result.status },
    );
    withSession(response, session);
    if (result.status === 401) clearTokens(response);
    return response;
  } catch {
    return noStore(NextResponse.json({ message: 'Serviço indisponível.' }, { status: 503 }));
  }
}
