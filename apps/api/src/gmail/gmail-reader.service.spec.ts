import { NotFoundException } from '@nestjs/common';
import { google } from 'googleapis';
import { GmailReaderService } from './gmail-reader.service';
import { GmailService } from './gmail.service';
import { GmailApiError } from './gmail-api.error';

jest.mock('googleapis', () => ({ google: { gmail: jest.fn() } }));

describe('GmailReaderService', () => {
  const authorization = { getAuthorizedClient: jest.fn() };
  const list = jest.fn(),
    get = jest.fn(),
    history = jest.fn(),
    profile = jest.fn();
  const reader = new GmailReaderService(
    authorization as unknown as GmailService,
  );
  beforeEach(() => {
    jest.resetAllMocks();
    authorization.getAuthorizedClient.mockResolvedValue({});
    (google.gmail as jest.Mock).mockReturnValue({
      users: {
        messages: { list, get },
        history: { list: history },
        getProfile: profile,
      },
    });
  });
  afterEach(() => jest.useRealTimers());

  it('lists all folders with bounded requests and no hidden retries', async () => {
    list.mockResolvedValue({ data: { messages: [{ id: 'm' }] } });
    await reader.listMessages('u', 'a', 1000, 'page');
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        maxResults: 100,
        includeSpamTrash: true,
        pageToken: 'page',
      }),
      { timeout: 15000, retry: false },
    );
  });
  it('distinguishes deleted messages', async () => {
    get.mockRejectedValue({ response: { status: 404 } });
    await expect(reader.getRawMessage('u', 'a', 'm')).rejects.toMatchObject({
      kind: 'MESSAGE_NOT_FOUND',
    });
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('distinguishes an expired history cursor', async () => {
    history.mockRejectedValue({ code: 404 });
    await expect(reader.listHistory('u', 'a', '1')).rejects.toMatchObject({
      kind: 'CURSOR_EXPIRED',
    });
  });
  it('does not reinterpret backend authorization failures as deleted messages', async () => {
    authorization.getAuthorizedClient.mockRejectedValue(
      new NotFoundException(),
    );
    await expect(reader.getRawMessage('u', 'a', 'm')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(get).not.toHaveBeenCalled();
  });
  it('retries transient errors with bounded backoff', async () => {
    jest.useFakeTimers();
    get
      .mockRejectedValueOnce({ code: 503 })
      .mockResolvedValueOnce({ data: { id: 'm' } });
    const promise = reader.getRawMessage('u', 'a', 'm');
    await jest.runAllTimersAsync();
    expect(await promise).toEqual({ id: 'm' });
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('stops after three attempts', async () => {
    jest.useFakeTimers();
    get.mockRejectedValue({ code: 429 });
    const promise = reader
      .getRawMessage('u', 'a', 'm')
      .catch((error: unknown) => error);
    await jest.runAllTimersAsync();
    expect(await promise).toBeInstanceOf(GmailApiError);
    expect(get).toHaveBeenCalledTimes(3);
  });
  it('defers long Retry-After to the durable worker', async () => {
    get.mockRejectedValue({
      response: { status: 429, headers: { 'retry-after': '120' } },
    });
    await expect(reader.getRawMessage('u', 'a', 'm')).rejects.toMatchObject({
      retryAfterMs: 120000,
    });
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('never retries permission errors', async () => {
    get.mockRejectedValue({ code: 403 });
    await expect(reader.getRawMessage('u', 'a', 'm')).rejects.toMatchObject({
      kind: 'AUTHORIZATION',
    });
    expect(get).toHaveBeenCalledTimes(1);
  });
});
