import { BadRequestException } from '@nestjs/common';
import { assertSafeOutboundUrl, isBlockedIp } from './outbound-url';

/** Spec 049 — SSRF: webhook de saída só https público, sem IP privado. */
describe('isBlockedIp (spec 049)', () => {
  it.each([
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '198.18.0.1',
    '192.0.2.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
  ])('bloqueia %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:2800:220:1:248:1893:25c8:1946'])(
    'libera público %s',
    (ip) => {
      expect(isBlockedIp(ip)).toBe(false);
    },
  );
});

describe('assertSafeOutboundUrl (spec 049)', () => {
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

  it('aceita https público com DNS público', async () => {
    const url = await assertSafeOutboundUrl('https://hooks.example.com/inova', publicDns);
    expect(url.hostname).toBe('hooks.example.com');
  });

  it.each([
    'http://hooks.example.com/inova',
    'https://127.0.0.1/hook',
    'https://10.0.0.5/hook',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://localhost/hook',
    'https://api.localhost/hook',
    'https://servidor.local/hook',
    'https://db.internal/hook',
    'https://intranet/hook',
    'https://hooks.example.com:8443/hook',
    'https://user:pass@hooks.example.com/hook',
    'ftp://hooks.example.com/hook',
    'não é url',
  ])('recusa %s', async (raw) => {
    await expect(assertSafeOutboundUrl(raw, publicDns)).rejects.toThrow(BadRequestException);
  });

  it('recusa hostname cujo DNS resolve para IP privado', async () => {
    const privateDns = async () => [{ address: '192.168.0.10', family: 4 }];
    await expect(assertSafeOutboundUrl('https://hooks.example.com/x', privateDns)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('recusa se qualquer endereço do DNS for privado (A público + AAAA privado)', async () => {
    const mixedDns = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: 'fd00::1', family: 6 },
    ];
    await expect(assertSafeOutboundUrl('https://hooks.example.com/x', mixedDns)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('fail-closed quando o DNS não resolve', async () => {
    const failingDns = async (): Promise<never> => {
      throw new Error('ENOTFOUND');
    };
    await expect(assertSafeOutboundUrl('https://hooks.example.com/x', failingDns)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('IP público literal não precisa de DNS', async () => {
    const failingDns = async (): Promise<never> => {
      throw new Error('não deveria consultar DNS');
    };
    const url = await assertSafeOutboundUrl('https://93.184.216.34/hook', failingDns);
    expect(url.hostname).toBe('93.184.216.34');
  });
});
