import { randomBytes } from 'node:crypto';
import {
  compressForStorage,
  decryptObject,
  encryptObject,
  isEncryptedObject,
  parseKeyring,
  assertStorageEncryptionForEnv,
} from './storage-crypto';

const keyA = randomBytes(32).toString('base64');
const keyB = randomBytes(32).toString('base64');

function ring(current = keyA, id = '2026-12', previous?: string) {
  return parseKeyring({
    mode: 'on',
    key: current,
    keyId: id,
    previous,
  });
}

describe('storage-crypto (envelope AES-256-GCM)', () => {
  it('round-trip devolve o original byte a byte e o guardado não contém o texto', () => {
    const plain = Buffer.from('segredo do cliente '.repeat(50));
    const sealed = encryptObject(plain, 'text/plain', ring());
    expect(isEncryptedObject(sealed)).toBe(true);
    expect(sealed.includes(Buffer.from('segredo do cliente'))).toBe(false);
    expect(decryptObject(sealed, ring()).equals(plain)).toBe(true);
  });

  it('chave anterior lê objeto antigo após rotação', () => {
    const plain = Buffer.from('foto antiga');
    const sealed = encryptObject(plain, 'image/jpeg', ring(keyA, '2026-12'));
    const rotated = ring(keyB, '2027-06', `2026-12:${keyA}`);
    expect(decryptObject(sealed, rotated).equals(plain)).toBe(true);
  });

  it('chave errada e adulteração falham sem devolver conteúdo', () => {
    const sealed = encryptObject(Buffer.from('dados'), 'text/plain', ring());
    expect(() => decryptObject(sealed, ring(keyB, 'outra'))).toThrow();
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => decryptObject(tampered, ring())).toThrow();
  });

  it('modo on sem chave válida é fail-closed; modo off não cifra', () => {
    expect(() => parseKeyring({ mode: 'on' })).toThrow(/STORAGE_ENCRYPTION_KEY/);
    expect(() => parseKeyring({ mode: 'on', key: 'curta', keyId: 'x' })).toThrow(/32 bytes/);
    expect(parseKeyring({ mode: 'off' })).toBeNull();
    expect(parseKeyring({})).toBeNull();
  });

  it('objeto legado sem cabeçalho não é tratado como cifrado', () => {
    expect(isEncryptedObject(Buffer.from('csv legado'))).toBe(false);
  });
});

describe('compressForStorage', () => {
  it('gzip reduz texto repetitivo e sinaliza o formato', async () => {
    const plain = Buffer.from('linha de csv repetida\n'.repeat(500));
    const out = await compressForStorage('tenant/bulk/x.csv', plain, 'text/csv');
    expect(out.encoding).toBe('gzip');
    expect(out.body.length).toBeLessThan(plain.length / 5);
  });

  it('foto JPEG grande é redimensionada/re-encodada no mesmo formato', async () => {
    const sharp = (await import('sharp')).default;
    const raw = Buffer.alloc(2400 * 1600 * 3);
    for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 37) % 251;
    const jpeg = await sharp(raw, { raw: { width: 2400, height: 1600, channels: 3 } })
      .jpeg({ quality: 96 })
      .toBuffer();
    const out = await compressForStorage('tenant/service-orders/1/foto.jpg', jpeg, 'image/jpeg');
    expect(out.encoding).toBe('image');
    expect(out.body.length).toBeLessThan(jpeg.length);
    const meta = await sharp(out.body).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(1920);
  });

  it('assinatura nunca é redimensionada', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({
      create: { width: 800, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const out = await compressForStorage('tenant/field/1/signature.png', png, 'image/png');
    expect(out.encoding).toBe('none');
    expect(out.body.equals(png)).toBe(true);
  });

  it('conteúdo já pequeno/comprimido fica como está', async () => {
    const small = Buffer.from('oi');
    const out = await compressForStorage('tenant/x.txt', small, 'text/plain');
    expect(out.encoding).toBe('none');
    expect(out.body.equals(small)).toBe(true);
  });
});

describe('storage encryption obrigatória em produção (spec 052)', () => {
  it('produção com mode=on e chave válida passa', () => {
    expect(() =>
      assertStorageEncryptionForEnv({ mode: 'on', key: keyA, keyId: '2026-12' }, 'production'),
    ).not.toThrow();
  });

  it.each([undefined, '', 'off', 'onn', 'true'])(
    'produção aborta com mode=%p (nada nasce em claro)',
    (mode) => {
      expect(() =>
        assertStorageEncryptionForEnv({ mode, key: keyA, keyId: '2026-12' }, 'production'),
      ).toThrow(/STORAGE_ENCRYPTION_MODE=on|produção/);
    },
  );

  it('produção mode=on sem chave aborta', () => {
    expect(() => assertStorageEncryptionForEnv({ mode: 'on' }, 'production')).toThrow(
      /STORAGE_ENCRYPTION_KEY/,
    );
  });

  it('modo desconhecido é erro em qualquer ambiente (typo não vira off)', () => {
    expect(() => parseKeyring({ mode: 'onn', key: keyA })).toThrow(/STORAGE_ENCRYPTION_MODE/);
  });

  it('dev/teste com off continua permitido', () => {
    expect(() => assertStorageEncryptionForEnv({ mode: 'off' }, 'development')).not.toThrow();
    expect(() => assertStorageEncryptionForEnv({}, 'test')).not.toThrow();
  });
});
