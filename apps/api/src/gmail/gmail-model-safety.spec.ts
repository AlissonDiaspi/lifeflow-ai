import { modelSafeText, modelSafeValue } from './gmail-model-safety';
describe('Model-only email view', () => {
  it('removes access links while leaving the original value untouched', () => {
    const original =
      'Confirme em https://example.test/verify?token=private-token e responda.';
    expect(modelSafeText(original)).toBe('Confirme em [URL] e responda.');
    expect(original).toContain('private-token');
  });
  it('removes explicit credentials and JWTs', () => {
    const input =
      'access_token=secret123 api_key: another_secret senha=pass123 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
    const result = modelSafeText(input);
    expect(result).not.toContain('secret123');
    expect(result).not.toContain('another_secret');
    expect(result).not.toContain('pass123');
    expect(result).not.toContain('eyJ');
  });
  it('scrubs nested tool results without changing source references or draft hashes', () => {
    const value = {
      reference: 'gmail:local-id#0',
      contentHash: 'abc123',
      data: [{ body: 'Leia https://example.test/private?key=secret' }],
    };
    expect(modelSafeValue(value)).toEqual({
      reference: 'gmail:local-id#0',
      contentHash: 'abc123',
      data: [{ body: 'Leia [URL]' }],
    });
    expect(value.data[0].body).toContain('secret');
  });
  it('removes access codes written without an equals sign', () => {
    expect(modelSafeText('Para entrar digite o token Ab12Cd')).not.toContain(
      'Ab12Cd',
    );
  });
});
