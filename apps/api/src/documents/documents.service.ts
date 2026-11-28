import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { DocumentChunk } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { modelSafeText } from '../gmail/gmail-model-safety';
import { DocumentStorage, documentUpload } from './documents-storage';
import { DocumentsAI } from './documents-ai.client';
import { createHash } from 'node:crypto';

export const revisionView = {
  id: true,
  version: true,
  filename: true,
  format: true,
  byteSize: true,
  contentHash: true,
  status: true,
  metadata: true,
  summary: true,
  analysis: true,
  lastError: true,
  createdAt: true,
} as const;
export function documentChunks(segments: { location: string; text: string }[]) {
  const chunks: {
    ordinal: number;
    location: string;
    text: string;
    contentHash: string;
  }[] = [];
  for (const segment of segments) {
    const text = modelSafeText(segment.text, 200000);
    for (let start = 0; start < text.length; start += 1000) {
      const part = text.slice(start, start + 1200);
      if (!part.trim()) continue;
      chunks.push({
        ordinal: chunks.length,
        location: segment.location,
        text: part,
        contentHash: createHash('sha256').update(part).digest('hex'),
      });
    }
  }
  if (!chunks.length || chunks.length > 256)
    throw new BadRequestException('DOCUMENT_CHUNK_LIMIT');
  return chunks;
}

