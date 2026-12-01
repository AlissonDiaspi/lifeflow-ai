export type StreamEvent = { event: string; data: unknown };
// Handles chunk boundaries, CRLF, comments and multiline data without replaying a request.
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  consume: (event: StreamEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  const drain = () => {
    let boundary: number;
    while ((boundary = pending.indexOf('\n\n')) >= 0) {
      const block = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (data.length) consume({ event, data: JSON.parse(data.join('\n')) });
    }
  };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      pending = pending.replace(/\r\n/g, '\n');
      if (pending.length > 2 * 1024 * 1024)
        throw new Error('Resposta excede o limite. Consulte o histórico.');
      drain();
    }
    pending += decoder.decode();
    pending = pending.replace(/\r\n/g, '\n');
    drain();
  } finally {
    reader.releaseLock();
  }
}
