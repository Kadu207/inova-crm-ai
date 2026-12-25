import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SetConfigDto } from './dto/config.dto';

/**
 * Spec 049 — /config mascarado, só ADMIN (controller), segredo distinto.
 * A máscara vale só na borda da API: a leitura interna (`get`, usada para
 * conferir a assinatura dos webhooks de entrada) continua devolvendo o
 * valor real, senão Chatwoot/n8n param de validar.
 */
export const CONFIG_SECRET_MASK = '********';

const SECRET_KEY_PATTERN = /(secret|token|password|passwd|api[-_]?key|credential|private[-_]?key)/i;

/** Segredos de webhook de entrada: um não pode ser igual ao outro. */
export const WEBHOOK_SECRET_CONFIG_KEYS = ['chatwootWebhookSecret', 'n8nWebhookSecret'] as const;

export function isSecretConfigKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

/** Mascara valor de chave de segredo e campo de segredo aninhado em objeto. */
export function maskConfigValue(key: string, value: unknown): unknown {
  if (isSecretConfigKey(key)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return maskNestedSecrets(value as Record<string, unknown>, true);
    }
    return value == null || value === '' ? value : CONFIG_SECRET_MASK;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return maskNestedSecrets(value as Record<string, unknown>, false);
  }
  return value;
}

function maskNestedSecrets(
  obj: Record<string, unknown>,
  parentIsSecret: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (parentIsSecret || isSecretConfigKey(k)) {
      out[k] =
        v && typeof v === 'object' && !Array.isArray(v)
          ? maskNestedSecrets(v as Record<string, unknown>, true)
          : v == null || v === ''
            ? v
            : CONFIG_SECRET_MASK;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = maskNestedSecrets(v as Record<string, unknown>, false);
    } else {
      out[k] = v;
    }
  }
  return out;
}

type ConfigRow = { key: string; value: unknown };

function maskRow<T extends ConfigRow>(row: T): T {
  return { ...row, value: maskConfigValue(row.key, row.value) };
}

/** Aceita JSON string ou `{ "secret": "..." }` (mesmo formato do webhook). */
function extractSecret(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && 'secret' in value) {
    const secret = (value as { secret: unknown }).secret;
    if (typeof secret === 'string' && secret.length > 0) return secret;
  }
  return null;
}

@Injectable()
export class TenantConfigService {
  constructor(private readonly prisma: PrismaService) {}

  /** Borda da API: nunca devolve segredo em claro. */
  async findAllMasked(tenantId: string) {
    const rows = await this.prisma.tenantConfig.findMany({ where: { tenantId } });
    return rows.map(maskRow);
  }

  /** Borda da API: nunca devolve segredo em claro. */
  async getMasked(tenantId: string, key: string) {
    const row = await this.get(tenantId, key);
    return row ? maskRow(row) : row;
  }

  /** Leitura interna (backend): valor real, ex. assinatura de webhook. */
  async get(tenantId: string, key: string) {
    return this.prisma.tenantConfig.findUnique({
      where: { tenantId_key: { tenantId, key } },
    });
  }

  async set(tenantId: string, dto: SetConfigDto) {
    if (isSecretConfigKey(dto.key) && extractSecret(dto.value) === CONFIG_SECRET_MASK) {
      throw new BadRequestException(
        'Valor mascarado não pode ser gravado; informe o segredo real ou não altere a chave',
      );
    }
    await this.assertDistinctWebhookSecret(tenantId, dto);
    const row = await this.prisma.tenantConfig.upsert({
      where: { tenantId_key: { tenantId, key: dto.key } },
      create: {
        tenantId,
        key: dto.key,
        value: dto.value as Prisma.InputJsonValue,
      },
      update: { value: dto.value as Prisma.InputJsonValue },
    });
    return maskRow(row);
  }

  /** Chatwoot e n8n com o mesmo segredo: vazando um, caem os dois. */
  private async assertDistinctWebhookSecret(tenantId: string, dto: SetConfigDto) {
    if (!(WEBHOOK_SECRET_CONFIG_KEYS as readonly string[]).includes(dto.key)) return;
    const incoming = extractSecret(dto.value);
    if (!incoming) return;
    const otherKey = WEBHOOK_SECRET_CONFIG_KEYS.find((k) => k !== dto.key);
    if (!otherKey) return;
    const other = await this.get(tenantId, otherKey);
    if (other && extractSecret(other.value) === incoming) {
      throw new BadRequestException(
        `Segredo de ${dto.key} precisa ser distinto do segredo de ${otherKey}`,
      );
    }
  }
}
