import { Injectable } from '@nestjs/common';
import { Buffer } from 'node:buffer';
import type { gmail_v1 } from 'googleapis';
import { compile } from 'html-to-text';

// Parses strings only: no browser, scripts, remote images or network access.
const htmlText = compile({
  wordwrap: false,
  limits: { maxInputLength: 500000, maxDepth: 100, maxChildNodes: 10000 },
  selectors: [
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'img', format: 'skip' },
    { selector: 'script', format: 'skip' },
    { selector: 'style', format: 'skip' },
    { selector: 'form', format: 'skip' },
  ],
});

type GmailPart = gmail_v1.Schema$MessagePart;

@Injectable()
export class GmailNormalizerService {
  private header(
    headers: gmail_v1.Schema$MessagePartHeader[] = [],
    name: string,
  ): string | null {
    return (
      headers.find(
        (header) => header.name?.toLowerCase() === name.toLowerCase(),
      )?.value ?? null
    );
  }

  private decode(data?: string | null): string | null {
    if (!data) return null;

    try {
      const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
      return Buffer.from(base64, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }

  private collectParts(
    part: GmailPart | undefined,
    result: {
      plain: string[];
      html: string[];
      hasAttachments: boolean;
    },
  ): void {
    if (!part) return;

    const filename = part.filename ?? '';
    const mimeType = part.mimeType?.toLowerCase() ?? '';
    const headers = part.headers ?? [];

    const disposition =
      this.header(headers, 'Content-Disposition')?.toLowerCase() ?? '';

    const attachment =
      Boolean(filename) || disposition.startsWith('attachment');

    if (attachment) {
      result.hasAttachments = true;
      return;
    }

    const decoded = this.decode(part.body?.data);

    if (decoded) {
      if (mimeType === 'text/plain') {
        result.plain.push(decoded);
      } else if (mimeType === 'text/html') {
        result.html.push(decoded);
      }
    }

    for (const child of part.parts ?? []) {
      this.collectParts(child, result);
    }
  }

  private addresses(value: string | null): string[] {
    if (!value) return [];

    // Mantém o cabeçalho original quando houver nomes,
    // vírgulas entre aspas ou formatos RFC complexos.
    // Um parser RFC será introduzido antes de enviar respostas.
    return [value];
  }

  private from(value: string | null): {
    address: string | null;
    name: string | null;
  } {
    if (!value) {
      return { address: null, name: null };
    }

    const match = value.match(/^(.*?)\s*<([^<>]+)>$/);

    if (match) {
      return {
        name: match[1].trim().replace(/^"|"$/g, '') || null,
        address: match[2].trim(),
      };
    }

    return {
      address: value.trim(),
      name: null,
    };
  }

  private date(value?: string | null): Date | null {
    if (!value) return null;

    const timestamp = Number(value);

    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      return null;
    }

    const date = new Date(timestamp);

    return Number.isNaN(date.getTime()) ? null : date;
  }

  normalize(message: gmail_v1.Schema$Message) {
    if (!message.id || !message.threadId) {
      throw new Error('Gmail message is missing id or threadId');
    }

    const headers = message.payload?.headers ?? [];

    const from = this.from(this.header(headers, 'From'));

    const content = {
      plain: [] as string[],
      html: [] as string[],
      hasAttachments: false,
    };

    this.collectParts(message.payload, content);

    const labelIds = message.labelIds ?? [];
    const internalDate = this.date(message.internalDate);

    const dateHeader = this.header(headers, 'Date');
    const parsedSentDate = dateHeader ? new Date(dateHeader) : null;

    const sentAt =
      parsedSentDate && !Number.isNaN(parsedSentDate.getTime())
        ? parsedSentDate
        : null;

    return {
      gmailMessageId: message.id,
      gmailThreadId: message.threadId,
      internetMessageId: this.header(headers, 'Message-ID'),
      subject: this.header(headers, 'Subject'),
      fromAddress: from.address,
      fromName: from.name,
      toAddresses: this.addresses(this.header(headers, 'To')),
      ccAddresses: this.addresses(this.header(headers, 'Cc')),
      bccAddresses: this.addresses(this.header(headers, 'Bcc')),
      replyToAddress: this.header(headers, 'Reply-To'),
      snippet: message.snippet ?? null,
      bodyText:
        content.plain.join('\n\n') ||
        (content.html.length ? htmlText(content.html.join('\n\n')) : null) ||
        null,
      bodyHtml: content.html.join('\n\n') || null,
      labelIds,
      gmailHistoryId: message.historyId ?? null,
      internalDate,
      sentAt,
      receivedAt: internalDate,
      sizeEstimate: message.sizeEstimate ?? null,
      hasAttachments: content.hasAttachments,
      isUnread: labelIds.includes('UNREAD'),
      isStarred: labelIds.includes('STARRED'),
      isImportant: labelIds.includes('IMPORTANT'),
    };
  }
}
