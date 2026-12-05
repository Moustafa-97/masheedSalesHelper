import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { Readable } from 'node:stream';
import { FileStorage, LocalFileStorage } from './file-storage.js';

/**
 * Files in a Cloudflare R2 bucket (S3-compatible), private: they're only ever served through the
 * API, after its access checks. Used whenever R2_BUCKET is set, so the server's own disk (which a
 * free host wipes on every restart) never holds anything.
 */
export class R2Storage extends FileStorage {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService) {
    super();
    this.bucket = config.getOrThrow<string>('R2_BUCKET');
    this.s3 = new S3Client({
      region: 'auto',
      endpoint: `https://${config.getOrThrow<string>('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.getOrThrow<string>('R2_ACCESS_KEY_ID'),
        secretAccessKey: config.getOrThrow<string>('R2_SECRET_ACCESS_KEY'),
      },
    });
  }

  /** Same key layout as on disk (year/month/uuid.ext), so files can be copied over as they are. */
  async put(buffer: Buffer, originalName: string) {
    const now = new Date();
    const ext = extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
    const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}${ext}`;
    await this.upload(key, buffer);
    return key;
  }

  async upload(key: string, body: Buffer) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, IfNoneMatch: '*' }));
  }

  async read(key: string) {
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return res.Body as Readable;
  }

  async remove(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(key: string) {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }
}

export const fileStorageProvider = {
  provide: FileStorage,
  inject: [ConfigService],
  useFactory: (config: ConfigService) => (config.get('R2_BUCKET') ? new R2Storage(config) : new LocalFileStorage(config)),
};
