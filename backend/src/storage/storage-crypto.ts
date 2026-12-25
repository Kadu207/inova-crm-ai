import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * Envelope de arquivo do StorageService (spec 042).
 * Ordem: compactar primeiro, criptografar depois (AES-256-GCM, chave de
 * dados aleatória por objeto embrulhada pela chave-mestra do ambiente).
 * Objeto legado sem cabeçalho continua legível (transição sem quebra).
 */

const MAGIC = Buffer.from('INOVAENC', 'ascii');
const VERSION = 1;
export const IMAGE_COMPRESS_MIN_BYTES = 512 * 1024;
const TEXT_GZIP_MIN_BYTES = 1024;
const IMAGE_MAX_SIDE = 1920;

export type StorageEncoding = 'none' | 'gzip' | 'image';

export interface Keyring {
  currentId: string;
  keys: Map<string, Buffer>;
}

interface EnvelopeHeader {
  v: number;
  alg: 'aes-256-gcm' | 'none';
  keyId?: string;
  contentType: string;
  encoding: StorageEncoding;
  originalBytes: number;
  sha256: string;
  dekIv?: string;
  wrappedDek?: string;
  dekTag?: string;
  iv?: string;
  tag?: string;
}

function parseKey(value: string | undefined, label: string): Buffer {
  const key = Buffer.from((value ?? '').trim(), 'base64');
  if (key.length !== 32) {
    throw new Error(`${label} deve ser base64 de 32 bytes (AES-256)`);
  }
  return key;
}

export function parseKeyring(env: {
  mode?: string;
  key?: string;
  keyId?: string;
  previous?: string;
}): Keyring | null {
  const mode = (env.mode ?? 'off').trim().toLowerCase() || 'off';
  if (mode === 'off') return null;
  if (mode !== 'on') {
    // Typo (ex.: "onn") nao pode virar "off" em silencio (spec 052).
    throw new Error(
      `STORAGE_ENCRYPTION_MODE invalido: "${env.mode}". Use "on" ou "off" (fail-closed).`,
    );
  }
  if (!env.key?.trim()) {
    throw new Error(
      'STORAGE_ENCRYPTION_MODE=on exige STORAGE_ENCRYPTION_KEY (fail-closed: nada é gravado em claro)',
    );
  }
  const currentId = env.keyId?.trim() || 'default';
  const keys = new Map<string, Buffer>([[currentId, parseKey(env.key, 'STORAGE_ENCRYPTION_KEY')]]);
  for (const part of (env.previous ?? '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) {
      throw new Error('STORAGE_ENCRYPTION_KEYS_PREVIOUS deve ser id:base64,id2:base64');
    }
    keys.set(
      trimmed.slice(0, sep).trim(),
      parseKey(trimmed.slice(sep + 1), 'STORAGE_ENCRYPTION_KEYS_PREVIOUS'),
    );
  }
  return { currentId, keys };
}

export function isEncryptedObject(body: Buffer): boolean {
  return body.length > MAGIC.length + 5 && body.subarray(0, MAGIC.length).equals(MAGIC);
}

function seal(header: EnvelopeHeader, payload: Buffer): Buffer {
  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(headerBuf.length, 0);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), len, headerBuf, payload]);
}

function open(body: Buffer): { header: EnvelopeHeader; payload: Buffer } {
  if (!isEncryptedObject(body)) throw new Error('Objeto sem envelope INOVAENC');
  const version = body[MAGIC.length];
  if (version !== VERSION) throw new Error(`Versão de envelope não suportada: ${version}`);
  const headerLen = body.readUInt32BE(MAGIC.length + 1);
  const start = MAGIC.length + 5;
  const header = JSON.parse(
    body.subarray(start, start + headerLen).toString('utf8'),
  ) as EnvelopeHeader;
  return { header, payload: body.subarray(start + headerLen) };
}

