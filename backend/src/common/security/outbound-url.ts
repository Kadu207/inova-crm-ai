import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';

/**
 * Spec 049 — anti-SSRF para URL de saída informada pelo usuário (webhook).
 * Só https público: sem credencial embutida, porta 443, hostname com TLD,
 * IP literal e todo endereço resolvido fora de faixas privadas/reservadas.
 * Fail-closed: DNS que não resolve recusa a URL.
 *
 * Resíduo: entre esta resolução e o fetch, DNS malicioso pode trocar o
 * endereço (rebinding TOCTOU). Fechar exige fixar o IP validado no agente
 * HTTP — registrado na spec como próximo passo.
 */

export type DnsResolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

const defaultResolver: DnsResolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home', '.corp', '.lan'];

export async function assertSafeOutboundUrl(
  raw: string,
  resolve: DnsResolver = defaultResolver,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException('URL de webhook inválida');
  }
  if (url.protocol !== 'https:') {
    throw new BadRequestException('URL de webhook precisa ser https');
  }
  if (url.username || url.password) {
    throw new BadRequestException('URL de webhook não pode ter credencial embutida');
  }
  if (url.port && url.port !== '443') {
    throw new BadRequestException('URL de webhook só pode usar a porta 443');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || BLOCKED_SUFFIXES.some((s) => hostname.endsWith(s))) {
    throw new BadRequestException('URL de webhook aponta para destino interno');
  }

  if (isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new BadRequestException('URL de webhook aponta para IP privado ou reservado');
    }
    return url;
  }

  if (!hostname.includes('.')) {
    throw new BadRequestException('URL de webhook precisa de hostname público com domínio');
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await resolve(hostname);
  } catch {
    throw new BadRequestException('URL de webhook: hostname não resolve');
  }
  if (addresses.length === 0 || addresses.some((a) => isBlockedIp(a.address))) {
    throw new BadRequestException('URL de webhook resolve para IP privado ou reservado');
  }
  return url;
}

/** IP privado, loopback, link-local, CGNAT, documentação, multicast ou reservado. */
export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip.toLowerCase());
  return true; // não é IP: fail-closed para quem chama com endereço resolvido
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // "esta rede", RFC1918, loopback
  if (a === 169 && b === 254) return true; // link-local (incl. metadata 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reservado + broadcast
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const zone = ip.split('%')[0];
  // IPv4 mapeado/compatível: vale a regra do IPv4 embutido.
  const mapped = zone.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIpv4(mapped[1]);
  // Forma hex que o parser de URL normaliza: ::ffff:7f00:1 = 127.0.0.1.
  const mappedHex = zone.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return isBlockedIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  if (zone === '::' || zone === '::1') return true; // não especificado, loopback
  const first = zone.split(':')[0];
  const head = first === '' ? 0 : parseInt(first, 16);
  if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((head & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (zone.startsWith('2001:db8:') || zone === '2001:db8::') return true; // documentação
  if (zone.startsWith('64:ff9b:')) return true; // NAT64 pode embutir IPv4 interno
  return false;
}
