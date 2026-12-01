import { NextRequest, NextResponse } from 'next/server';
import { backendUrl, boundedBody, validOrigin } from '@/lib/server/policy';
import { noStore, sessionFor, withSession } from '@/lib/server/session';
export async function POST(request: NextRequest) {
  if (!validOrigin(request.headers.get('origin'))) return new NextResponse(null, { status: 403 });
  try {
    const { provider } = JSON.parse(Buffer.from(await boundedBody(request, 512)).toString());
    if (!['gmail', 'calendar'].includes(provider)) return new NextResponse(null, { status: 400 });
    const session = await sessionFor(request);
    if (!session) return new NextResponse(null, { status: 401 });
    const result = await fetch(backendUrl() + '/integrations/' + provider + '/connect', {
      headers: { Authorization: 'Bearer ' + session.token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok)
      return withSession(
        NextResponse.json(
          { message: 'Não foi possível iniciar a conexão.' },
          { status: result.status },
        ),
        session,
      );
    const data = await result.json();
    const url = new URL(data.url ?? data.authorizationUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'accounts.google.com')
      throw new Error('Invalid OAuth origin');
    return withSession(NextResponse.json({ url: url.href }), session);
  } catch {
    return noStore(
      NextResponse.json({ message: 'Não foi possível conectar ao Google.' }, { status: 503 }),
    );
  }
}