export function encryptObject(
  body: Buffer,
  contentType: string,
  keyring: Keyring | null,
  opts: { encoding?: StorageEncoding; originalBytes?: number } = {},
): Buffer {
  const header: EnvelopeHeader = {
    v: VERSION,
    alg: keyring ? 'aes-256-gcm' : 'none',
    contentType,
    encoding: opts.encoding ?? 'none',
    originalBytes: opts.originalBytes ?? body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  if (!keyring) return seal(header, body);

  const master = keyring.keys.get(keyring.currentId);
  if (!master) throw new Error('Chave-mestra atual ausente no keyring');
  const dek = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  const payload = Buffer.concat([cipher.update(body), cipher.final()]);
  const dekIv = randomBytes(12);
  const wrap = createCipheriv('aes-256-gcm', master, dekIv);
  const wrappedDek = Buffer.concat([wrap.update(dek), wrap.final()]);
  header.keyId = keyring.currentId;
  header.iv = iv.toString('base64');
  header.tag = cipher.getAuthTag().toString('base64');
  header.dekIv = dekIv.toString('base64');
  header.wrappedDek = wrappedDek.toString('base64');
  header.dekTag = wrap.getAuthTag().toString('base64');
  return seal(header, payload);
}

export function decryptObject(body: Buffer, keyring: Keyring | null): Buffer {
  const { header, payload } = open(body);
  let plain: Buffer;
  if (header.alg === 'none') {
    plain = Buffer.from(payload);
  } else {
    const master = header.keyId ? keyring?.keys.get(header.keyId) : undefined;
    if (
      !master ||
      !header.dekIv ||
      !header.wrappedDek ||
      !header.dekTag ||
      !header.iv ||
      !header.tag
    ) {
      throw new Error(
        `Chave-mestra "${header.keyId ?? '?'}" indisponível: configure STORAGE_ENCRYPTION_KEY ou STORAGE_ENCRYPTION_KEYS_PREVIOUS`,
      );
    }
    const unwrap = createDecipheriv('aes-256-gcm', master, Buffer.from(header.dekIv, 'base64'));
    unwrap.setAuthTag(Buffer.from(header.dekTag, 'base64'));
    const dek = Buffer.concat([
      unwrap.update(Buffer.from(header.wrappedDek, 'base64')),
      unwrap.final(),
    ]);
    const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(header.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(header.tag, 'base64'));
    plain = Buffer.concat([decipher.update(payload), decipher.final()]);
  }
  const digest = createHash('sha256').update(plain).digest();
  const expected = Buffer.from(header.sha256, 'hex');
  if (digest.length !== expected.length || !timingSafeEqual(digest, expected)) {
    throw new Error('Integridade do objeto falhou (SHA-256)');
  }
  return header.encoding === 'gzip' ? gunzipSync(plain) : plain;
}

export interface CompressedBody {
  body: Buffer;
  encoding: StorageEncoding;
  originalBytes: number;
}

const GZIP_TYPES = /^(text\/|application\/(json|csv|xml|x-ndjson))/;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Compacta antes de criptografar. Nunca perde o arquivo: se não reduzir
 * ou falhar, devolve o original. Assinatura nunca é redimensionada.
 */
export async function compressForStorage(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<CompressedBody> {
  const originalBytes = body.length;
  const none: CompressedBody = { body, encoding: 'none', originalBytes };
  try {
    if (IMAGE_TYPES.has(contentType) && body.length > IMAGE_COMPRESS_MIN_BYTES) {
      if (/signature|assinatura/i.test(key)) return none;
      const sharp = (await import('sharp')).default;
      // rotate() aplica a orientação do EXIF; a saída não carrega metadados
      // (inclusive GPS), o que também é ganho de privacidade.
      let pipeline = sharp(body).rotate().resize({
        width: IMAGE_MAX_SIDE,
        height: IMAGE_MAX_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      });
      if (contentType === 'image/jpeg') pipeline = pipeline.jpeg({ quality: 80, mozjpeg: true });
      else if (contentType === 'image/webp') pipeline = pipeline.webp({ quality: 80 });
      else pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
      const out = await pipeline.toBuffer();
      return out.length < body.length ? { body: out, encoding: 'image', originalBytes } : none;
    }
    if (GZIP_TYPES.test(contentType) && body.length > TEXT_GZIP_MIN_BYTES) {
      const out = gzipSync(body, { level: 9 });
      return out.length < body.length ? { body: out, encoding: 'gzip', originalBytes } : none;
    }
  } catch {
    return none;
  }
  return none;
}

/**
 * Spec 052: em producao a criptografia de storage e obrigatoria.
 * off/ausente/invalido aborta o boot — arquivo novo nunca nasce em claro
 * por esquecimento de .env. Fora de producao, off continua permitido.
 */
export function assertStorageEncryptionForEnv(
  env: { mode?: string; key?: string; keyId?: string; previous?: string },
  nodeEnv: string | undefined,
): Keyring | null {
  const isProd = (nodeEnv ?? '').trim().toLowerCase() === 'production';
  const mode = (env.mode ?? '').trim().toLowerCase();
  if (isProd && mode !== 'on') {
    throw new Error(
      'Producao exige STORAGE_ENCRYPTION_MODE=on com STORAGE_ENCRYPTION_KEY valida ' +
        '(spec 052: nada e gravado em claro). Ver docs/criptografia-recuperacao.md.',
    );
  }
  return parseKeyring(env);
}
