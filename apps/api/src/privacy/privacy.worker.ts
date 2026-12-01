import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrivacyService } from './privacy.service';
@Injectable()
export class PrivacyWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<unknown>;
  private readonly logger = new Logger(PrivacyWorker.name);
  constructor(
    private readonly privacy: PrivacyService,
    private readonly config: ConfigService,
  ) {}
  onApplicationBootstrap() {
    if (this.config.get('PRIVACY_WORKER_ENABLED', 'false') !== 'true') return;
    this.timer = setInterval(() => {
      if (!this.active)
        this.active = this.privacy
          .processOne()
          .catch(() => this.logger.warn('Privacy queue unavailable'))
          .finally(() => {
            this.active = undefined;
          });
    }, 5000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
}