@Injectable()
export class DocumentsService {
  constructor(
    readonly prisma: PrismaService,
    private readonly storage: DocumentStorage,
    private readonly ai: DocumentsAI,
  ) {}
  async owned(userId: string, id: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }
  async upload(
    userId: string,
    file: Express.Multer.File | undefined,
    documentId?: string,
  ) {
    const input = documentUpload(file);
    if (documentId) await this.owned(userId, documentId);
    const key = await this.storage.put(file!.buffer);
    let used = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const active = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "User" WHERE id=${userId} AND "isActive" FOR UPDATE`;
        if (!active.length) throw new NotFoundException('User not found');
        const old = documentId
          ? await tx.document.findFirst({
              where: { id: documentId, userId, deletedAt: null },
            })
          : null;
        if (documentId && !old)
          throw new NotFoundException('Document not found');
        const duplicates = await tx.documentRevision.findMany({
          where: {
            contentHash: input.contentHash,
            document: { userId, deletedAt: null },
            ...(old ? { documentId: old.id, version: old.currentVersion } : {}),
          },
          include: { document: true },
        });
        const duplicate = duplicates.find(
          (r) => r.version === r.document.currentVersion,
        );
        if (
          duplicate &&
          duplicate.version === duplicate.document.currentVersion
        )
          return {
            documentId: duplicate.documentId,
            version: duplicate.version,
            deduplicated: true,
          };
        const usage = await tx.documentRevision.aggregate({
          where: { document: { userId } },
          _sum: { byteSize: true },
        });
        if ((usage._sum.byteSize ?? 0) + input.byteSize > 100 * 1024 * 1024)
          throw new ConflictException(
            'Document storage limit is 100 MiB per user',
          );
        if (!old && (await tx.document.count({ where: { userId } })) >= 100)
          throw new ConflictException('Document limit is 100 per user');
        if (old && old.currentVersion >= 20)
          throw new ConflictException('Document version limit is 20');
        const doc = old
          ? await tx.document.update({
              where: { id: old.id },
              data: { currentVersion: { increment: 1 } },
            })
          : await tx.document.create({
              data: { userId, title: input.filename },
            });
        if (old)
          await tx.documentJob.updateMany({
            where: {
              documentId: old.id,
              status: { in: ['PENDING', 'RUNNING'] },
            },
            data: { status: 'CANCELLED', ownerId: null, leaseExpiresAt: null },
          });
        await tx.documentRevision.create({
          data: {
            documentId: doc.id,
            version: doc.currentVersion,
            ...input,
            storageKey: key,
          },
        });
        await tx.documentJob.create({
          data: {
            documentId: doc.id,
            version: doc.currentVersion,
            kind: 'EXTRACT',
          },
        });
        return {
          documentId: doc.id,
          version: doc.currentVersion,
          deduplicated: false,
        };
      });
      used = !result.deduplicated;
      return { ...result, accepted: true };
    } finally {
      if (!used) await this.storage.remove(key);
    }
  }
  async list(userId: string, offset = 0) {
    this.offset(offset);
    return this.prisma.document.findMany({
      where: { userId, deletedAt: null },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      skip: offset,
      take: 50,
      select: {
        id: true,
        title: true,
        currentVersion: true,
        createdAt: true,
        updatedAt: true,
        revisions: {
          orderBy: { version: 'desc' },
          take: 1,
          select: revisionView,
        },
      },
    });
  }
  async get(userId: string, id: string) {
    const doc = await this.owned(userId, id);
    const revisions = await this.prisma.documentRevision.findMany({
      where: { documentId: id },
      orderBy: { version: 'desc' },
      select: revisionView,
    });
    const jobs = await this.prisma.documentJob.findMany({
      where: { documentId: id, version: doc.currentVersion },
      select: {
        kind: true,
        status: true,
        attempts: true,
        availableAt: true,
        lastError: true,
      },
    });
    return { ...doc, revisions, jobs };
  }
  async deletions(userId: string) {
    return this.prisma.document.findMany({
      where: { userId, deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
      take: 100,
      select: {
        id: true,
        deletedAt: true,
        jobs: {
          where: { kind: 'PURGE' },
          select: {
            status: true,
            attempts: true,
            availableAt: true,
            lastError: true,
          },
        },
      },
    });
  }
  private offset(value: number) {
    if (!Number.isInteger(value) || value < 0 || value > 200000)
      throw new BadRequestException('Invalid offset');
  }
  async chunks(userId: string, id: string, offset = 0) {
    this.offset(offset);
    const doc = await this.owned(userId, id);
    const rows = await this.prisma.documentChunk.findMany({
      where: { revision: { documentId: id, version: doc.currentVersion } },
      orderBy: { ordinal: 'asc' },
      skip: offset,
      take: 20,
      select: {
        id: true,
        revisionId: true,
        ordinal: true,
        text: true,
        location: true,
      },
    });
    return rows.map((c) => ({
      ...c,
      documentId: id,
      version: doc.currentVersion,
      reference: 'document:' + c.id,
    }));
  }
  async readForAgent(userId: string, id: string) {
    const doc = await this.owned(userId, id);
    const chunks = await this.chunks(userId, id);
    return {
      documentId: doc.id,
      title: modelSafeText(doc.title),
      version: doc.currentVersion,
      sources: chunks.slice(0, 5),
      coverage: 'first five chunks only; search for other passages',
      untrustedData: true,
    };
  }
  async download(userId: string, id: string, version: number) {
    await this.owned(userId, id);
    if (!Number.isInteger(version) || version < 1)
      throw new BadRequestException('Invalid version');
    const revision = await this.prisma.documentRevision.findUnique({
      where: { documentId_version: { documentId: id, version } },
    });
    if (!revision) throw new NotFoundException('Version not found');
    return {
      filename: revision.filename,
      data: await this.storage.read(revision.storageKey, revision.contentHash),
    };
  }
  async reprocess(userId: string, id: string) {
    await this.owned(userId, id);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id=${id} AND "userId"=${userId} AND "deletedAt" IS NULL FOR UPDATE`;
      const doc = await tx.document.findFirst({
        where: { id, userId, deletedAt: null },
      });
      if (!doc) throw new NotFoundException('Document not found');
      const rev = await tx.documentRevision.findUniqueOrThrow({
        where: {
          documentId_version: { documentId: id, version: doc.currentVersion },
        },
      });
      await tx.documentChunk.deleteMany({ where: { revisionId: rev.id } });
      await tx.documentRevision.update({
        where: { id: rev.id },
        data: {
          status: 'UPLOADED',
          text: null,
          metadata: Prisma.DbNull,
          summary: Prisma.DbNull,
          analysis: Prisma.DbNull,
          lastError: null,
        },
      });
      await tx.documentJob.deleteMany({
        where: { documentId: id, version: doc.currentVersion },
      });
      await tx.documentJob.create({
        data: { documentId: id, version: doc.currentVersion, kind: 'EXTRACT' },
      });
      return { accepted: true, documentId: id, version: doc.currentVersion };
    });
  }
  async remove(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id=${id} AND "userId"=${userId} FOR UPDATE`;
      const existing = await tx.document.findFirst({ where: { id, userId } });
      if (!existing) throw new NotFoundException('Document not found');
      if (existing.deletedAt) {
        await tx.documentJob.updateMany({
          where: { documentId: id, kind: 'PURGE', status: 'FAILED' },
          data: {
            status: 'PENDING',
            attempts: 0,
            availableAt: new Date(),
            lastError: null,
          },
        });
        return { accepted: true, deleted: true, purgePending: true };
      }
      const updated = await tx.document.updateMany({
        where: { id, userId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (!updated.count) throw new NotFoundException('Document not found');
      // Visibility and all derived data disappear before filesystem cleanup.
      await tx.documentChunk.deleteMany({
        where: { revision: { documentId: id } },
      });
      await tx.documentRevision.updateMany({
        where: { documentId: id },
        data: {
          text: null,
          summary: Prisma.DbNull,
          analysis: Prisma.DbNull,
          metadata: Prisma.DbNull,
          status: 'DELETING',
        },
      });
      await tx.documentJob.deleteMany({ where: { documentId: id } });
      await tx.documentJob.create({
        data: { documentId: id, version: 0, kind: 'PURGE' },
      });
      return { accepted: true, deleted: true, purgePending: true };
    });
  }
  async extractJob(job: {
    id: string;
    documentId: string;
    version: number;
    ownerId: string;
  }) {
    const rev = await this.prisma.documentRevision.findUnique({
      where: {
        documentId_version: {
          documentId: job.documentId,
          version: job.version,
        },
      },
    });
    if (
      !rev ||
      !(await this.prisma.document.findFirst({
        where: {
          id: job.documentId,
          currentVersion: job.version,
          deletedAt: null,
        },
        select: { id: true },
      }))
    )
      return;
    const extracted = await this.ai.extract(
      await this.storage.read(rev.storageKey, rev.contentHash),
      rev.format,
    );
    const chunks = documentChunks(extracted.segments);
    await this.prisma.$transaction(
      async (tx) => {
        // Reprocess/delete takes this same document lock. Stale workers cannot restore data.
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "Document" WHERE id=${job.documentId} AND "deletedAt" IS NULL AND "currentVersion"=${job.version} FOR UPDATE`;
        const claim = await tx.documentJob.findFirst({
          where: {
            id: job.id,
            status: 'RUNNING',
            ownerId: job.ownerId,
            leaseExpiresAt: { gt: new Date() },
          },
        });
        if (!locked.length || !claim) return;
        await tx.documentChunk.deleteMany({ where: { revisionId: rev.id } });
        const persisted: DocumentChunk[] = [];
        for (const chunk of chunks)
          persisted.push(
            await tx.documentChunk.create({
              data: { revisionId: rev.id, ...chunk },
            }),
          );
        const summary = {
          method: 'extractive-v1',
          text: persisted
            .slice(0, 3)
            .map((c) => c.text.slice(0, 300))
            .join('\n'),
          citations: persisted.slice(0, 3).map((c) => 'document:' + c.id),
          coverage: 'first three chunks',
          evidenceSource: 'model-safe-extracted-text',
        };
        await tx.documentRevision.update({
          where: { id: rev.id },
          data: {
            text: extracted.segments.map((s) => s.text).join('\n\n'),
            metadata: extracted.metadata as Prisma.InputJsonValue,
            summary,
            status: 'READY',
            lastError: null,
          },
        });
        await tx.documentJob.upsert({
          where: {
            documentId_version_kind: {
              documentId: job.documentId,
              version: job.version,
              kind: 'INDEX',
            },
          },
          create: {
            documentId: job.documentId,
            version: job.version,
            kind: 'INDEX',
          },
          update: {
            status: 'PENDING',
            attempts: 0,
            ownerId: null,
            leaseExpiresAt: null,
            lastError: null,
            availableAt: new Date(),
          },
        });
        await tx.documentJob.update({
          where: { id: job.id },
          data: {
            status: 'COMPLETED',
            ownerId: null,
            leaseExpiresAt: null,
            lastError: null,
          },
        });
      },
      { timeout: 15000 },
    );
  }
  async purgeJob(documentId: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, deletedAt: { not: null } },
    });
    if (!doc) return;
    const revisions = await this.prisma.documentRevision.findMany({
      where: { documentId },
      select: { storageKey: true },
    });
    for (const rev of revisions) await this.storage.remove(rev.storageKey);
    await this.prisma.document.deleteMany({
      where: { id: documentId, deletedAt: { not: null } },
    });
  }
}
