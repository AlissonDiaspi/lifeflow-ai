import { documentUpload, MAX_DOCUMENT_BYTES } from './documents-storage';
import { documentChunks } from './documents.service';
export function textUpload(
  text: string,
  name = 'document.txt',
): Express.Multer.File {
  return {
    originalname: name,
    mimetype: name.endsWith('.md') ? 'text/markdown' : 'text/plain',
    buffer: Buffer.from(text),
    size: Buffer.byteLength(text),
  } as Express.Multer.File;
}
describe('Document upload and chunk policy', () => {
  it('validates a UTF-8 file and keeps client names out of storage paths', () => {
    const value = documentUpload(
      textUpload('Documento com obrigação de entrega', '../../note.txt'),
    );
    expect(value.filename).toBe('.._.._note.txt');
    expect(value.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(value).not.toHaveProperty('storageKey');
  });
  it.each(['executable.exe', 'document.docm', 'page.html', 'archive.zip'])(
    'rejects an unsupported filename %s',
    (name) =>
      expect(() => documentUpload(textUpload('some content', name))).toThrow(),
  );
  it('rejects empty files, oversize, binary content, invalid UTF-8 and mismatched signatures', () => {
    expect(() => documentUpload(textUpload(''))).toThrow();
    expect(() =>
      documentUpload({
        ...textUpload('x'),
        buffer: Buffer.alloc(MAX_DOCUMENT_BYTES + 1),
      }),
    ).toThrow();
    expect(() => documentUpload(textUpload('a\0b'))).toThrow();
    expect(() =>
      documentUpload({ ...textUpload('x'), buffer: Buffer.from([0xff, 0xfe]) }),
    ).toThrow();
    expect(() =>
      documentUpload({
        ...textUpload('not a PDF', 'file.pdf'),
        mimetype: 'application/pdf',
      }),
    ).toThrow();
  });
  it('creates bounded overlapping chunks with page provenance and redacts model secrets', () => {
    const chunks = documentChunks([
      {
        location: 'page:2',
        text:
          'x'.repeat(1400) +
          ' https://example.test/private?token=secret senha=secret123',
      },
    ]);
    expect(chunks).toHaveLength(2);
    expect(
      chunks.every((c) => c.location === 'page:2' && c.text.length <= 1200),
    ).toBe(true);
    expect(chunks.map((c) => c.text).join('')).not.toContain('secret');
    expect(chunks[0].text.slice(-200)).toBe(chunks[1].text.slice(0, 200));
  });
  it('keeps coverage for long paragraphs and rejects unbounded chunk counts', () => {
    expect(
      documentChunks([{ location: 'paragraph:1', text: 'x'.repeat(150000) }]),
    ).toHaveLength(150);
    expect(() =>
      documentChunks(
        Array.from({ length: 257 }, (_, i) => ({
          location: 'paragraph:' + i,
          text: 'one',
        })),
      ),
    ).toThrow();
  });
});
