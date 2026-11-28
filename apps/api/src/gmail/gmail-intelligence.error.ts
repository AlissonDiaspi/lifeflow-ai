import { HttpException } from '@nestjs/common';
export class GmailIntelligenceError extends HttpException {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    status: number,
    readonly retryAfterMs = 0,
    readonly providerStatus: number | null = null,
    readonly requestId: string | null = null,
  ) {
    super({ code, retryable, providerStatus, requestId }, status);
  }
}
export function classifyIntelligenceError(
  value: unknown,
): GmailIntelligenceError {
  if (value instanceof GmailIntelligenceError) return value;
  const error = (value && typeof value === 'object' ? value : {}) as {
    code?: string;
    response?: {
      status?: number;
      data?: { detail?: unknown };
      headers?: Record<string, unknown>;
    };
  };
  const status = error.response?.status;
  const detail = error.response?.data?.detail;
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const d = detail as Record<string, unknown>;
    if (
      typeof d.code === 'string' &&
      /^[A-Z_]{1,60}$/.test(d.code) &&
      typeof d.retryable === 'boolean'
    ) {
      const raw = Number(error.response?.headers?.['retry-after'] ?? 0);
      const retryAfterMs = Number.isFinite(raw)
        ? Math.max(0, Math.min(86400000, raw * 1000))
        : 0;
      return new GmailIntelligenceError(
        d.code,
        d.retryable,
        status ?? 503,
        retryAfterMs,
        typeof d.provider_status === 'number' ? d.provider_status : null,
        typeof d.request_id === 'string' && /^[a-f0-9-]{36}$/.test(d.request_id)
          ? d.request_id
          : null,
      );
    }
  }
  if (status === 401 || status === 403)
    return new GmailIntelligenceError('AI_SERVICE_AUTHENTICATION', false, 502);
  if (status === 400 || status === 422)
    return new GmailIntelligenceError('AI_REQUEST_INVALID', false, 502);
  if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT')
    return new GmailIntelligenceError('AI_HTTP_TIMEOUT', true, 504);
  if (status === 429)
    return new GmailIntelligenceError('AI_RATE_LIMIT', true, 429, 3000);
  if (status && status >= 500)
    return new GmailIntelligenceError(
      'AI_SERVICE_UNAVAILABLE',
      true,
      503,
      3000,
    );
  return new GmailIntelligenceError('AI_SERVICE_UNREACHABLE', true, 503, 3000);
}
