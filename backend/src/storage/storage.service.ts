import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  compressForStorage,
  decryptObject,
  encryptObject,
  isEncryptedObject,
  assertStorageEncryptionForEnv,
  type Keyring,
} from './storage-crypto';

/**
 * Object storage for tenant-scoped blobs (bulk CSV, fotos, anexos).
 * Prefers MinIO/S3 when MINIO_ENDPOINT + credentials are set; otherwise local disk.
 * Keys must start with `{tenantId}/` (ADR 002).
 * Spec 042: compacta e, com STORAGE_ENCRYPTION_MODE=on, criptografa em
 * repouso (envelope AES-256-GCM) antes de gravar; leitura é transparente
 * e objeto legado sem envelope continua legível.
 */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client | null;
  private readonly bucket: string;
  private readonly localRoot: string;
  readonly driver: 'minio' | 'local';
  private readonly keyring: Keyring | null;
  readonly encryptionEnabled: boolean;

  constructor(private readonly config: ConfigService) {
    const endpointRaw = this.config.get<string>('MINIO_ENDPOINT')?.trim() ?? '';
    const accessKey =
      this.config.get<string>('MINIO_ACCESS_KEY')?.trim() ||
      this.config.get<string>('MINIO_ROOT_USER')?.trim() ||
      '';
    const secretKey =
      this.config.get<string>('MINIO_SECRET_KEY')?.trim() ||
      this.config.get<string>('MINIO_ROOT_PASSWORD')?.trim() ||
      '';
    this.bucket =
      this.config.get<string>('MINIO_BUCKET')?.trim() ||
      this.config.get<string>('MINIO_BUCKET_NAME')?.trim() ||
      'inova-crm';
    this.localRoot =
      this.config.get<string>('BULK_STORAGE_DIR')?.trim() || join(process.cwd(), '.data', 'bulk');

    // Fail-closed: modo on sem chave valida derruba o boot (spec 042);
    // em producao o modo precisa ser on (spec 052).
    this.keyring = assertStorageEncryptionForEnv(
      {
        mode: this.config.get<string>('STORAGE_ENCRYPTION_MODE'),
        key: this.config.get<string>('STORAGE_ENCRYPTION_KEY'),
        keyId: this.config.get<string>('STORAGE_ENCRYPTION_KEY_ID'),
        previous: this.config.get<string>('STORAGE_ENCRYPTION_KEYS_PREVIOUS'),
      },
      this.config.get<string>('NODE_ENV'),
    );
    this.encryptionEnabled = this.keyring !== null;

    if (endpointRaw && accessKey && secretKey) {
      const useSsl = this.config.get<string>('MINIO_USE_SSL') === 'true';
      const withScheme = endpointRaw.includes('://')
        ? endpointRaw
        : `${useSsl ? 'https' : 'http'}://${endpointRaw}`;
      this.client = new S3Client({
        region: this.config.get<string>('MINIO_REGION') || 'us-east-1',
        endpoint: withScheme,
        forcePathStyle: true,
        credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      });
      this.driver = 'minio';
    } else {
      this.client = null;
      this.driver = 'local';
    }
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) {
      this.logger.warn(`Storage driver=local root=${this.localRoot}`);
      return;
    }
    try {
      await this.ensureBucket();
      this.logger.log(`Storage driver=minio bucket=${this.bucket}`);
    } catch (err) {
      this.logger.error(
        `MinIO bucket check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async putObject(
    key: string,
    body: string | Buffer,
    contentType = 'text/csv',
  ): Promise<{ originalBytes: number; storedBytes: number; encrypted: boolean }> {
    this.assertTenantKey(key);
    const raw = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    const compressed = await compressForStorage(key, raw, contentType);
    const sealed =
      this.keyring || compressed.encoding !== 'none'
        ? encryptObject(compressed.body, contentType, this.keyring, {
            encoding: compressed.encoding,
            originalBytes: compressed.originalBytes,
          })
        : compressed.body;
    if (this.client) {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: sealed,
          ContentType: 'application/octet-stream',
        }),
      );
    } else {
      const full = join(this.localRoot, key);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, sealed);
    }
    return {
      originalBytes: compressed.originalBytes,
      storedBytes: sealed.length,
      encrypted: this.encryptionEnabled,
    };
  }

  async getObjectText(key: string): Promise<string> {
    return (await this.getObjectBuffer(key)).toString('utf8');
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    this.assertTenantKey(key);
    if (this.client) {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!res.Body) throw new Error(`Empty object body for key=${key}`);
      const raw = Buffer.from(await res.Body.transformToByteArray());
      return isEncryptedObject(raw) ? decryptObject(raw, this.keyring) : raw;
    }
    const raw = await readFile(join(this.localRoot, key));
    return isEncryptedObject(raw) ? decryptObject(raw, this.keyring) : raw;
  }

  private assertTenantKey(key: string): void {
    if (!key || key.includes('..') || key.startsWith('/')) {
      throw new Error('Invalid storage key');
    }
    // ADR 002: prefix by tenantId
    if (!/^[a-zA-Z0-9_-]+\//.test(key)) {
      throw new Error('Storage key must be prefixed with tenantId/');
    }
  }

  private async ensureBucket(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
  }
}
