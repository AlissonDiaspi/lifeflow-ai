import { Injectable, HttpException, ConflictException } from '@nestjs/common';
import { google, type calendar_v3 } from 'googleapis';
import { CalendarOAuth } from './calendar-oauth.service';
export type GoogleEvent = calendar_v3.Schema$Event;
export class CalendarFailure extends HttpException {
  constructor(
    readonly code: string,
    readonly providerStatus: number,
    readonly retryable: boolean,
    readonly retryAfterMs = 0,
  ) {
    super(
      { code, retryable },
      providerStatus === 412
        ? 409
        : providerStatus === 404
          ? 404
          : providerStatus === 429
            ? 429
            : 503,
    );
  }
}
export function calendarFailure(error: unknown) {
  if (error instanceof CalendarFailure) return error;
  if (error instanceof ConflictException)
    return new CalendarFailure('CALENDAR_RECONNECT_REQUIRED', 401, false);
  const e = error as {
    code?: unknown;
    response?: {
      status?: number;
      headers?: Record<string, string>;
      data?: { error?: { errors?: { reason?: string }[] } };
    };
  };
  const status =
      typeof e?.code === 'number' ? e.code : (e?.response?.status ?? 0),
    reason = e?.response?.data?.error?.errors?.[0]?.reason;
  const rawDelay = Number(e?.response?.headers?.['retry-after'] ?? 0),
    delay = Number.isFinite(rawDelay) ? Math.max(0, rawDelay * 1000) : 0;
  if (status === 410)
    return new CalendarFailure('CALENDAR_SYNC_TOKEN_EXPIRED', 410, false);
  if (status === 412)
    return new CalendarFailure('CALENDAR_EVENT_CHANGED', 412, false);
  if (status === 409)
    return new CalendarFailure('CALENDAR_EVENT_ID_EXISTS', 409, false);
  if (status === 404)
    return new CalendarFailure('CALENDAR_NOT_FOUND', 404, false);
  if (
    status === 429 ||
    ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded'].includes(
      reason ?? '',
    )
  )
    return new CalendarFailure(
      'CALENDAR_RATE_LIMIT',
      429,
      true,
      Math.max(delay, 30000),
    );
  if (
    status === 403 &&
    ['accessNotConfigured', 'serviceDisabled'].includes(reason ?? '')
  )
    return new CalendarFailure('CALENDAR_API_DISABLED', 403, false);
  if (status === 401 || status === 403)
    return new CalendarFailure('CALENDAR_PERMISSION_REQUIRED', status, false);
  if (status >= 400 && status < 500)
    return new CalendarFailure('CALENDAR_INVALID_REQUEST', status, false);
  return new CalendarFailure(
    'CALENDAR_PROVIDER_UNAVAILABLE',
    status,
    true,
    Math.max(delay, 2000),
  );
}
@Injectable()
export class CalendarProvider {
  constructor(private readonly oauth: CalendarOAuth) {}
  private async api(userId: string, accountId: string) {
    return google.calendar({
      version: 'v3',
      auth: await this.oauth.authorized(userId, accountId),
    });
  }
  private async safe<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      throw calendarFailure(error);
    }
  }
  calendars(userId: string, accountId: string, pageToken?: string) {
    return this.safe(async () => {
      const api = await this.api(userId, accountId);
      return (
        await api.calendarList.list(
          { maxResults: 250, showDeleted: false, pageToken },
          { timeout: 8000, retry: false },
        )
      ).data;
    });
  }
  events(
    userId: string,
    accountId: string,
    calendarId: string,
    options: Pick<
      calendar_v3.Params$Resource$Events$List,
      | 'pageToken'
      | 'syncToken'
      | 'singleEvents'
      | 'timeMin'
      | 'timeMax'
      | 'showDeleted'
    >,
  ) {
    return this.safe(async () => {
      const api = await this.api(userId, accountId);
      return (
        await api.events.list(
          { calendarId, maxResults: 1000, ...options },
          { timeout: 8000, retry: false },
        )
      ).data;
    });
  }
  get(userId: string, accountId: string, calendarId: string, eventId: string) {
    return this.safe(async () => {
      const api = await this.api(userId, accountId);
      return (
        await api.events.get(
          { calendarId, eventId },
          { timeout: 8000, retry: false },
        )
      ).data;
    });
  }
  insert(
    userId: string,
    accountId: string,
    calendarId: string,
    body: GoogleEvent,
  ) {
    return this.safe(async () => {
      const api = await this.api(userId, accountId);
      return (
        await api.events.insert(
          { calendarId, requestBody: body, sendUpdates: 'none' },
          { timeout: 5000, retry: false },
        )
      ).data;
    });
  }
  patch(
    userId: string,
    accountId: string,
    calendarId: string,
    eventId: string,
    etag: string,
    body: GoogleEvent,
  ) {
    return this.safe(async () => {
      const api = await this.api(userId, accountId);
      return (
        await api.events.patch(
          { calendarId, eventId, requestBody: body, sendUpdates: 'none' },
          { headers: { 'If-Match': etag }, timeout: 5000, retry: false },
        )
      ).data;
    });
  }
  remove(
    userId: string,
    accountId: string,
    calendarId: string,
    eventId: string,
    etag: string,
  ) {
    return this.safe(async () => {
      const api = await this.api(userId, accountId);
      await api.events.delete(
        { calendarId, eventId, sendUpdates: 'none' },
        { headers: { 'If-Match': etag }, timeout: 5000, retry: false },
      );
    });
  }
}
