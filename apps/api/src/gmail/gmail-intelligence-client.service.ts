import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { parseAnalysisResponse } from './gmail-analysis.contract';
import {
  classifyIntelligenceError,
  GmailIntelligenceError,
} from './gmail-intelligence.error';

@Injectable()
export class GmailIntelligenceClient {
  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}
  async call<T = unknown>(path: string, payload: unknown): Promise<T> {
    const base = this.config
      .getOrThrow<string>('AI_SERVICE_URL')
      .replace(/\/+$/, '');
    const response = await firstValueFrom(
      this.http.post<T>(base + '/internal/gmail/' + path, payload, {
        headers: {
          'x-internal-api-key': this.config.getOrThrow<string>(
            'AI_SERVICE_INTERNAL_API_KEY',
          ),
        },
        timeout: 40000,
        maxContentLength: 2_000_000,
        maxBodyLength: 500_000,
      }),
    ).catch((error: unknown) => {
      throw classifyIntelligenceError(error);
    });
    return response.data;
  }
  async analyze(payload: unknown) {
    const result = await this.call('analyze', payload);
    try {
      return parseAnalysisResponse(result);
    } catch {
      throw new GmailIntelligenceError('MODEL_RESPONSE_INVALID', false, 502);
    }
  }
}
