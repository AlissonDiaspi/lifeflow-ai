import test from 'node:test';
import assert from 'node:assert/strict';
import { readEvents, type StreamEvent } from '../src/lib/sse';
test('SSE preserves UTF-8 and event boundaries across single-byte chunks and heartbeat frames', async () => {
  const raw =
    ': heartbeat\r\n\r\nevent: progress\r\ndata: {"event":"início"}\r\n\r\nevent: result\r\ndata: {"reply":"ação concluída"}\r\n\r\n';
  const bytes = new TextEncoder().encode(raw);
  let i = 0;
  const events: StreamEvent[] = [];
  await readEvents(
    new ReadableStream({
      pull(c) {
        if (i === bytes.length) c.close();
        else c.enqueue(bytes.slice(i, i++ + 1));
      },
    }),
    (e) => events.push(e),
  );
  assert.deepEqual(events, [
    { event: 'progress', data: { event: 'início' } },
    { event: 'result', data: { reply: 'ação concluída' } },
  ]);
});
test('SSE surfaces a broken frame and never invents a completed result', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('event: result\ndata: {broken}\n\n'));
      c.close();
    },
  });
  const events: StreamEvent[] = [];
  await assert.rejects(readEvents(stream, (e) => events.push(e)));
  assert.deepEqual(events, []);
});
test('SSE rejects unbounded unterminated frames', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(2 * 1024 * 1024 + 1));
      c.close();
    },
  });
  await assert.rejects(
    readEvents(stream, () => {}),
    /limite/,
  );
});
