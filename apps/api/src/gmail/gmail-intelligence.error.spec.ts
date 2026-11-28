import {
  classifyIntelligenceError,
  GmailIntelligenceError,
} from './gmail-intelligence.error';
describe('Gmail intelligence failure attribution', () => {
  it('preserves provider status and Retry-After without retaining the upstream error', () => {
    const failure = classifyIntelligenceError({
      response: {
        status: 503,
        headers: { 'retry-after': '9' },
        data: {
          detail: {
            code: 'PROVIDER_UNAVAILABLE',
            retryable: true,
            provider_status: 503,
            request_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          },
        },
      },
      config: { headers: { Authorization: 'secret' } },
    });
    expect(failure).toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
      retryAfterMs: 9000,
      providerStatus: 503,
    });
    expect(JSON.stringify(failure)).not.toContain('secret');
  });
  it('does not retry permanent configuration and authentication errors', () => {
    expect(
      classifyIntelligenceError({ response: { status: 401 } }).retryable,
    ).toBe(false);
    expect(
      classifyIntelligenceError({ response: { status: 422 } }).retryable,
    ).toBe(false);
    expect(
      classifyIntelligenceError({
        response: {
          status: 503,
          data: { detail: { code: 'AI_DISABLED', retryable: false } },
        },
      }).retryable,
    ).toBe(false);
  });
  it('distinguishes local HTTP timeouts from upstream failures', () => {
    expect(classifyIntelligenceError({ code: 'ECONNABORTED' }).code).toBe(
      'AI_HTTP_TIMEOUT',
    );
    expect(classifyIntelligenceError({ code: 'ECONNREFUSED' }).code).toBe(
      'AI_SERVICE_UNREACHABLE',
    );
  });
  it('preserves a typed failure', () => {
    const failure = new GmailIntelligenceError(
      'MODEL_RESPONSE_INVALID',
      false,
      502,
    );
    expect(classifyIntelligenceError(failure)).toBe(failure);
  });
});
