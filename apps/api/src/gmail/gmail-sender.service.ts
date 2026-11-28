import { Injectable } from '@nestjs/common';
import { google } from 'googleapis';
import { GmailService } from './gmail.service';

export function buildReplyMime(input: {
  from: string;
  to: string;
  subject: string;
  body: string;
  messageId: string;
  inReplyTo?: string;
}) {
  if (
    [
      input.from,
      input.to,
      input.subject,
      input.messageId,
      input.inReplyTo ?? '',
    ].some((x) => /[\r\n]/.test(x))
  )
    throw new Error('Invalid mail headers');
  if (
    !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(input.from) ||
    !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(input.to)
  )
    throw new Error('Invalid mail addresses');
  const words: string[] = [];
  let part = '';
  for (const ch of input.subject) {
    if (Buffer.byteLength(part + ch, 'utf8') > 30) {
      words.push('=?UTF-8?B?' + Buffer.from(part).toString('base64') + '?=');
      part = '';
    }
    part += ch;
  }
  if (part)
    words.push('=?UTF-8?B?' + Buffer.from(part).toString('base64') + '?=');
  const encodedBody =
    Buffer.from(input.body.replace(/\r?\n/g, '\r\n'), 'utf8')
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '';
  return [
    'From: ' + input.from,
    'To: ' + input.to,
    'Subject: ' + words.join('\r\n '),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: ' + input.messageId,
    ...(input.inReplyTo && /^<[^<>\s]+@[^<>\s]+>$/.test(input.inReplyTo)
      ? ['In-Reply-To: ' + input.inReplyTo, 'References: ' + input.inReplyTo]
      : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodedBody,
  ].join('\r\n');
}
@Injectable()
export class GmailSenderService {
  constructor(private readonly gmail: GmailService) {}
  async findSent(userId: string, accountId: string, messageId: string) {
    const auth = await this.gmail.getAuthorizedClient(userId, accountId);
    const response = await google
      .gmail({ version: 'v1', auth })
      .users.messages.list(
        {
          userId: 'me',
          labelIds: ['SENT'],
          q: 'rfc822msgid:' + messageId,
          maxResults: 2,
        },
        { timeout: 15000, retry: false },
      );
    return response.data.messages?.length === 1
      ? (response.data.messages[0].id ?? null)
      : null;
  }
  async send(
    userId: string,
    accountId: string,
    raw: string,
    threadId?: string,
  ) {
    const auth = await this.gmail.getAuthorizedClient(userId, accountId);
    const response = await google
      .gmail({ version: 'v1', auth })
      .users.messages.send(
        {
          userId: 'me',
          requestBody: {
            raw: Buffer.from(raw).toString('base64url'),
            ...(threadId ? { threadId } : {}),
          },
        },
        { timeout: 15000, retry: false },
      );
    if (!response.data.id) throw new Error('Missing sent message identity');
    return response.data.id;
  }
}
