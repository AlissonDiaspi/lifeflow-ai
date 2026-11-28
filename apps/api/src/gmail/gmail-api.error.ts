import { HttpException } from '@nestjs/common';

export type GmailErrorKind =
  | 'MESSAGE_NOT_FOUND'
  | 'CURSOR_EXPIRED'
  | 'PAGE_TOKEN_INVALID'
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'RATE_LIMIT'
  | 'TEMPORARY'
  | 'INVALID_REQUEST'
  | 'INTERNAL';
export type GmailOperation = 'message' | 'messages' | 'history' | 'profile';

// Never retain the Google error: its request config can contain OAuth tokens.
export class GmailApiError extends HttpException {
  constructor(
    readonly kind: GmailErrorKind,
    readonly retryable = false,
    readonly retryAfterMs = 0,
  ) {
    super(`Gmail API: ${kind}`, kind === 'MESSAGE_NOT_FOUND' ? 404 : 502);
  }
}

type GoogleFailure = {
  code?: string | number;
  response?: {
    status?: number;
    headers?: { get?: (name: string) => unknown; 'retry-after'?: unknown };
    data?: {
      error?: {
        message?: string;
        errors?: { reason?: string; location?: string }[];
      };
    };
  };
};

export function classifyGmailError(
  error: unknown,
  operation: GmailOperation,
  hasPageToken = false,
): GmailApiError {
  if (error instanceof GmailApiError) return error;
  const failure = (
    error && typeof error === 'object' ? error : {}
  ) as GoogleFailure;
  const status = Number(failure.response?.status ?? failure.code);
  const details = failure.response?.data?.error;
  const reasons = details?.errors ?? [];
  const headers = failure.response?.headers;
  const retry = headers?.get?.('retry-after') ?? headers?.['retry-after'];
  const retryValue =
    typeof retry === 'string' || typeof retry === 'number' ? retry : null;
  const seconds = Number(retryValue);
  const retryAfterMs =
    retryValue == null
      ? 0
      : Math.max(
          0,
          Number.isFinite(seconds)
            ? seconds * 1000
            : Date.parse(String(retryValue)) - Date.now(),
        );
  if (status === 404 && operation === 'message')
    return new GmailApiError('MESSAGE_NOT_FOUND');
  if (status === 404 && operation === 'history')
    return new GmailApiError('CURSOR_EXPIRED');
  if (
    status === 400 &&
    hasPageToken &&
    (/page.?token/i.test(details?.message ?? '') ||
      reasons.some((item) => /page.?token/i.test(item.location ?? '')))
  )
    return new GmailApiError('PAGE_TOKEN_INVALID');
  if (status === 401) return new GmailApiError('AUTHENTICATION');
  if (
    status === 429 ||
    (status === 403 &&
      reasons.some((item) =>
        [
          'rateLimitExceeded',
          'userRateLimitExceeded',
          'dailyLimitExceeded',
        ].includes(item.reason ?? ''),
      ))
  )
    return new GmailApiError(
      'RATE_LIMIT',
      true,
      Number.isFinite(retryAfterMs) ? retryAfterMs : 0,
    );
  if (status === 403) return new GmailApiError('AUTHORIZATION');
  if (
    [500, 502, 503, 504].includes(status) ||
    [
      'ETIMEDOUT',
      'ECONNABORTED',
      'ABORT_ERR',
      'ECONNRESET',
      'EAI_AGAIN',
      'ENOTFOUND',
      'ECONNREFUSED',
    ].includes(String(failure.code))
  ) {
    return new GmailApiError('TEMPORARY', true);
  }
  return new GmailApiError(status === 400 ? 'INVALID_REQUEST' : 'INTERNAL');
}
