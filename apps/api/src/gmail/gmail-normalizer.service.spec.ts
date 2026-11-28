import { GmailNormalizerService } from './gmail-normalizer.service';
import type { gmail_v1 } from 'googleapis';

describe('GmailNormalizerService', () => {
  let service: GmailNormalizerService;

  const encode = (value: string): string =>
    Buffer.from(value, 'utf8').toString('base64url');

  const makeMessage = (
    overrides: Partial<gmail_v1.Schema$Message> = {},
  ): gmail_v1.Schema$Message => ({
    id: 'message-123',
    threadId: 'thread-456',
    historyId: '789',
    snippet: 'Mensagem de teste',
    internalDate: '1763500000000',
    sizeEstimate: 1024,
    labelIds: ['INBOX', 'UNREAD'],
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'Subject', value: 'Assunto de teste' },
        {
          name: 'From',
          value: 'João Silva <joao@example.com>',
        },
        { name: 'To', value: 'maria@example.com' },
        {
          name: 'Date',
          value: 'Tue, 18 Nov 2025 12:00:00 +0000',
        },
        {
          name: 'Message-ID',
          value: '<abc@example.com>',
        },
      ],
      body: {
        data: encode('Olá, esta é uma mensagem.'),
      },
    },
    ...overrides,
  });

  beforeEach(() => {
    service = new GmailNormalizerService();
  });

  it('extracts deadlines from HTML-only mail without scripts, tracking URLs or images', () => {
    const html =
      '<style>.x{color:red}</style><script>stealSecrets()</script><p>Pagamento &amp; prazo</p><table><tr><td>Vencimento:</td><td>30/11/2026</td></tr></table><a href="https://example.test/private?token=secret">Detalhes</a><img src="https://example.test/tracker">';
    const result = service.normalize(
      makeMessage({
        payload: { mimeType: 'text/html', body: { data: encode(html) } },
      }),
    );
    expect(result.bodyText).toContain('30/11/2026');
    expect(result.bodyText).toContain('Pagamento & prazo');
    expect(result.bodyText).not.toMatch(
      /stealSecrets|color:red|token=secret|tracker/,
    );
    expect(result.bodyHtml).toBe(html);
  });

  it('normaliza uma mensagem de texto simples', () => {
    const result = service.normalize(makeMessage());

    expect(result.gmailMessageId).toBe('message-123');
    expect(result.gmailThreadId).toBe('thread-456');
    expect(result.subject).toBe('Assunto de teste');
    expect(result.fromAddress).toBe('joao@example.com');
    expect(result.fromName).toBe('João Silva');
    expect(result.bodyText).toBe('Olá, esta é uma mensagem.');
    expect(result.internetMessageId).toBe('<abc@example.com>');
  });

  it('identifica mensagens não lidas', () => {
    const result = service.normalize(makeMessage());

    expect(result.isUnread).toBe(true);
    expect(result.isStarred).toBe(false);
    expect(result.isImportant).toBe(false);
  });

  it('identifica mensagens lidas e favoritas', () => {
    const result = service.normalize(
      makeMessage({
        labelIds: ['INBOX', 'STARRED', 'IMPORTANT'],
      }),
    );

    expect(result.isUnread).toBe(false);
    expect(result.isStarred).toBe(true);
    expect(result.isImportant).toBe(true);
  });

  it('extrai texto e HTML de mensagem multipart', () => {
    const result = service.normalize(
      makeMessage({
        payload: {
          mimeType: 'multipart/alternative',
          headers: [{ name: 'Subject', value: 'Multipart' }],
          parts: [
            {
              mimeType: 'text/plain',
              body: {
                data: encode('Versão texto'),
              },
            },
            {
              mimeType: 'text/html',
              body: {
                data: encode('<p>Versão HTML</p>'),
              },
            },
          ],
        },
      }),
    );

    expect(result.bodyText).toBe('Versão texto');
    expect(result.bodyHtml).toBe('<p>Versão HTML</p>');
  });

  it('detecta anexos sem baixar seu conteúdo', () => {
    const result = service.normalize(
      makeMessage({
        payload: {
          mimeType: 'multipart/mixed',
          parts: [
            {
              mimeType: 'text/plain',
              body: {
                data: encode('Mensagem com anexo'),
              },
            },
            {
              mimeType: 'application/pdf',
              filename: 'documento.pdf',
              body: {
                attachmentId: 'attachment-123',
                size: 2048,
              },
            },
          ],
        },
      }),
    );

    expect(result.hasAttachments).toBe(true);
    expect(result.bodyText).toBe('Mensagem com anexo');
  });

  it('suporta mensagens sem assunto ou remetente', () => {
    const result = service.normalize(
      makeMessage({
        payload: {
          mimeType: 'text/plain',
          headers: [],
        },
      }),
    );

    expect(result.subject).toBeNull();
    expect(result.fromAddress).toBeNull();
    expect(result.fromName).toBeNull();
  });

  it('retorna datas válidas', () => {
    const result = service.normalize(makeMessage());

    expect(result.internalDate).toBeInstanceOf(Date);
    expect(result.receivedAt).toBeInstanceOf(Date);
    expect(result.sentAt).toBeInstanceOf(Date);
  });

  it('trata datas internas inválidas', () => {
    const result = service.normalize(
      makeMessage({
        internalDate: 'invalid-date',
      }),
    );

    expect(result.internalDate).toBeNull();
    expect(result.receivedAt).toBeNull();
  });

  it('rejeita mensagens sem ID', () => {
    expect(() => service.normalize(makeMessage({ id: null }))).toThrow(
      'Gmail message is missing id or threadId',
    );
  });

  it('rejeita mensagens sem threadId', () => {
    expect(() => service.normalize(makeMessage({ threadId: null }))).toThrow(
      'Gmail message is missing id or threadId',
    );
  });
});
