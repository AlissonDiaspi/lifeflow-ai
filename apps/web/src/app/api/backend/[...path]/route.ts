import { NextRequest, NextResponse } from 'next/server';
import {
  backendUrl,
  routeAllowed,
  validOrigin,
  boundedBody,
  MAX_JSON,
  MAX_UPLOAD,
} from '@/lib/server/policy';
import { clearTokens, noStore, sessionFor, withSession } from '@/lib/server/session';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handle(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const path = (await context.params).path.join('/');
  if (!routeAllowed(request.method, path))
    return noStore(NextResponse.json({ message: 'Rota indisponível.' }, { status: 404 }));
  if (request.method !== 'GET' && !validOrigin(request.headers.get('origin')))
    return noStore(NextResponse.json({ message: 'Origem não permitida.' }, { status: 403 }));
  if (request.nextUrl.search.length > 4000) return new NextResponse(null, { status: 414 });
  try {
    const session = await sessionFor(request);
    if (!session) {
      const response = NextResponse.json({ message: 'Sua sessão expirou.' }, { status: 401 });
      clearTokens(response);
      return noStore(response);
    }
    const contentType = request.headers.get('content-type') ?? '';
    const multipart = contentType.startsWith('multipart/form-data; boundary=');
    if (
      multipart &&
      !(request.method === 'POST' && /^documents(?:\/[\w-]+\/versions)?$/.test(path))
    )
      return new NextResponse(null, { status: 415 });
    const bytes = request.body
      ? await boundedBody(request, multipart ? MAX_UPLOAD : MAX_JSON)
      : undefined;
    if (bytes?.byteLength && !multipart && !contentType.startsWith('application/json'))
      return new NextResponse(null, { status: 415 });
    const body = bytes?.byteLength ? Buffer.from(bytes) : undefined;
    const result = await fetch(backendUrl() + '/' + path + request.nextUrl.search, {
      method: request.method,
      headers: {
        Authorization: 'Bearer ' + session.token,
        ...(contentType ? { 'Content-Type': contentType } : {}),
      },
      body,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(path.includes('messages/stream') ? 100000 : 65000),
    });
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'Content-Type': result.headers.get('content-type') ?? 'application/json',
    });
    for (const name of ['content-disposition', 'retry-after', 'x-request-id']) {
      const value = result.headers.get(name);
      if (value) headers.set(name, value);
    }
    // Stream the body directly, including SSE and document downloads. Never cache private content.
    const response = new NextResponse(result.body, { status: result.status, headers });
    withSession(response, session);
    if (result.status === 401 || (path === 'account/deletion' && result.ok)) clearTokens(response);
    return response;
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === 'BODY_TOO_LARGE';
    return noStore(
      NextResponse.json(
        {
          message: tooLarge
            ? 'O arquivo excede o limite permitido.'
            : 'Não foi possível concluir a conexão. Confira o estado antes de repetir uma ação.',
        },
        { status: tooLarge ? 413 : 503 },
      ),
    );
  }
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
