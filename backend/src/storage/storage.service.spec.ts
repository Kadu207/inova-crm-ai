import { ConfigService } from '@nestjs/config';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StorageService } from './storage.service';

describe('StorageService (local driver)', () => {
  let root: string;
  let service: StorageService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'inova-storage-'));
    const config = {
      get: (key: string) => {
        if (key === 'BULK_STORAGE_DIR') return root;
        return undefined;
      },
    } as ConfigService;
    service = new StorageService(config);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes and reads tenant-prefixed object on disk', async () => {
    expect(service.driver).toBe('local');
    await service.putObject('tenant-a/bulk/job1.csv', 'id,title\n1,x');
    const text = await service.getObjectText('tenant-a/bulk/job1.csv');
    expect(text).toContain('title');
    const onDisk = await readFile(join(root, 'tenant-a', 'bulk', 'job1.csv'), 'utf8');
    expect(onDisk).toBe(text);
  });

  it('rejects keys without tenant prefix', async () => {
    await expect(service.putObject('no-prefix.csv', 'x')).rejects.toThrow(/tenantId/);
  });
  it('com criptografia ligada, disco só vê bytes cifrados e leitura devolve o original', async () => {
    const key = randomBytes(32).toString('base64');
    const config = {
      get: (k: string) =>
        ({
          BULK_STORAGE_DIR: root,
          STORAGE_ENCRYPTION_MODE: 'on',
          STORAGE_ENCRYPTION_KEY: key,
          STORAGE_ENCRYPTION_KEY_ID: '2026-12',
        })[k],
    } as ConfigService;
    const sealed = new StorageService(config);
    expect(sealed.encryptionEnabled).toBe(true);
    const meta = await sealed.putObject(
      'tenant-a/docs/segredo.txt',
      'conteúdo sigiloso',
      'text/plain',
    );
    expect(meta.encrypted).toBe(true);
    const onDisk = await readFile(join(root, 'tenant-a', 'docs', 'segredo.txt'));
    expect(onDisk.includes(Buffer.from('sigiloso'))).toBe(false);
    expect(await sealed.getObjectText('tenant-a/docs/segredo.txt')).toBe('conteúdo sigiloso');
  });

  it('objeto legado em claro continua legível após ligar a criptografia', async () => {
    await mkdir(join(root, 'tenant-a', 'bulk'), { recursive: true });
    await writeFile(join(root, 'tenant-a', 'bulk', 'velho.csv'), 'id,title\n1,legado');
    expect(await service.getObjectText('tenant-a/bulk/velho.csv')).toContain('legado');
  });

  it('CSV grande é compactado e volta idêntico', async () => {
    const csv = 'id,title\n' + '1,linha repetida\n'.repeat(500);
    const meta = await service.putObject('tenant-a/bulk/grande.csv', csv, 'text/csv');
    expect(meta.storedBytes).toBeLessThan(meta.originalBytes / 5);
    expect(await service.getObjectText('tenant-a/bulk/grande.csv')).toBe(csv);
  });

  it('modo on sem chave derruba a construção (fail-closed)', () => {
    const config = {
      get: (k: string) => (k === 'STORAGE_ENCRYPTION_MODE' ? 'on' : undefined),
    } as ConfigService;
    expect(() => new StorageService(config)).toThrow(/STORAGE_ENCRYPTION_KEY/);
  });
});
