
import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';

@Injectable()
export class GmailCryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const raw = config.getOrThrow<string>(
      'GMAIL_TOKEN_ENCRYPTION_KEY',
    );

    if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
      throw new Error(
        'GMAIL_TOKEN_ENCRYPTION_KEY must be 64 hex characters',
      );
    }

    this.key = Buffer.from(raw, 'hex');
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);

    const encrypted = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);

    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      encrypted.toString('base64url'),
    ].join('.');
  }

  decrypt(value: string): string {
    try {
      const [version, iv, tag, ciphertext, ...extra] =
        value.split('.');

      if (
        version !== 'v1' ||
        !iv ||
        !tag ||
        !ciphertext ||
        extra.length > 0
      ) {
        throw new Error('Invalid encrypted value');
      }

      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(iv, 'base64url'),
      );

      decipher.setAuthTag(Buffer.from(tag, 'base64url'));

      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new InternalServerErrorException(
        'Unable to decrypt Gmail credentials',
      );
    }
  }
}
