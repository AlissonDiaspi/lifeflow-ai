export const ACCESS_COOKIE = 'lifeflow_access';
export const REFRESH_COOKIE = 'lifeflow_refresh';
export const MAX_UPLOAD = 11 * 1024 * 1024;
export const MAX_JSON = 256 * 1024;

export function backendUrl() {
  const url = new URL(process.env.LIFEFLOW_API_URL ?? 'http://127.0.0.1:3001/api');
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/api'
  )
    throw new Error('Invalid API URL');
  if (
    process.env.NODE_ENV === 'production' &&
    url.protocol !== 'https:' &&
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  )
    throw new Error('API requires TLS');
  return url.origin + '/api';
}

export function validOrigin(origin: string | null) {
  const configured = process.env.LIFEFLOW_WEB_ORIGIN ?? 'http://127.0.0.1:3000';
  const allowed = new Set([configured]);
  if (configured === 'http://127.0.0.1:3000') allowed.add('http://localhost:3000');
  return origin !== null && allowed.has(origin);
}

// A finite surface; never proxy internal tools, credentials, callback codes or arbitrary URLs.
const routes: [string, RegExp][] = [
  ['GET', /^auth\/me$/],
  ['GET', /^internal\/ai-service\/status$/],
  ['GET', /^account\/sessions$/],
  ['DELETE', /^account\/sessions\/[\w-]+$/],
  ['POST', /^account\/deletion$/],
  ['GET', /^chat\/conversations(?:\/[\w-]+)?$/],
  ['GET', /^chat\/approvals$/],
  ['POST', /^chat\/messages(?:\/stream)?$/],
  ['GET', /^chat\/executions\/(?:by-request\/)?[\w-]+$/],
  ['POST', /^chat\/executions\/[\w-]+\/(?:recover|abandon)$/],
  ['POST', /^chat\/approvals\/[\w-]+\/(?:decision|recover)$/],
  ['POST', /^assistant\/plan$/],
  ['GET', /^integrations\/(?:gmail|calendar)\/accounts$/],
  ['DELETE', /^integrations\/(?:gmail|calendar)\/accounts\/[\w-]+$/],
  [
    'GET',
    /^integrations\/gmail\/accounts\/[\w-]+\/(?:local\/messages(?:\/[\w-]+)?|local\/threads\/[\w-]+|pending|priorities|dashboard|digest|digests(?:\/settings)?|search|sync\/status|processing\/status)$/,
  ],
  [
    'POST',
    /^integrations\/gmail\/accounts\/[\w-]+\/(?:recent|sync|bootstrap|processing|ask|drafts(?:\/generate)?)$/,
  ],
  ['GET', /^integrations\/gmail\/accounts\/[\w-]+\/drafts$/],
  [
    'PATCH',
    /^integrations\/gmail\/accounts\/[\w-]+\/(?:local\/messages\/[\w-]+\/resolve|digests\/settings)$/,
  ],
  ['GET|PATCH', /^integrations\/gmail\/drafts\/[\w-]+$/],
  ['POST', /^integrations\/gmail\/drafts\/[\w-]+\/(?:request-approval|reconcile)$/],
  ['GET|POST', /^documents$/],
  ['GET', /^documents\/deletions$/],
  ['POST', /^documents\/(?:search|ask|compare|index)$/],
  ['GET|DELETE', /^documents\/[\w-]+$/],
  ['GET', /^documents\/[\w-]+\/(?:chunks|versions\/\d+\/download)$/],
  ['POST', /^documents\/[\w-]+\/(?:versions|reprocess|retry-index|analyze)$/],
  ['GET|POST', /^memories$/],
  ['GET|PATCH', /^memories\/settings$/],
  ['POST', /^memories\/(?:search|index|summaries\/[\w-]+)$/],
  ['GET|PATCH|DELETE', /^memories\/[\w-]+$/],
  ['POST', /^memories\/[\w-]+\/resolve$/],
  ['GET|POST', /^tasks$/],
  ['GET|PATCH', /^tasks\/settings$/],
  ['GET', /^tasks\/(?:history|plan|notifications)$/],
  ['PATCH', /^tasks\/notifications\/[\w-]+\/read$/],
  ['POST', /^tasks\/from-source$/],
  ['GET|POST', /^tasks\/(?:categories|series|routines)$/],
  ['PATCH|DELETE', /^tasks\/(?:categories|series|routines)\/[\w-]+$/],
  ['GET', /^tasks\/approvals\/[\w-]+\/(?:preview|receipt)$/],
  ['GET|PATCH|DELETE', /^tasks\/[\w-]+$/],
  ['GET', /^calendar\/calendars$/],
  ['POST', /^calendar\/accounts\/[\w-]+\/calendars\/refresh$/],
  ['PATCH', /^calendar\/calendars\/[\w-]+$/],
  ['GET', /^calendar\/calendars\/[\w-]+\/(?:events(?:\/[\w@.=-]+)?|cache)$/],
  ['POST', /^calendar\/calendars\/[\w-]+\/sync$/],
  ['POST', /^calendar\/(?:availability|suggestions|proposals)$/],
  ['POST', /^calendar\/approvals\/[\w-]+\/decision$/],
  ['GET', /^calendar\/mutations\/[\w-]+$/],
  ['POST', /^calendar\/mutations\/[\w-]+\/reconcile$/],
  ['GET', /^automations\/(?:limits|rules|runs(?:\/[\w-]+)?|notifications)$/],
  ['POST', /^automations\/rules$/],
  ['PATCH', /^automations\/rules\/[\w-]+$/],
  ['POST', /^automations\/rules\/[\w-]+\/(?:run|recheck)$/],
  ['POST', /^automations\/runs\/[\w-]+\/(?:cancel|decision)$/],
  ['PATCH', /^automations\/notifications\/[\w-]+\/read$/],
];
export function routeAllowed(method: string, path: string) {
  if (
    path.length > 512 ||
    /[%\\?#]/.test(path) ||
    path.split('/').some((v) => !v || v === '.' || v === '..')
  )
    return false;
  return routes.some(([methods, regex]) => methods.split('|').includes(method) && regex.test(path));
}

export async function boundedBody(request: Request, limit: number): Promise<Uint8Array> {
  const size = Number(request.headers.get('content-length'));
  if (size > limit) throw new Error('BODY_TOO_LARGE');
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, 15000);
  timer.unref();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        if (timedOut) throw new Error('BODY_TIMEOUT');
        break;
      }
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw new Error('BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const part of chunks) {
    body.set(part, offset);
    offset += part.length;
  }
  return body;
}
