
import {
  BadGatewayException,
  Injectable,
} from '@nestjs/common';

import { google } from 'googleapis';

import { GmailService } from './gmail.service';

@Injectable()
export class GmailReaderService {
  constructor(
    private readonly gmailService: GmailService,
  ) {}

  async listMessages(
    userId: string,
    accountId: string,
    maxResults = 10,
    pageToken?: string,
  ) {
    const oauth =
      await this.gmailService.getAuthorizedClient(
        userId,
        accountId,
      );

    const gmail = google.gmail({
      version: 'v1',
      auth: oauth,
    });

    try {
      const response = await gmail.users.messages.list({
        userId: 'me',
        maxResults: Math.min(
          Math.max(maxResults, 1),
          100,
        ),
        pageToken,
      });

      return {
        messages: response.data.messages ?? [],
        nextPageToken:
          response.data.nextPageToken ?? null,
        resultSizeEstimate:
          response.data.resultSizeEstimate ?? 0,
      };
    } catch {
      throw new BadGatewayException(
        'Unable to list Gmail messages',
      );
    }
  }

  async getRawMessage(
    userId: string,
    accountId: string,
    messageId: string,
  ) {
    const oauth =
      await this.gmailService.getAuthorizedClient(
        userId,
        accountId,
      );

    const gmail = google.gmail({
      version: 'v1',
      auth: oauth,
    });

    try {
      const response = await gmail.users.messages.get({
        userId: 'me',
        id: messageId,
        format: 'full',
      });

      return response.data;
    } catch {
      throw new BadGatewayException(
        'Unable to retrieve Gmail message',
      );
    }
  }

  async getMessage(
    userId: string,
    accountId: string,
    messageId: string,
  ) {
    const message = await this.getRawMessage(
      userId,
      accountId,
      messageId,
    );

    const headers = message.payload?.headers ?? [];

    const getHeader = (
      name: string,
    ): string | null => {
      const header = headers.find(
        (item) =>
          item.name?.toLowerCase() ===
          name.toLowerCase(),
      );

      return header?.value ?? null;
    };

    return {
      id: message.id,
      threadId: message.threadId,
      historyId: message.historyId,
      snippet: message.snippet,
      labelIds: message.labelIds ?? [],
      internalDate: message.internalDate,
      sizeEstimate: message.sizeEstimate,
      subject: getHeader('Subject'),
      from: getHeader('From'),
      to: getHeader('To'),
      date: getHeader('Date'),
      payload: message.payload,
    };
  }

  // ====================================================
  // GMAIL HISTORY API
  // ====================================================

  async getMailboxProfile(
    userId: string,
    accountId: string,
  ) {
    const oauth =
      await this.gmailService.getAuthorizedClient(
        userId,
        accountId,
      );

    const gmail = google.gmail({
      version: 'v1',
      auth: oauth,
    });

    try {
      const response = await gmail.users.getProfile({
        userId: 'me',
      });

      return {
        emailAddress:
          response.data.emailAddress ?? null,
        messagesTotal:
          response.data.messagesTotal ?? 0,
        threadsTotal:
          response.data.threadsTotal ?? 0,
        historyId:
          response.data.historyId ?? null,
      };
    } catch {
      throw new BadGatewayException(
        'Unable to retrieve Gmail mailbox profile',
      );
    }
  }

  async listHistory(
    userId: string,
    accountId: string,
    startHistoryId: string,
    pageToken?: string,
  ) {
    const oauth =
      await this.gmailService.getAuthorizedClient(
        userId,
        accountId,
      );

    const gmail = google.gmail({
      version: 'v1',
      auth: oauth,
    });

    try {
      const response = await gmail.users.history.list({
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
      });

      return {
        history: response.data.history ?? [],
        nextPageToken:
          response.data.nextPageToken ?? null,
        historyId:
          response.data.historyId ?? null,
      };
    } catch (error: unknown) {
      const status =
        typeof error === 'object' &&
        error !== null &&
        'code' in error
          ? Number(error.code)
          : null;

      if (status === 404) {
        return {
          history: [],
          nextPageToken: null,
          historyId: null,
          cursorExpired: true as const,
        };
      }

      throw new BadGatewayException(
        'Unable to retrieve Gmail history',
      );
    }
  }
}
