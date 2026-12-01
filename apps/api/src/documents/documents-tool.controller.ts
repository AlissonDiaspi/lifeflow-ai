import { assertCapabilitySession } from '../security/capability-session';
import {
  Controller,
  Post,
  Param,
  Body,
  Headers,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { IsObject } from 'class-validator';
import { secureEqual } from '../gmail/gmail-tool.controller';
import { modelSafeValue } from '../gmail/gmail-model-safety';
import { DocumentsService } from './documents.service';
import { DocumentsSearch } from './documents-search.service';
class DocumentToolDto {
  @IsObject() args!: Record<string, unknown>;
}
@Controller('internal/documents/tools')
export class DocumentsToolController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly search: DocumentsSearch,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {}
  @Post(':tool')
  async run(
    @Param('tool') tool: string,
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') capability: string | undefined,
    @Body() dto: DocumentToolDto,
  ) {
    const expected = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    if (!key || !expected || !secureEqual(key, expected) || !capability)
      throw new UnauthorizedException();
    let context: { type?: string; userId: string; conversationId: string };
    try {
      context = await this.jwt.verifyAsync(capability, {
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      context.type !== 'gmail-tool-context' ||
      typeof context.userId !== 'string' ||
      typeof context.conversationId !== 'string' ||
      !(await this.documents.prisma.conversation.findFirst({
        where: {
          id: context.conversationId,
          userId: context.userId,
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    await assertCapabilitySession(this.documents.prisma, context);
    const argument = (name: string, max = 100) => {
      const value = dto.args[name];
      if (typeof value !== 'string' || !value.trim() || value.length > max)
        throw new BadRequestException('Invalid ' + name);
      return value;
    };
    let result: unknown;
    if (tool === 'document_list')
      result = await this.documents.list(context.userId);
    else if (tool === 'document_search')
      result = await this.search.search(
        context.userId,
        argument('query', 1000),
        'text',
      );
    else if (tool === 'document_read')
      result = await this.documents.readForAgent(
        context.userId,
        argument('document_id'),
      );
    else throw new BadRequestException('Unknown document tool');
    return modelSafeValue(result);
  }
}
