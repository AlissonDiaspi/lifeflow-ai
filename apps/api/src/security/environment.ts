export function validateEnvironment() {
  for (const name of ['AI_SERVICE_URL']) {
    const raw = process.env[name];
    if (!raw) throw new Error(name + ' is required');
    const url = new URL(raw);
    const hosts = new Set([
      '127.0.0.1',
      'localhost',
      '[::1]',
      ...(process.env.INTERNAL_SERVICE_HOSTS ?? '').split(',').filter(Boolean),
    ]);
    if (
      !hosts.has(url.hostname) ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Internal service origin is not allowed');
    if (
      process.env.NODE_ENV === 'production' &&
      url.protocol !== 'https:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    )
      throw new Error('Production internal traffic requires TLS');
  }
  if (process.env.NODE_ENV === 'production') {
    if (
      process.env.JWT_ACCESS_SECRET === process.env.AI_SERVICE_INTERNAL_API_KEY
    )
      throw new Error('JWT and internal credentials must be distinct');
    for (const key of ['JWT_ACCESS_SECRET', 'AI_SERVICE_INTERNAL_API_KEY']) {
      const value = process.env[key];
      if (
        !value ||
        value.length < 32 ||
        /change[_-]?me|synthetic|example/i.test(value)
      )
        throw new Error('Production secret must be replaced: ' + key);
    }
  }
}
