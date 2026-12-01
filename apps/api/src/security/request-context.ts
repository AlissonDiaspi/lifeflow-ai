import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID, timingSafeEqual } from 'node:crypto';
export const requestContext = new AsyncLocalStorage<{
  requestId: string;
  agentExecutionId?: string;
  sessionId?: string;
}>();
export const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export function trustedInternal(value: unknown) {
  const expected = process.env.AI_SERVICE_INTERNAL_API_KEY;
  if (typeof value !== 'string' || !expected) return false;
  const a = Buffer.from(value),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function contextFor(headers: Record<string, unknown>) {
  const trusted = trustedInternal(headers['x-internal-api-key']);
  return {
    requestId:
      trusted && uuid(headers['x-request-id'])
        ? headers['x-request-id']
        : randomUUID(),
    ...(trusted && uuid(headers['x-agent-execution-id'])
      ? { agentExecutionId: headers['x-agent-execution-id'] }
      : {}),
  };
}
