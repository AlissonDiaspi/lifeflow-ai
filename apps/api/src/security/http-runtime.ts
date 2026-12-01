import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { contextFor, requestContext } from './request-context';
export class HttpMeasurements {
  active = 0;
  uploads = 0;
  rejected = 0;
  private readonly rows = new Map<
    string,
    {
      count: number;
      errors: number;
      durationMs: number;
      buckets: number[];
      statuses: Record<string, number>;
    }
  >();
  readonly boundaries = [
    10,
    50,
    100,
    250,
    500,
    1000,
    3000,
    10000,
    60000,
    Infinity,
  ];
  record(method: string, route: string, status: number, ms: number) {
    const key = method + ' ' + route;
    if (!this.rows.has(key) && this.rows.size >= 512) return;
    const row = this.rows.get(key) ?? {
      count: 0,
      errors: 0,
      durationMs: 0,
      buckets: this.boundaries.map(() => 0),
      statuses: {},
    };
    row.statuses[String(status)] = (row.statuses[String(status)] ?? 0) + 1;
    row.count++;
    row.errors += Number(status >= 500);
    row.durationMs += ms;
    this.boundaries.forEach((b, i) => {
      if (ms <= b) row.buckets[i]++;
    });
    this.rows.set(key, row);
  }
  snapshot() {
    return {
      active: this.active,
      activeUploads: this.uploads,
      rejected: this.rejected,
      latencyBucketsMs: this.boundaries.map((v) =>
        Number.isFinite(v) ? v : 'Infinity',
      ),
      routes: [...this.rows].map(([route, v]) => ({ route, ...v })),
    };
  }
}
export const httpMeasurements = new HttpMeasurements();
export function configureHttp(app: INestApplication) {
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol))
      throw new Error('Invalid CORS origin');
  }
  (
    app.getHttpAdapter().getInstance() as { disable: (name: string) => void }
  ).disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    const scope = contextFor(req.headers),
      started = performance.now();
    const upload =
      req.method === 'POST' &&
      !!req.headers['content-type']?.startsWith('multipart/form-data');
    res.setHeader('X-Request-Id', scope.requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin && !origins.includes(origin))
      return res
        .status(403)
        .json({ code: 'ORIGIN_NOT_ALLOWED', requestId: scope.requestId });
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id');
    }
    if (req.method === 'OPTIONS') {
      if (origin) {
        res.setHeader(
          'Access-Control-Allow-Methods',
          'GET,POST,PATCH,DELETE,OPTIONS',
        );
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization,Content-Type,X-Request-Id',
        );
      }
      return res.status(204).end();
    }
    if (
      (httpMeasurements.active >= 16 && req.path != '/api/health/live') ||
      (upload && httpMeasurements.uploads >= 2)
    ) {
      httpMeasurements.rejected++;
      res.setHeader('Retry-After', '2');
      return res
        .status(503)
        .json({ code: 'HTTP_CAPACITY', requestId: scope.requestId });
    }
    httpMeasurements.active++;
    if (upload) httpMeasurements.uploads++;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      httpMeasurements.active--;
      if (upload) httpMeasurements.uploads--;
      const route =
        (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
      const durationMs =
        Math.round((performance.now() - started) * 1000) / 1000;
      httpMeasurements.record(req.method, route, res.statusCode, durationMs);
      try {
        process.stdout.write(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            event: 'http.completed',
            service: 'lifeflow-api',
            requestId: scope.requestId,
            method: req.method,
            route,
            status: res.statusCode,
            durationMs,
          }) + '\n',
        );
      } catch {
        /* Logging must not replay business effects. */
      }
    };
    res.once('finish', done);
    res.once('close', done);
    requestContext.run(scope, next);
  });
  (app as NestExpressApplication).useBodyParser('json', {
    limit: '256kb',
    strict: true,
  });
  const server = app.getHttpServer() as Server;
  server.headersTimeout = 10000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 100;
}
