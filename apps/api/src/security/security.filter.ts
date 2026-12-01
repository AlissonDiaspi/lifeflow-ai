import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Response } from 'express';
import { requestContext } from './request-context';
@Catch()
export class SecurityFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return response.end();
    const parser = error as { type?: string };
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : parser?.type === 'entity.too.large'
          ? 413
          : parser?.type === 'entity.parse.failed'
            ? 400
            : 500;
    const body = error instanceof HttpException ? error.getResponse() : null;
    const coded =
      body &&
      typeof body === 'object' &&
      'code' in body &&
      typeof body.code === 'string' &&
      /^[A-Z_]{1,60}$/.test(body.code)
        ? (body as Record<string, unknown>)
        : null;
    const detail = coded
      ? Object.fromEntries(
          Object.entries(coded).filter(
            ([k, v]) =>
              ['code', 'retryable', 'providerStatus', 'requestId'].includes(
                k,
              ) &&
              (typeof v === 'string' ||
                typeof v === 'boolean' ||
                typeof v === 'number' ||
                v === null),
          ),
        )
      : status < 500 && body
        ? typeof body === 'string'
          ? { message: body }
          : body
        : {
            code:
              status === 500
                ? 'INTERNAL_ERROR'
                : status === 413
                  ? 'BODY_TOO_LARGE'
                  : 'SERVICE_UNAVAILABLE',
          };
    response
      .status(status)
      .json({ ...detail, requestId: requestContext.getStore()?.requestId });
  }
}
