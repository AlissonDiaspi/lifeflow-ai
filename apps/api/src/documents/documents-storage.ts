import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID, createHash } from 'node:crypto';
import {
  mkdir,
  realpath,
  lstat,
  readFile,
  writeFile,
  unlink,
} from 'node:fs/promises';
import { resolve, join, extname } from 'node:path';

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export type DocumentFormat = 'txt' | 'md' | 'pdf' | 'docx';
function badControl(text: string, allowWhitespace = false) {
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (
      code === 127 ||
      (code < 32 && !(allowWhitespace && [9, 10, 13].includes(code)))
    )
      return true;
  }
  return false;
}
export function documentUpload(file: Express.Multer.File | undefined) {
  if (!file?.buffer?.length || file.buffer.length > MAX_DOCUMENT_BYTES)
    throw new BadRequestException('File must contain 1 byte to 10 MiB');
  if (badControl(file.originalname) || file.originalname.length > 200)
    throw new BadRequestException('Invalid filename');
  const filename = file.originalname.replace(/[/\\]/g, '_');
  const format = extname(filename).slice(1).toLowerCase() as DocumentFormat;
  const mime: Record<DocumentFormat, string[]> = {
    txt: ['text/plain'],
    md: ['text/plain', 'text/markdown', 'text/x-markdown'],
    pdf: ['application/pdf'],
    docx: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
  };
  if (
    !mime[format] ||
    !(
      mime[format].includes(file.mimetype) ||
      file.mimetype === 'application/octet-stream'
    )
  )
    throw new BadRequestException(
      'Supported formats: UTF-8 TXT, Markdown, PDF and DOCX',
    );
  if (
    format === 'pdf' &&
    !file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))
  )
    throw new BadRequestException('PDF signature does not match');
  if (
    format === 'docx' &&
    !file.buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  )
    throw new BadRequestException('DOCX signature does not match');
  if (format === 'txt' || format === 'md') {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    } catch {
      throw new BadRequestException('Text files must be UTF-8');
    }
    if (badControl(text, true))
      throw new BadRequestException('Binary text upload rejected');
  }
  return {
    filename,
    format,
    byteSize: file.buffer.length,
    contentHash: createHash('sha256').update(file.buffer).digest('hex'),
  };
}

@Injectable()
export class DocumentStorage {
  private readonly root: string;
  constructor(config: ConfigService) {
    this.root = resolve(
      config.get<string>('DOCUMENT_STORAGE_DIR') ??
        join(process.cwd(), '.data', 'documents'),
    );
  }
  private async ready() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const actual = await realpath(this.root);
    const equal =
      process.platform === 'win32'
        ? actual.toLowerCase() === this.root.toLowerCase()
        : actual === this.root;
    if (!equal || (await lstat(this.root)).isSymbolicLink())
      throw new Error('DOCUMENT_STORAGE_UNSAFE');
  }
  private path(key: string) {
    if (!/^[a-f0-9-]{36}\.blob$/.test(key))
      throw new Error('DOCUMENT_STORAGE_KEY_INVALID');
    return join(this.root, key);
  }
  async put(data: Buffer) {
    await this.ready();
    const key = randomUUID() + '.blob';
    try {
      await writeFile(this.path(key), data, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') {
        try {
          await unlink(this.path(key));
        } catch {
          /* Preserve the original write failure. */
        }
      }
      throw new Error('DOCUMENT_STORAGE_UNAVAILABLE');
    }
    return key;
  }
  async read(key: string, hash: string) {
    await this.ready();
    const path = this.path(key);
    const info = await lstat(path).catch((error) => {
      throw new Error(
        (error as { code?: string }).code === 'ENOENT'
          ? 'DOCUMENT_STORAGE_MISSING'
          : 'DOCUMENT_STORAGE_UNAVAILABLE',
      );
    });
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      info.size > MAX_DOCUMENT_BYTES
    )
      throw new Error('DOCUMENT_STORAGE_UNSAFE');
    const data = await readFile(path).catch(() => {
      throw new Error('DOCUMENT_STORAGE_UNAVAILABLE');
    });
    if (createHash('sha256').update(data).digest('hex') !== hash)
      throw new Error('DOCUMENT_STORAGE_INTEGRITY');
    return data;
  }
  async remove(key: string) {
    await this.ready();
    try {
      await unlink(this.path(key));
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT')
        throw new Error('DOCUMENT_STORAGE_UNAVAILABLE');
    }
  }
}
