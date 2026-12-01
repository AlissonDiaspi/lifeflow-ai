import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { requestContext } from './request-context';
@Injectable()
export class InternalHttpPolicy implements OnModuleInit, OnModuleDestroy {
  private interceptor?: number;
  constructor(private readonly http: HttpService) {}
  onModuleInit() {
    this.interceptor = this.http.axiosRef.interceptors.request.use((config) => {
      config.maxRedirects = 0;
      config.proxy = false;
      config.timeout ||= 40000;
      config.maxContentLength =
        config.maxContentLength && config.maxContentLength > 0
          ? Math.min(config.maxContentLength, 3 * 1024 * 1024)
          : 3 * 1024 * 1024;
      config.maxBodyLength =
        config.maxBodyLength && config.maxBodyLength > 0
          ? Math.min(config.maxBodyLength, 15 * 1024 * 1024)
          : 15 * 1024 * 1024;
      const scope = requestContext.getStore();
      if (scope) {
        config.headers.set('X-Request-Id', scope.requestId);
        if (scope.agentExecutionId)
          config.headers.set('X-Agent-Execution-Id', scope.agentExecutionId);
      }
      return config;
    });
  }
  onModuleDestroy() {
    if (this.interceptor !== undefined)
      this.http.axiosRef.interceptors.request.eject(this.interceptor);
  }
}
