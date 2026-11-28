import { Injectable, BadGatewayException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { classifyIntelligenceError } from '../gmail/gmail-intelligence.error';
import { parseEmbeddings } from '../gmail/gmail-search.service';
export interface ExtractedDocument {
  segments: { location: string; text: string }[];
  metadata: Record<string, unknown>;
}
export interface DocumentSource {
  reference: string;
  text: string;
  title: string;
  location: string;
}
export interface DocumentAnswer {
  answer: string;
  citations: string[];
  insufficient_context: boolean;
  claims: { text: string; reference: string; quote: string }[];
}
export interface DocumentAnalysis {
  summary: string;
  findings: {
    kind: 'deadline' | 'obligation' | 'fact';
    description: string;
    reference: string;
    quote: string;
    date: string | null;
  }[];
  citations: string[];
}
@Injectable()
export class DocumentsAI {
  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}
  async call<T>(route: string, payload: unknown): Promise<T> {
    try {
      const base = this.config
        .getOrThrow<string>('AI_SERVICE_URL')
        .replace(/\/+$/, '');
      const response = await firstValueFrom(
        this.http.post<T>(base + '/internal/documents/' + route, payload, {
          headers: {
            'x-internal-api-key': this.config.getOrThrow<string>(
              'AI_SERVICE_INTERNAL_API_KEY',
            ),
          },
          timeout: 40000,
          maxBodyLength: 15 * 1024 * 1024,
          maxContentLength: 3 * 1024 * 1024,
        }),
      );
      return response.data;
    } catch (error) {
      throw classifyIntelligenceError(error);
    }
  }
  async extract(data: Buffer, format: string) {
    const result = await this.call<ExtractedDocument>('extract', {
      data: data.toString('base64'),
      format,
    });
    if (
      !result ||
      !Array.isArray(result.segments) ||
      !result.segments.length ||
      result.segments.length > 10000 ||
      !result.metadata ||
      typeof result.metadata !== 'object' ||
      result.segments.some(
        (s) =>
          typeof s.text !== 'string' ||
          typeof s.location !== 'string' ||
          !/^\b(?:page|paragraph):\d+$/.test(s.location),
      ) ||
      result.segments.reduce((n, s) => n + s.text.length, 0) > 200000
    )
      throw new BadGatewayException('Invalid document extraction result');
    return result;
  }
  async embed(texts: string[], task: 'document' | 'query') {
    return parseEmbeddings(
      await this.call('embed', { texts, task }),
      texts.length,
    );
  }
}
