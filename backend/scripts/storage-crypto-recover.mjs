#!/usr/bin/env node
/**
 * Recuperação de arquivo cifrado fora da API (spec 042).
 * Uso:
 *   STORAGE_ENCRYPTION_KEY=<base64> STORAGE_ENCRYPTION_KEY_ID=2026-12 \
 *     node backend/scripts/storage-crypto-recover.mjs verify <arquivo>
 *     node backend/scripts/storage-crypto-recover.mjs decrypt <arquivo> <saida>
 *     node backend/scripts/storage-crypto-recover.mjs encrypt <arquivo> <saida>
 * Chaves anteriores: STORAGE_ENCRYPTION_KEYS_PREVIOUS=id:base64,id2:base64
 * Sem a chave-mestra o arquivo é irrecuperável por desenho.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const MAGIC = Buffer.from('INOVAENC', 'ascii');
const VERSION = 1;

function parseKey(value, label) {
  const key = Buffer.from((value ?? '').trim(), 'base64');
  if (key.length !== 32) throw new Error(`${label} deve ser base64 de 32 bytes (AES-256)`);
  return key;
}

function keyring() {
  if (!process.env.STORAGE_ENCRYPTION_KEY) {
    throw new Error(
      'Defina STORAGE_ENCRYPTION_KEY (base64, 32 bytes) — sem ela não há recuperação',
    );
  }
  const currentId = process.env.STORAGE_ENCRYPTION_KEY_ID?.trim() || 'default';
  const keys = new Map([
    [currentId, parseKey(process.env.STORAGE_ENCRYPTION_KEY, 'STORAGE_ENCRYPTION_KEY')],
  ]);
  for (const part of (process.env.STORAGE_ENCRYPTION_KEYS_PREVIOUS ?? '').split(',')) {
    const t = part.trim();
    if (!t) continue;
    const sep = t.indexOf(':');
    if (sep <= 0) throw new Error('STORAGE_ENCRYPTION_KEYS_PREVIOUS deve ser id:base64,id2:base64');
    keys.set(
      t.slice(0, sep).trim(),
      parseKey(t.slice(sep + 1), 'STORAGE_ENCRYPTION_KEYS_PREVIOUS'),
    );
  }
  return { currentId, keys };
}

function seal(header, payload) {
  const hb = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(hb.length, 0);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), len, hb, payload]);
}

function encrypt(body, ring) {
  const master = ring.keys.get(ring.currentId);
  const dek = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  const payload = Buffer.concat([cipher.update(body), cipher.final()]);
  const dekIv = randomBytes(12);
  const wrap = createCipheriv('aes-256-gcm', master, dekIv);
  const wrappedDek = Buffer.concat([wrap.update(dek), wrap.final()]);
  return seal(
    {
      v: VERSION,
      alg: 'aes-256-gcm',
      keyId: ring.currentId,
      contentType: 'application/octet-stream',
      encoding: 'none',
      originalBytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      dekIv: dekIv.toString('base64'),
      wrappedDek: wrappedDek.toString('base64'),
      dekTag: wrap.getAuthTag().toString('base64'),
    },
    payload,
  );
}

function decrypt(body, ring) {
  if (body.length <= MAGIC.length + 5 || !body.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Arquivo sem envelope INOVAENC (legado em claro ou formato desconhecido)');
  }
  if (body[MAGIC.length] !== VERSION)
    throw new Error(`Versão de envelope não suportada: ${body[MAGIC.length]}`);
  const headerLen = body.readUInt32BE(MAGIC.length + 1);
  const start = MAGIC.length + 5;
  const header = JSON.parse(body.subarray(start, start + headerLen).toString('utf8'));
  const payload = body.subarray(start + headerLen);
  let plain;
  if (header.alg === 'none') {
    plain = Buffer.from(payload);
  } else {
    const master = ring.keys.get(header.keyId);
    if (!master) throw new Error(`Chave-mestra "${header.keyId}" indisponível (atual ou anterior)`);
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
    throw new Error('Integridade falhou (SHA-256): arquivo adulterado ou corrompido');
  }
  return { header, plain: header.encoding === 'gzip' ? gunzipSync(plain) : plain };
}

const [cmd, input, output] = process.argv.slice(2);
try {
  if (!['verify', 'decrypt', 'encrypt'].includes(cmd) || !input || (cmd !== 'verify' && !output)) {
    console.error('Uso: storage-crypto-recover.mjs verify|decrypt|encrypt <arquivo> [saida]');
    process.exit(2);
  }
  const ring = keyring();
  const body = readFileSync(input);
  if (cmd === 'encrypt') {
    writeFileSync(output, encrypt(body, ring));
    console.log(`ENCRYPT_OK keyId=${ring.currentId} bytes=${body.length}`);
  } else {
    const { header, plain } = decrypt(body, ring);
    if (cmd === 'verify') {
      console.log(
        `VERIFY_OK keyId=${header.keyId ?? '-'} contentType=${header.contentType} encoding=${header.encoding} originalBytes=${header.originalBytes} recoveredBytes=${plain.length}`,
      );
    } else {
      writeFileSync(output, plain);
      console.log(`DECRYPT_OK bytes=${plain.length} -> ${output}`);
    }
  }
} catch (err) {
  console.error(`FALHA: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
