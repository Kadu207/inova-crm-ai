import { BadRequestException } from '@nestjs/common';
import { Matches } from 'class-validator';
import { Prisma } from '../generated/prisma/client';

/**
 * Dinheiro sem float (Spec 071): entra como STRING decimal com exatamente
 * 2 casas ("1234.56"), nunca como number — o valor não viaja em ponto
 * flutuante nem no JSON. O backend converte para Decimal(15,2).
 * `number` (float) é rejeitado no DTO (regex de string) e de novo aqui,
 * para quem chamar o service direto.
 */
export const MONEY_STRING_REGEX = /^\d{1,13}\.\d{2}$/;
export const SIGNED_MONEY_STRING_REGEX = /^-?\d{1,13}\.\d{2}$/;

/** Decorator de DTO: dinheiro >= 0 como string decimal de 2 casas. */
export const IsMoneyString = () =>
  Matches(MONEY_STRING_REGEX, {
    message: 'valor monetário deve ser string decimal com 2 casas (ex.: "1234.56"), nunca number',
  });

/** Decorator de DTO: dinheiro com sinal (saldo inicial pode ser negativo). */
export const IsSignedMoneyString = () =>
  Matches(SIGNED_MONEY_STRING_REGEX, {
    message: 'valor monetário deve ser string decimal com 2 casas (ex.: "-1234.56"), nunca number',
  });

export function parseMoney(value: unknown, field: string): Prisma.Decimal {
  if (typeof value !== 'string' || !MONEY_STRING_REGEX.test(value)) {
    throw new BadRequestException(
      `${field} deve ser string decimal com 2 casas (ex.: "1234.56"); number/float não é aceito`,
    );
  }
  return new Prisma.Decimal(value);
}

export function parseSignedMoney(value: unknown, field: string): Prisma.Decimal {
  if (typeof value !== 'string' || !SIGNED_MONEY_STRING_REGEX.test(value)) {
    throw new BadRequestException(
      `${field} deve ser string decimal com 2 casas (ex.: "-1234.56"); number/float não é aceito`,
    );
  }
  return new Prisma.Decimal(value);
}

/**
 * Agência/conta: o backend nunca grava número completo. Se vier já
 * mascarado (com * ou • e no máximo 4 dígitos visíveis), mantém; se vier
 * número completo, mascara aqui guardando só os 4 últimos dígitos.
 */
export function maskAccountField(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  const alreadyMasked = /[*•]/.test(trimmed);
  if (alreadyMasked && digits.length <= 4) return trimmed;
  if (digits.length <= 4) return digits;
  return `****${digits.slice(-4)}`;
}
