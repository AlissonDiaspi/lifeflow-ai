import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
import type { ProgressObserver } from './chat-executions.service';
export class AgentStreamFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export async function readAgentStream(
  stream: Readable,
  progress: ProgressObserver,
) {
  const decoder = new StringDecoder('utf8');
  let pending = '',
    bytes = 0,
    final: unknown;
  for await (const raw of stream) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
    bytes += chunk.length;
    if (bytes > 512000) throw new Error('Agent stream exceeds budget');
    pending += decoder.write(chunk);
    if (pending.length > 256000) throw new Error('Agent event exceeds budget');
    let end: number;
    while ((end = pending.indexOf('\n\n')) >= 0) {
      const frame = pending.slice(0, end);
      pending = pending.slice(end + 2);
      const line = frame.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      const value = JSON.parse(line.slice(6)) as {
        type: string;
        data?: unknown;
        code?: string;
      };
      if (
        value.type === 'progress' &&
        value.data &&
        typeof value.data === 'object'
      )
        progress(value.data as Record<string, unknown>);
      else if (value.type === 'result') {
        if (final !== undefined) throw new Error('Duplicate final result');
        final = value.data;
      } else if (value.type === 'error')
        throw new AgentStreamFailure(
          typeof value.code === 'string' && /^[A-Z_]{1,64}$/.test(value.code)
            ? value.code
            : 'AGENT_EXECUTION_FAILED',
        );
    }
  }
  if (!final) throw new Error('Agent stream ended without a final result');
  return final;
}
