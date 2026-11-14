import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';

export interface AIServiceStatus {
  status: string;
  service: string;
  communication: string;
}

@Injectable()
export class AiServiceService {
  private readonly logger = new Logger(AiServiceService.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  async getStatus(): Promise<AIServiceStatus> {
    const baseUrl = this.configService.getOrThrow<string>(
      'AI_SERVICE_URL',
    );

    const apiKey = this.configService.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );

    try {
      const response = await firstValueFrom(
        this.httpService.get<AIServiceStatus>(
          `${baseUrl}/internal/status`,
          {
            headers: {
              'X-Internal-API-Key': apiKey,
            },
            timeout: 5000,
          },
        ),
      );

      return response.data;
    } catch (error: unknown) {
      if (error instanceof AxiosError) {
        this.logger.error(
          `AI Service request failed: ${error.message}`,
        );
      } else {
        this.logger.error('Unexpected AI Service error');
      }

      throw new ServiceUnavailableException(
        'AI Service is currently unavailable',
      );
    }
  }
}