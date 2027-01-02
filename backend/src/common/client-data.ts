import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ClientType, PaymentFeeBearer, PaymentMethod, Prisma } from '../generated/prisma/client';
import { ClientAddressDto } from './client-address';

/**
 * Spec 072 — snapshot dos dados do cliente (PF/PJ) e da forma de pagamento
 * na proposta/OS. Toda a regra é do backend: validação de documento,
 * telefone/WhatsApp, portão de completude e simulação da taxa da máquina.
 * O frontend só apresenta e chama a API.
 */

export class PaymentOptionDto {
  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(21)
  installments?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  cardFeePercent?: number | null;
  @ApiPropertyOptional({ enum: PaymentFeeBearer, nullable: true })
  @IsOptional()
  @IsEnum(PaymentFeeBearer)
  feeBearer?: PaymentFeeBearer | null;
}

export class ClientDataDto extends ClientAddressDto {
  @ApiPropertyOptional({ enum: ClientType, description: 'PF ou PJ', nullable: true })
  @IsOptional()
  @IsEnum(ClientType)
  clientType?: ClientType | null;

  @ApiPropertyOptional({ description: 'Nome (PF) ou razão social (PJ)', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  clientName?: string | null;

  @ApiPropertyOptional({
    description: 'CPF (PF) ou CNPJ (PJ), validado no backend',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  clientDocument?: string | null;

  @ApiPropertyOptional({ description: 'Contato responsável (obrigatório PJ)', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  clientContactName?: string | null;

  @ApiPropertyOptional({ description: 'Telefone com DDD', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  clientPhone?: string | null;

  @ApiPropertyOptional({ description: 'WhatsApp celular com DDD + 9', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  clientWhatsapp?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(320)
  clientEmail?: string | null;

  @ApiPropertyOptional({ enum: PaymentMethod, nullable: true })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod | null;

  @ApiPropertyOptional({ description: 'Parcelas (crédito/boleto 1–21)', nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(21)
  paymentInstallments?: number | null;

  @ApiPropertyOptional({
    description: 'Taxa da máquina em % (só diretor/gestor altera)',
    nullable: true,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  paymentCardFeePercent?: number | null;

  @ApiPropertyOptional({ enum: PaymentFeeBearer, nullable: true })
  @IsOptional()
  @IsEnum(PaymentFeeBearer)
  paymentFeeBearer?: PaymentFeeBearer | null;

  @ApiPropertyOptional({
    type: [PaymentOptionDto],
    description: 'Pelo menos dois meios distintos (spec 073)',
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => PaymentOptionDto)
  paymentOptions?: PaymentOptionDto[] | null;
}

export const CLIENT_DATA_FIELDS = [
  'clientType',
  'clientName',
  'clientDocument',
  'clientContactName',
  'clientPhone',
  'clientWhatsapp',
  'clientEmail',
  'clientPostalCode',
  'clientAddressLine',
  'clientAddressNumber',
  'clientAddressComplement',
  'clientNeighborhood',
  'clientCity',
  'clientState',
] as const;

export const PAYMENT_FIELDS = [
  'paymentMethod',
  'paymentInstallments',
  'paymentCardFeePercent',
  'paymentFeeBearer',
  'paymentTerms',
  'paymentOptions',
] as const;

export type ClientSnapshot = {
  clientType?: ClientType | string | null;
  clientName?: string | null;
  clientDocument?: string | null;
  clientContactName?: string | null;
  clientPhone?: string | null;
  clientWhatsapp?: string | null;
  clientEmail?: string | null;
  clientPostalCode?: string | null;
  clientAddressLine?: string | null;
  clientAddressNumber?: string | null;
  clientAddressComplement?: string | null;
  clientNeighborhood?: string | null;
  clientCity?: string | null;
  clientState?: string | null;
  paymentMethod?: PaymentMethod | string | null;
  paymentInstallments?: number | null;
  paymentCardFeePercent?: Prisma.Decimal | number | string | null;
  paymentFeeBearer?: PaymentFeeBearer | string | null;
  paymentOptions?: unknown;
};

// ─── Documento ───────────────────────────────────────────────────────────────

function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

export function isValidCpf(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  const nums = digits.split('').map(Number);
  for (const length of [9, 10]) {
    const sum = nums
      .slice(0, length)
      .reduce((acc, digit, index) => acc + digit * (length + 1 - index), 0);
    const check = (sum * 10) % 11;
    if ((check === 10 ? 0 : check) !== nums[length]) return false;
  }
  return true;
}

/**
 * CNPJ numérico e alfanumérico (novo formato da Receita): os 12 primeiros
 * caracteres podem ser letras/dígitos e o valor de cada um é ASCII − 48;
 * os dois dígitos verificadores seguem numéricos.
 */
export function isValidCnpj(value: string): boolean {
  const clean = value.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (clean.length !== 14 || /^([0-9A-Z])\1{13}$/.test(clean)) return false;
  if (!/^\d{2}$/.test(clean.slice(12))) return false;
  const values = clean.split('').map((char) => char.charCodeAt(0) - 48);
  const weightsList = [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ];
  for (let round = 0; round < 2; round += 1) {
    const sum = weightsList[round].reduce((acc, weight, index) => acc + values[index] * weight, 0);
    const rest = sum % 11;
    const check = rest < 2 ? 0 : 11 - rest;
    if (check !== values[12 + round]) return false;
  }
  return true;
}

export function formatDocument(value: string): string {
  const clean = value.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (clean.length === 11 && /^\d+$/.test(clean)) {
    return `${clean.slice(0, 3)}.${clean.slice(3, 6)}.${clean.slice(6, 9)}-${clean.slice(9)}`;
  }
  if (clean.length === 14) {
    return `${clean.slice(0, 2)}.${clean.slice(2, 5)}.${clean.slice(5, 8)}/${clean.slice(8, 12)}-${clean.slice(12)}`;
  }
  return value.trim();
}

/** Máscara para lista/VIEWER/público: mantém só pontas, nunca o miolo. */
export function maskDocument(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = value.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (clean.length === 11) return `***.***.${clean.slice(6, 9)}-**`;
  if (clean.length === 14) return `**.***.${clean.slice(5, 8)}/****-**`;
  return '***';
}

// ─── Telefone / WhatsApp / e-mail ────────────────────────────────────────────

const VALID_DDD = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43,
  44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77,
  79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/** Dígitos nacionais (sem +55) ou null se não parece telefone BR. */
export function phoneDigits(value: string): string | null {
  let digits = onlyDigits(value);
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  if (!VALID_DDD.has(Number(digits.slice(0, 2)))) return null;
  return digits;
}

export function isValidPhone(value: string): boolean {
  const digits = phoneDigits(value);
  if (!digits) return false;
  // Celular: 11 dígitos com 9; fixo: 10 dígitos começando 2–5.
  return digits.length === 11 ? digits[2] === '9' : ['2', '3', '4', '5'].includes(digits[2]);
}

export function isValidWhatsapp(value: string): boolean {
  const digits = phoneDigits(value);
  return !!digits && digits.length === 11 && digits[2] === '9';
}

export function formatPhone(value: string): string {
  const digits = phoneDigits(value);
  if (!digits) return value.trim();
  const ddd = digits.slice(0, 2);
  const rest = digits.slice(2);
  return rest.length === 9
    ? `(${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`
    : `(${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
}

/**
 * Máscara de telefone/WhatsApp: mantém o DDD e os 2 últimos dígitos, oculta o
 * miolo (ex. "(31) 9****-**88"). Não reconhecido → "***"; vazio → null.
 */
export function maskPhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = phoneDigits(value);
  if (!digits) return '***';
  const ddd = digits.slice(0, 2);
  const last2 = digits.slice(-2);
  // Celular (DDD + 9 + 8) mantém o 9 inicial; fixo (DDD + 8) só as pontas.
  return digits.length === 11 ? `(${ddd}) ${digits[2]}****-**${last2}` : `(${ddd}) ****-**${last2}`;
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

// ─── Normalização (campo informado precisa ser válido; vazio limpa) ─────────

export type NormalizedClientData = Partial<{
  clientType: ClientType | null;
  clientName: string | null;
  clientDocument: string | null;
  clientContactName: string | null;
  clientPhone: string | null;
  clientWhatsapp: string | null;
  clientEmail: string | null;
}>;

function cleanText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Normaliza só os campos enviados (`undefined` preserva, `null`/vazio
 * limpa). Formato inválido é 400 já no rascunho — incompleto pode, errado
 * não. `mergedType` é o tipo resultante (dto ou atual) para casar PF/PJ
 * com o documento quando só um dos dois vem no PATCH.
 */
export function normalizeClientData(
  dto: Partial<Record<keyof NormalizedClientData, string | null | undefined>>,
  mergedType?: ClientType | string | null,
): NormalizedClientData {
  const normalized: NormalizedClientData = {};

  if (dto.clientType !== undefined) {
    normalized.clientType = (dto.clientType as ClientType | null) ?? null;
  }
  const type = dto.clientType !== undefined ? dto.clientType : mergedType;

  const name = cleanText(dto.clientName);
  if (name !== undefined) normalized.clientName = name;

  const document = cleanText(dto.clientDocument);
  if (document !== undefined) {
    if (document === null) {
      normalized.clientDocument = null;
    } else if (type === ClientType.PF) {
      if (!isValidCpf(document)) {
        throw new BadRequestException('Informe um CPF válido para cliente PF.');
      }
      normalized.clientDocument = formatDocument(document);
    } else if (type === ClientType.PJ) {
      if (!isValidCnpj(document)) {
        throw new BadRequestException('Informe um CNPJ válido para cliente PJ.');
      }
      normalized.clientDocument = formatDocument(document);
    } else if (isValidCpf(document) || isValidCnpj(document)) {
      normalized.clientDocument = formatDocument(document);
    } else {
      throw new BadRequestException('Informe um CPF ou CNPJ válido.');
    }
  } else if (dto.clientType && dto.clientType !== mergedType) {
    // Trocou PF↔PJ sem mandar documento: o documento atual é conferido no
    // portão e na validação do snapshot mesclado (assertSnapshotFormats).
  }

  const contactName = cleanText(dto.clientContactName);
  if (contactName !== undefined) normalized.clientContactName = contactName;

  const phone = cleanText(dto.clientPhone);
  if (phone !== undefined) {
    if (phone !== null && !isValidPhone(phone)) {
      throw new BadRequestException('Informe um telefone válido com DDD.');
    }
    normalized.clientPhone = phone === null ? null : formatPhone(phone);
  }

  const whatsapp = cleanText(dto.clientWhatsapp);
  if (whatsapp !== undefined) {
    if (whatsapp !== null && !isValidWhatsapp(whatsapp)) {
      throw new BadRequestException('Informe um WhatsApp válido: celular com DDD + 9.');
    }
    normalized.clientWhatsapp = whatsapp === null ? null : formatPhone(whatsapp);
  }

  const email = cleanText(dto.clientEmail);
  if (email !== undefined) {
    if (email !== null && !isValidEmail(email)) {
      throw new BadRequestException('Informe um e-mail válido.');
    }
    normalized.clientEmail = email === null ? null : email.toLowerCase();
  }

  return normalized;
}

/** Snapshot mesclado não pode ficar com documento incompatível com PF/PJ. */
export function assertSnapshotFormats(snapshot: ClientSnapshot): void {
  if (snapshot.clientDocument && snapshot.clientType === ClientType.PF) {
    if (!isValidCpf(snapshot.clientDocument)) {
      throw new BadRequestException('Informe um CPF válido para cliente PF.');
    }
  }
  if (snapshot.clientDocument && snapshot.clientType === ClientType.PJ) {
    if (!isValidCnpj(snapshot.clientDocument)) {
      throw new BadRequestException('Informe um CNPJ válido para cliente PJ.');
    }
  }
}

// ─── Portão de completude ────────────────────────────────────────────────────

export const CLIENT_FIELD_LABEL: Record<string, string> = {
  clientType: 'tipo do cliente (PF/PJ)',
  clientName: 'nome/razão social',
  clientDocument: 'CPF/CNPJ válido',
  clientContactName: 'contato responsável',
  clientPhone: 'telefone',
  clientWhatsapp: 'WhatsApp',
  clientEmail: 'e-mail',
  clientPostalCode: 'CEP',
  clientAddressLine: 'logradouro',
  clientAddressNumber: 'número do endereço (ou S/N)',
  clientNeighborhood: 'bairro',
  clientCity: 'cidade',
  clientState: 'UF',
  paymentMethod: 'forma de pagamento',
  paymentOptions: 'pelo menos dois meios de pagamento distintos',
  paymentCardFeePercent: 'taxa da máquina (informada por diretor/gestor)',
  paymentInstallments: 'número de parcelas',
};

function blank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && !value.trim());
}

/**
 * Campos que impedem submit/aprovação/envio. Telefone E WhatsApp são
 * obrigatórios (decisão de Carlos). Crédito/débito exigem a taxa da
 * máquina informada — pode ser 0 explícito, nunca presumida.
 */
export function missingClientFields(snapshot: ClientSnapshot): string[] {
  const missing: string[] = [];
  if (blank(snapshot.clientType)) missing.push('clientType');
  if (blank(snapshot.clientName)) missing.push('clientName');
  if (
    blank(snapshot.clientDocument) ||
    (snapshot.clientType === ClientType.PF && !isValidCpf(snapshot.clientDocument as string)) ||
    (snapshot.clientType === ClientType.PJ && !isValidCnpj(snapshot.clientDocument as string)) ||
    (!snapshot.clientType &&
      !isValidCpf(snapshot.clientDocument as string) &&
      !isValidCnpj(snapshot.clientDocument as string))
  ) {
    missing.push('clientDocument');
  }
  if (snapshot.clientType === ClientType.PJ && blank(snapshot.clientContactName)) {
    missing.push('clientContactName');
  }
  if (blank(snapshot.clientPhone) || !isValidPhone(snapshot.clientPhone as string)) {
    missing.push('clientPhone');
  }
  if (blank(snapshot.clientWhatsapp) || !isValidWhatsapp(snapshot.clientWhatsapp as string)) {
    missing.push('clientWhatsapp');
  }
  if (blank(snapshot.clientEmail) || !isValidEmail(snapshot.clientEmail as string)) {
    missing.push('clientEmail');
  }
  for (const field of [
    'clientPostalCode',
    'clientAddressLine',
    'clientAddressNumber',
    'clientNeighborhood',
    'clientCity',
    'clientState',
  ] as const) {
    if (blank(snapshot[field])) missing.push(field);
  }
  const options = effectivePaymentOptions(snapshot);
  if (options.length < 2) missing.push('paymentOptions');
  if (
    options.some(
      (o) =>
        (o.method === PaymentMethod.CREDIT_CARD || o.method === PaymentMethod.DEBIT_CARD) &&
        (o.cardFeePercent === null || o.cardFeePercent === undefined),
    )
  )
    missing.push('paymentCardFeePercent');
  if (
    options.some(
      (o) =>
        (o.method === PaymentMethod.CREDIT_CARD || o.method === PaymentMethod.BOLETO) &&
        (!Number.isInteger(o.installments ?? 1) ||
          (o.installments ?? 1) < 1 ||
          (o.installments ?? 1) > 21),
    )
  )
    missing.push('paymentInstallments');
  return missing;
}

export function assertClientComplete(snapshot: ClientSnapshot): void {
  const missing = missingClientFields(snapshot);
  if (missing.length > 0) {
    const labels = missing.map((field) => CLIENT_FIELD_LABEL[field] ?? field);
    throw new BadRequestException(
      `Dados do cliente incompletos para esta etapa. Falta informar: ${labels.join(', ')}.`,
    );
  }
}

// ─── Pagamento / simulação da taxa da máquina ────────────────────────────────

export type PaymentSimulation = {
  method: string;
  installments: number;
  feePercent: string | null;
  feeBearer: string | null;
  baseTotal: string;
  feeValue: string;
  customerTotal: string;
  installmentValue: string;
  lastInstallmentValue: string;
  companyNet: string;
};

function cents(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Simulação calculada no backend, em centavos (half-up). Quem absorve:
 * CLIENT ⇒ total do cliente = base/(1−taxa) e líquido = base;
 * COMPANY ⇒ cliente paga a base e líquido = base×(1−taxa).
 * Parcelas iguais com a última absorvendo o resto dos centavos.
 */
export function computePaymentSimulation(input: {
  totalValue: Prisma.Decimal | number | string;
  paymentMethod?: PaymentMethod | string | null;
  paymentInstallments?: number | null;
  paymentCardFeePercent?: Prisma.Decimal | number | string | null;
  paymentFeeBearer?: PaymentFeeBearer | string | null;
}): PaymentSimulation | null {
  if (!input.paymentMethod) return null;
  const base = cents(new Prisma.Decimal(input.totalValue));
  const isCard =
    input.paymentMethod === PaymentMethod.CREDIT_CARD ||
    input.paymentMethod === PaymentMethod.DEBIT_CARD;
  const installments =
    input.paymentMethod === PaymentMethod.CREDIT_CARD ||
    input.paymentMethod === PaymentMethod.BOLETO
      ? Math.min(21, Math.max(1, input.paymentInstallments ?? 1))
      : 1;
  const feePercent =
    isCard && input.paymentCardFeePercent !== null && input.paymentCardFeePercent !== undefined
      ? new Prisma.Decimal(input.paymentCardFeePercent)
      : null;
  const bearer = isCard ? (input.paymentFeeBearer ?? PaymentFeeBearer.COMPANY) : null;

  let customerTotal = base;
  let companyNet = base;
  let feeValue = new Prisma.Decimal(0);
  if (isCard && feePercent && !feePercent.isZero()) {
    const rate = feePercent.div(100);
    if (bearer === PaymentFeeBearer.CLIENT) {
      customerTotal = cents(base.div(new Prisma.Decimal(1).sub(rate)));
      feeValue = cents(customerTotal.sub(base));
      companyNet = base;
    } else {
      feeValue = cents(base.mul(rate));
      companyNet = cents(base.sub(feeValue));
      customerTotal = base;
    }
  }

  const installmentValue = cents(customerTotal.div(installments));
  const lastInstallmentValue = cents(customerTotal.sub(installmentValue.mul(installments - 1)));

  return {
    method: input.paymentMethod,
    installments,
    feePercent: feePercent ? feePercent.toFixed(2) : null,
    feeBearer: bearer,
    baseTotal: base.toFixed(2),
    feeValue: feeValue.toFixed(2),
    customerTotal: customerTotal.toFixed(2),
    installmentValue: installmentValue.toFixed(2),
    lastInstallmentValue: lastInstallmentValue.toFixed(2),
    companyNet: companyNet.toFixed(2),
  };
}

export type PaymentOption = {
  method: PaymentMethod;
  installments: number;
  cardFeePercent: number | null;
  feeBearer: PaymentFeeBearer | null;
};
const isCardMethod = (m: string) =>
  m === PaymentMethod.CREDIT_CARD || m === PaymentMethod.DEBIT_CARD;
const canInstall = (m: string) => m === PaymentMethod.CREDIT_CARD || m === PaymentMethod.BOLETO;
export function normalizePaymentOptions(input: unknown): PaymentOption[] | null {
  if (input === null || input === undefined || input === Prisma.DbNull) return null;
  if (!Array.isArray(input)) throw new BadRequestException('paymentOptions deve ser uma lista.');
  if (input.length > 6) throw new BadRequestException('No máximo seis meios de pagamento.');
  const seen = new Set<string>();
  const out: PaymentOption[] = [];
  for (const raw of input) {
    const o = raw as Record<string, unknown>;
    const method = o?.method as PaymentMethod;
    if (!Object.values(PaymentMethod).includes(method))
      throw new BadRequestException('Meio de pagamento inválido.');
    if (seen.has(method)) throw new BadRequestException('Meios de pagamento devem ser distintos.');
    seen.add(method);
    const installments = canInstall(method) ? Number(o.installments ?? 1) : 1;
    if (!Number.isInteger(installments) || installments < 1 || installments > 21)
      throw new BadRequestException('Parcelas devem ser de 1 a 21.');
    if (
      !canInstall(method) &&
      o.installments !== undefined &&
      o.installments !== null &&
      Number(o.installments) !== 1
    )
      throw new BadRequestException('Esta forma de pagamento é em parcela única.');
    const fee =
      isCardMethod(method) && o.cardFeePercent !== null && o.cardFeePercent !== undefined
        ? Number(o.cardFeePercent)
        : null;
    if (fee !== null && (!Number.isFinite(fee) || fee < 0 || fee > 50))
      throw new BadRequestException('Taxa da máquina inválida.');
    if (!isCardMethod(method) && o.cardFeePercent !== null && o.cardFeePercent !== undefined)
      throw new BadRequestException('Taxa da máquina só se aplica a cartão de crédito/débito.');
    out.push({
      method,
      installments,
      cardFeePercent: fee,
      feeBearer: isCardMethod(method)
        ? ((o.feeBearer as PaymentFeeBearer) ?? PaymentFeeBearer.COMPANY)
        : null,
    });
  }
  return out;
}
export function effectivePaymentOptions(snapshot: ClientSnapshot): PaymentOption[] {
  const normalized = (() => {
    try {
      return normalizePaymentOptions(snapshot.paymentOptions);
    } catch {
      return null;
    }
  })();
  if (normalized && normalized.length) return normalized;
  if (!snapshot.paymentMethod) return [];
  return (
    normalizePaymentOptions([
      {
        method: snapshot.paymentMethod,
        installments: snapshot.paymentInstallments,
        cardFeePercent:
          snapshot.paymentCardFeePercent === null || snapshot.paymentCardFeePercent === undefined
            ? null
            : Number(snapshot.paymentCardFeePercent),
        feeBearer: snapshot.paymentFeeBearer,
      },
    ]) ?? []
  );
}
export function legacyFromOptions(options: PaymentOption[] | null) {
  const first = options?.[0];
  return {
    paymentOptions: options ?? Prisma.DbNull,
    paymentMethod: first?.method ?? null,
    paymentInstallments: first?.installments ?? null,
    paymentCardFeePercent: first?.cardFeePercent ?? null,
    paymentFeeBearer: first?.feeBearer ?? null,
  };
}
export function computePaymentSimulations(
  totalValue: Prisma.Decimal | number | string,
  snapshot: ClientSnapshot,
): PaymentSimulation[] {
  return effectivePaymentOptions(snapshot)
    .map((o) =>
      computePaymentSimulation({
        totalValue,
        paymentMethod: o.method,
        paymentInstallments: o.installments,
        paymentCardFeePercent: o.cardFeePercent,
        paymentFeeBearer: o.feeBearer,
      })!,
    )
    .filter(Boolean);
}

/** Valida a configuração de pagamento mesclada (rascunho pode incompleto). */
export function assertPaymentConfig(snapshot: ClientSnapshot): void {
  if (snapshot.paymentOptions !== undefined && snapshot.paymentOptions !== null)
    normalizePaymentOptions(snapshot.paymentOptions);
  const method = snapshot.paymentMethod;
  if (!method) return;
  const installments = snapshot.paymentInstallments;
  if (
    installments !== null &&
    installments !== undefined &&
    (method === PaymentMethod.CREDIT_CARD || method === PaymentMethod.BOLETO) &&
    (!Number.isInteger(installments) || installments < 1 || installments > 21)
  ) {
    throw new BadRequestException('Parcelas devem ser de 1 a 21.');
  }
  if (
    installments !== null &&
    installments !== undefined &&
    method !== PaymentMethod.CREDIT_CARD &&
    method !== PaymentMethod.BOLETO &&
    installments !== 1
  ) {
    throw new BadRequestException('Esta forma de pagamento é em parcela única.');
  }
  if (
    snapshot.paymentCardFeePercent !== null &&
    snapshot.paymentCardFeePercent !== undefined &&
    method !== PaymentMethod.CREDIT_CARD &&
    method !== PaymentMethod.DEBIT_CARD
  ) {
    throw new BadRequestException('Taxa da máquina só se aplica a cartão de crédito/débito.');
  }
}
