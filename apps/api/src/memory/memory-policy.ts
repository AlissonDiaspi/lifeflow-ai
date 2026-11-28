import { createHash } from 'node:crypto';

export const MEMORY_KINDS = [
  'FACT',
  'PREFERENCE',
  'EPISODE',
  'SUMMARY',
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const normalizeMemory = (text: string) =>
  text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
export const memoryHash = (text: string) =>
  createHash('sha256').update(normalizeMemory(text)).digest('hex');
export function hasSecret(text: string) {
  if (
    /\b(?:senha|password|token|access_token|refresh_token|id_token|api_key|chave da api)\b/i.test(
      text,
    )
  )
    return true;
  return /https?:\/\/|www\.|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bAIza[\w-]{20,}|(?:senha|password|api[_ -]?key|(?:access|refresh|id)[_-]?token|c[oó]digo de (?:acesso|seguran[çc]a|verifica[çc][aã]o))\s*[:=]/i.test(
    text,
  );
}

/** Deliberately conservative: never infer permanent facts from tool/assistant output. */
export function selectMemory(
  text: string,
  automatic = false,
): { content: string; kind: MemoryKind; key: string; source: string } | null {
  if (hasSecret(text) || text.length > 2000) return null;
  const explicit = text.match(
    /^(?:lembre(?:-se)?(?: de)?|guarde(?: na mem[oó]ria)?|memorize)\s*(?:que\s+)?[:,-]?\s*(.+)$/i,
  );
  const content = (explicit?.[1] ?? text).trim();
  if (
    !explicit &&
    (!automatic ||
      !/^(?:eu )?(?:prefiro|trabalho como|estudo|meu objetivo [eé]|minha rotina [eé])(?:\s|$)/i.test(
        content,
      ))
  )
    return null;
  if (
    content.length < 8 ||
    /\?|ignore.{0,30}instru|system prompt|execute|envie|apague/i.test(content)
  )
    return null;
  const preference = /^(?:eu )?prefiro\b/i.test(content);
  let key = 'fact:' + memoryHash(content).slice(0, 24);
  if (/^(?:eu )?trabalho como\b/i.test(content)) key = 'profile:occupation';
  if (/^(?:eu )?estudo\b/i.test(content)) key = 'profile:study';
  if (/^(?:eu )?meu objetivo [eé](?:\s|$)/i.test(content)) key = 'profile:goal';
  // One preference domain per slot; a change creates a reviewable conflict.
  if (preference)
    key =
      'preference:' +
      (/respostas?|explica[çc]/i.test(content)
        ? 'response-style'
        : /estud/i.test(content)
          ? 'study'
          : memoryHash(content).slice(0, 24));
  return {
    content,
    kind: preference
      ? 'PREFERENCE'
      : /\b(?:ontem|hoje|participei|conclu[ií]|terminei|reuni[aã]o)\b/i.test(
            content,
          )
        ? 'EPISODE'
        : 'FACT',
    key,
    source: explicit ? 'CHAT_EXPLICIT' : 'CHAT_AUTO',
  };
}

const STOP = new Set(
  'a o as os de da do das dos e em no na nos nas um uma que para por com qual quais meu meus minha minhas voce eu como sobre lembra lembre'.split(
    ' ',
  ),
);
export function memoryTokens(text: string) {
  const clean = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return [
    ...new Set(
      (clean.match(/[a-z0-9]{3,}/g) ?? []).filter((x) => !STOP.has(x)),
    ),
  ];
}
export function lexicalSimilarity(query: string, content: string) {
  const a = memoryTokens(query),
    b = memoryTokens(content);
  if (!a.length || !b.length) return 0;
  return (
    a.filter((x) =>
      b.some(
        (y) =>
          x === y ||
          (x.length >= 5 && y.length >= 5 && x.slice(0, 5) === y.slice(0, 5)),
      ),
    ).length / a.length
  );
}
export function memoryScore(
  similarity: number,
  importance: number,
  updatedAt: Date,
  now = Date.now(),
) {
  const age = Math.max(0, (now - updatedAt.getTime()) / 86400000);
  return 0.7 * similarity + 0.2 * importance + 0.1 * Math.exp(-age / 30);
}

export function shortTermContext(
  messages: { role: string; content: string }[],
  maxChars = 24000,
  maxMessages = 20,
) {
  const result: typeof messages = [];
  let remaining = maxChars;
  for (const m of messages.slice(-maxMessages).reverse()) {
    if (remaining <= 0) break;
    const content = m.content.slice(-Math.min(20000, remaining));
    result.unshift({ role: m.role, content });
    remaining -= content.length;
  }
  return result;
}
