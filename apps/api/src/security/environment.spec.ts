import { validateEnvironment } from './environment';
describe('Internal origin and production configuration', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });
  it.each([
    'http://169.254.169.254/latest',
    'http://evil.test',
    'http://user:secret@localhost',
    'http://localhost?token=secret',
  ])('rejects %s', (url) => {
    process.env.AI_SERVICE_URL = url;
    expect(() => validateEnvironment()).toThrow();
  });
  it('accepts only exact explicitly allowed hosts and rejects nonlocal production HTTP', () => {
    process.env.AI_SERVICE_URL = 'http://ai.internal';
    process.env.INTERNAL_SERVICE_HOSTS = 'ai.internal';
    process.env.NODE_ENV = 'development';
    expect(() => validateEnvironment()).not.toThrow();
    process.env.NODE_ENV = 'production';
    expect(() => validateEnvironment()).toThrow('TLS');
  });
  it('rejects shared authentication credentials in production', () => {
    process.env.AI_SERVICE_URL = 'http://127.0.0.1:18000';
    process.env.NODE_ENV = 'production';
    process.env.JWT_ACCESS_SECRET = 'a'.repeat(64);
    process.env.AI_SERVICE_INTERNAL_API_KEY = 'a'.repeat(64);
    expect(() => validateEnvironment()).toThrow('distinct');
  });
});
