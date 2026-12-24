import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Endereço do cliente gravado como snapshot na proposta/OS.
 * A consulta de CEP só facilita o preenchimento; a validação que vale é
 * esta, no backend, mesmo se a tela mandar valor digitado manualmente.
 */
export class ClientAddressDto {
  @ApiPropertyOptional({ description: 'CEP do cliente (00000-000 ou 00000000)' })
  @IsOptional()
  @IsString()
  @MaxLength(9)
  clientPostalCode?: string;

  @ApiPropertyOptional({ description: 'Logradouro do cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  clientAddressLine?: string;

  @ApiPropertyOptional({ description: 'Número do endereço do cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  clientAddressNumber?: string;

  @ApiPropertyOptional({ description: 'Complemento do endereço do cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  clientAddressComplement?: string;

  @ApiPropertyOptional({ description: 'Bairro do cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  clientNeighborhood?: string;

  @ApiPropertyOptional({ description: 'Cidade do cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  clientCity?: string;

  @ApiPropertyOptional({ description: 'UF do cliente (ex.: MG)' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  clientState?: string;
}

export type ClientAddressInput = Partial<Record<keyof ClientAddressDto, string | undefined>>;

export type NormalizedClientAddress = Partial<Record<keyof ClientAddressDto, string | null>>;

const BRAZILIAN_STATES = new Set([
  'AC',
  'AL',
  'AP',
  'AM',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MT',
  'MS',
  'MG',
  'PA',
  'PB',
  'PR',
  'PE',
  'PI',
  'RJ',
  'RN',
  'RS',
  'RO',
  'RR',
  'SC',
  'SP',
  'SE',
  'TO',
]);

export function normalizePostalCode(value: string): string {
  const trimmed = value.trim();
  if (!/^\d{5}-?\d{3}$/.test(trimmed)) {
    throw new BadRequestException('Informe um CEP válido com 8 dígitos (ex.: 36400-000).');
  }
  const digits = trimmed.replace('-', '');
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
}

function clean(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Normaliza só os campos enviados: `undefined` preserva o valor atual em
 * edição parcial; string vazia limpa o campo. CEP é gravado formatado e UF
 * precisa ser uma das 27 — regra no backend, nunca só na tela.
 */
export function normalizeClientAddress(dto: ClientAddressInput): NormalizedClientAddress {
  const normalized: NormalizedClientAddress = {};

  const postalCode = clean(dto.clientPostalCode);
  if (postalCode !== undefined) {
    normalized.clientPostalCode = postalCode === null ? null : normalizePostalCode(postalCode);
  }

  const addressLine = clean(dto.clientAddressLine);
  if (addressLine !== undefined) normalized.clientAddressLine = addressLine;

  const addressNumber = clean(dto.clientAddressNumber);
  if (addressNumber !== undefined) normalized.clientAddressNumber = addressNumber;

  const addressComplement = clean(dto.clientAddressComplement);
  if (addressComplement !== undefined) {
    normalized.clientAddressComplement = addressComplement;
  }

  const neighborhood = clean(dto.clientNeighborhood);
  if (neighborhood !== undefined) normalized.clientNeighborhood = neighborhood;

  const city = clean(dto.clientCity);
  if (city !== undefined) normalized.clientCity = city;

  const state = clean(dto.clientState);
  if (state !== undefined) {
    if (state === null) {
      normalized.clientState = null;
    } else {
      const uf = state.toUpperCase();
      if (!BRAZILIAN_STATES.has(uf)) {
        throw new BadRequestException('Informe uma UF válida (ex.: MG).');
      }
      normalized.clientState = uf;
    }
  }

  return normalized;
}

/** Linha única para PDF/aceite: "Rua X, 123 — Centro, Cidade/MG, CEP 36400-000". */
export function formatClientAddress(address: {
  clientPostalCode?: string | null;
  clientAddressLine?: string | null;
  clientAddressNumber?: string | null;
  clientAddressComplement?: string | null;
  clientNeighborhood?: string | null;
  clientCity?: string | null;
  clientState?: string | null;
}): string | null {
  const street = [address.clientAddressLine, address.clientAddressNumber]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(', ');
  const cityState = [address.clientCity, address.clientState]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join('/');
  const parts = [
    street || null,
    address.clientAddressComplement?.trim() || null,
    address.clientNeighborhood?.trim() || null,
    cityState || null,
    address.clientPostalCode ? `CEP ${address.clientPostalCode}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' — ') : null;
}
