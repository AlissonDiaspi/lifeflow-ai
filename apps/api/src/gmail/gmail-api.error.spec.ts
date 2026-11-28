import { classifyGmailError } from './gmail-api.error';

describe('Gmail API error classification', () => {
  it.each([
    [404, 'message', 'MESSAGE_NOT_FOUND'],
    [404, 'history', 'CURSOR_EXPIRED'],
    [404, 'profile', 'INTERNAL'],
    [401, 'message', 'AUTHENTICATION'],
    [403, 'message', 'AUTHORIZATION'],
    [429, 'message', 'RATE_LIMIT'],
    [500, 'messages', 'TEMPORARY'],
    [503, 'history', 'TEMPORARY'],
    [400, 'messages', 'INVALID_REQUEST'],
  ] as const)('classifies %s on %s', (status, operation, kind) => {
    expect(classifyGmailError({ response: { status } }, operation).kind).toBe(
      kind,
    );
  });
  it('recognizes an invalid page token only with token-specific evidence', () => {
    const error = {
      response: {
        status: 400,
        data: { error: { message: 'Invalid pageToken' } },
      },
    };
    expect(classifyGmailError(error, 'messages', true).kind).toBe(
      'PAGE_TOKEN_INVALID',
    );
    expect(classifyGmailError(error, 'messages', false).kind).toBe(
      'INVALID_REQUEST',
    );
    expect(classifyGmailError({ code: 400 }, 'messages', true).kind).toBe(
      'INVALID_REQUEST',
    );
  });
  it('distinguishes 403 rate limits from permission failures', () => {
    const error = {
      response: {
        status: 403,
        data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
      },
    };
    expect(classifyGmailError(error, 'history')).toMatchObject({
      kind: 'RATE_LIMIT',
      retryable: true,
    });
  });
  it('preserves Retry-After and discards sensitive request data', () => {
    const error = classifyGmailError(
      {
        response: { status: 429, headers: { 'retry-after': '120' } },
        config: { headers: { Authorization: 'private-token' } },
      },
      'message',
    );
    expect(error.retryAfterMs).toBe(120000);
    expect(JSON.stringify(error)).not.toContain('private-token');
  });
  it('handles network errors and unknown internal errors separately', () => {
    expect(classifyGmailError({ code: 'ETIMEDOUT' }, 'message').retryable).toBe(
      true,
    );
    expect(classifyGmailError(new Error('private'), 'message').kind).toBe(
      'INTERNAL',
    );
  });

  it.each(['ECONNABORTED', 'ABORT_ERR'])('retries timeout %s', (code) => {
    expect(classifyGmailError({ code }, 'message').retryable).toBe(true);
  });
});
