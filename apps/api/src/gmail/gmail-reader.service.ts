import { Injectable } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { google, type gmail_v1 } from 'googleapis';
import { GmailService } from './gmail.service';
import { classifyGmailError, type GmailOperation } from './gmail-api.error';

@Injectable()
export class GmailReaderService {
  constructor(private readonly gmailService: GmailService) {}

  private async request<T>(
    userId: string,
    accountId: string,
    operation: GmailOperation,
    call: (gmail: gmail_v1.Gmail) => Promise<{ data: T }>,
    hasPageToken = false,
  ): Promise<T> {
    const oauth = await this.gmailService.getAuthorizedClient(
      userId,
      accountId,
    );
    const gmail = google.gmail({ version: 'v1', auth: oauth });
    for (let attempt = 0; ; attempt++) {
      try {
        return (await call(gmail)).data;
      } catch (cause: unknown) {
        const error = classifyGmailError(cause, operation, hasPageToken);
        if (!error.retryable || attempt >= 2) throw error;
        const wait = Math.max(
          error.retryAfterMs,
          1000 * 2 ** attempt + Math.floor(Math.random() * 1000),
        );
        if (wait > 10_000) throw error;
        await delay(wait);
      }
    }
  }

  async listMessages(
    userId: string,
    accountId: string,
    maxResults = 10,
    pageToken?: string,
    query?: string,
  ) {
    const data = await this.request(
      userId,
      accountId,
      'messages',
      (gmail) =>
        gmail.users.messages.list(
          {
            userId: 'me',
            maxResults: Math.min(Math.max(maxResults, 1), 100),
            pageToken,
            q: query,
            includeSpamTrash: true,
          },
          { timeout: 15_000, retry: false },
        ),
      Boolean(pageToken),
    );
    return {
      messages: data.messages ?? [],
      nextPageToken: data.nextPageToken ?? null,
      resultSizeEstimate: data.resultSizeEstimate ?? 0,
    };
  }

  async getRawMessage(userId: string, accountId: string, messageId: string) {
    return this.request(userId, accountId, 'message', (gmail) =>
      gmail.users.messages.get(
        {
          userId: 'me',
          id: messageId,
          format: 'full',
        },
        { timeout: 15_000, retry: false },
      ),
    );
  }

  async getMessage(userId: string, accountId: string, messageId: string) {
    const message = await this.getRawMessage(userId, accountId, messageId);
    const header = (name: string) =>
      message.payload?.headers?.find(
        (item) => item.name?.toLowerCase() === name.toLowerCase(),
      )?.value ?? null;
    return {
      id: message.id,
      threadId: message.threadId,
      historyId: message.historyId,
      snippet: message.snippet,
      labelIds: message.labelIds ?? [],
      internalDate: message.internalDate,
      sizeEstimate: message.sizeEstimate,
      subject: header('Subject'),
      from: header('From'),
      to: header('To'),
      date: header('Date'),
      payload: message.payload,
    };
  }

  async getMailboxProfile(userId: string, accountId: string) {
    const data = await this.request(userId, accountId, 'profile', (gmail) =>
      gmail.users.getProfile(
        { userId: 'me' },
        { timeout: 15_000, retry: false },
      ),
    );
    return {
      emailAddress: data.emailAddress ?? null,
      messagesTotal: data.messagesTotal ?? 0,
      threadsTotal: data.threadsTotal ?? 0,
      historyId: data.historyId ?? null,
    };
  }

  async listHistory(
    userId: string,
    accountId: string,
    startHistoryId: string,
    pageToken?: string,
  ) {
    const data = await this.request(
      userId,
      accountId,
      'history',
      (gmail) =>
        gmail.users.history.list(
          {
            userId: 'me',
            startHistoryId,
            pageToken,
            maxResults: 100,
            historyTypes: [
              'messageAdded',
              'messageDeleted',
              'labelAdded',
              'labelRemoved',
            ],
          },
          { timeout: 15_000, retry: false },
        ),
      Boolean(pageToken),
    );
    return {
      history: data.history ?? [],
      nextPageToken: data.nextPageToken ?? null,
      historyId: data.historyId ?? null,
    };
  }
}
