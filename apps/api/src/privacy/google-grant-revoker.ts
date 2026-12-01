import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { google } from 'googleapis';
import { GmailCryptoService } from '../gmail/gmail-crypto.service';
@Injectable()
export class GoogleGrantRevoker {
  constructor(
    private readonly crypto: GmailCryptoService,
    private readonly config: ConfigService,
  ) {}
  async revoke(encrypted: string) {
    const client = new google.auth.OAuth2({
      clientId: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
      clientSecret: this.config.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
      transporterOptions: { timeout: 5000, retry: false },
    });
    try {
      await client.revokeToken(this.crypto.decrypt(encrypted));
      return true;
    } catch {
      return false;
    }
  }
}
