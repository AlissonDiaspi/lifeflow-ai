/** Model-only view. Original messages remain unchanged and readable by their owner. */
export function modelSafeText(value: string, limit = 100000): string {
  return value
    .slice(0, Math.min(limit, 200000))
    .replace(/(?:https?:\/\/|www\.)[^\s<>"')]+/giu, '[URL]')
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      '[REDACTED]',
    )
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(
      /\b(token|password|senha|c[oó]digo)\s+(?:[eé]|is)?\s*["']?[A-Za-z0-9._~+/-]{4,}/giu,
      '$1 [REDACTED]',
    )
    .replace(
      /((?:(?:access|refresh|id)[_-]?token|api[_ -]?key|password|senha|verification code|c[oó]digo de (?:acesso|verifica[çc][aã]o|seguran[çc]a)))\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{4,}/giu,
      '$1: [REDACTED]',
    );
}
export function modelSafeValue(value: unknown): unknown {
  if (typeof value === 'string') return modelSafeText(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(modelSafeValue);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [key, modelSafeValue(v)]),
    );
  return value;
}
