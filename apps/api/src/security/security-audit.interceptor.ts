import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import { defer, firstValueFrom, Observable } from 'rxjs';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { requestContext } from './request-context';
@Injectable()
export class SecurityAuditInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context
        .switchToHttp()
        .getRequest<Request & { user?: { id: string } }>(),
      res = context.switchToHttp().getResponse<Response>();
    const route = (req.route as { path: string }).path;
    if (
      ['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      !/\/(connect|callback)$/.test(route)
    )
      return next.handle();
    return defer(async () => {
      const id = randomUUID(),
        requestId = requestContext.getStore()?.requestId ?? randomUUID();
      try {
        await this.prisma
          .$executeRaw`INSERT INTO "SecurityAudit" (id,"userId","requestId",route,method) VALUES (${id},${req.user?.id ?? null},${requestId},${route},${req.method})`;
      } catch {
        throw new ServiceUnavailableException('Security audit unavailable');
      }
      let status = 'FAILED',
        httpStatus = 500;
      try {
        const result: unknown = await firstValueFrom(next.handle());
        status = 'COMPLETED';
        httpStatus = res.statusCode;
        return result;
      } catch (error) {
        const code = (error as { getStatus?: () => number }).getStatus?.();
        if (typeof code === 'number') httpStatus = code;
        throw error;
      } finally {
        try {
          await this.prisma
            .$executeRaw`UPDATE "SecurityAudit" SET status=${status},"httpStatus"=${httpStatus},"completedAt"=CURRENT_TIMESTAMP WHERE id=${id}`;
        } catch {
          try {
            process.stderr.write(
              JSON.stringify({ event: 'audit.finish_failed', requestId }) +
                '\n',
            );
          } catch {
            /* The durable STARTED row remains unresolved. */
          }
        }
      }
    });
  }
}
