import { BadRequestException } from '@nestjs/common';
import { ClientType } from '../generated/prisma/client';
import {
  formatDocument,
  formatPhone,
  isValidCnpj,
  isValidCpf,
  isValidPhone,
  isValidWhatsapp,
} from '../common/client-data';

/**
 * Spec 076 Fatia 0 — normalização/validação do cadastro de cliente PF/PJ em
 * Contact. Regra só no backend, reusando `common/client-data.ts` (os mesmos
 * validadores da Spec 072). Função pura e testável: campo ausente (`undefined`)
 * preserva o valor atual, `null`/vazio limpa, formato errado é 400 (incompleto
 * pode salvar; errado não). Nada é inventado.
 */

export type ContactIdentityInput = Partial<{
  personType: ClientType | null;
  document: string | null;
  instagram: string | null;
  phoneSecondary: string | null;
  whatsapp: string | null;
}>;

export type NormalizedContactIdentity = ContactIdentityInput;

function cleanText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** Handle do Instagram: remove `@` inicial, minúsculas, trim. Vazio → null. */
export function normalizeInstagram(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const handle = value.trim().replace(/^@+/, '').trim().toLowerCase();
  return handle ? handle : null;
}

/**
 * Normaliza só os campos enviados. `mergedType` é o tipo resultante (do dto ou
 * o atual do registro) para casar PF/PJ com o documento quando só um dos dois
 * vem no PATCH — mesma lógica de `normalizeClientData` (Spec 072).
 */
export function normalizeContactIdentity(
  dto: ContactIdentityInput,
  mergedType?: ClientType | null,
): NormalizedContactIdentity {
  const normalized: NormalizedContactIdentity = {};

  if (dto.personType !== undefined) {
    normalized.personType = dto.personType ?? null;
  }
  const type = dto.personType !== undefined ? dto.personType : mergedType;

  const document = cleanText(dto.document);
  if (document !== undefined) {
    if (document === null) {
      normalized.document = null;
    } else if (type === ClientType.PF) {
      if (!isValidCpf(document)) {
        throw new BadRequestException('Informe um CPF válido para cliente PF.');
      }
      normalized.document = formatDocument(document);
    } else if (type === ClientType.PJ) {
      if (!isValidCnpj(document)) {
        throw new BadRequestException('Informe um CNPJ válido para cliente PJ.');
      }
      normalized.document = formatDocument(document);
    } else if (isValidCpf(document) || isValidCnpj(document)) {
      normalized.document = formatDocument(document);
    } else {
      throw new BadRequestException('Informe um CPF ou CNPJ válido.');
    }
  }

  const instagram = normalizeInstagram(dto.instagram);
  if (instagram !== undefined) normalized.instagram = instagram;

  const phoneSecondary = cleanText(dto.phoneSecondary);
  if (phoneSecondary !== undefined) {
    if (phoneSecondary !== null && !isValidPhone(phoneSecondary)) {
      throw new BadRequestException('Informe um telefone secundário válido com DDD.');
    }
    normalized.phoneSecondary = phoneSecondary === null ? null : formatPhone(phoneSecondary);
  }

  const whatsapp = cleanText(dto.whatsapp);
  if (whatsapp !== undefined) {
    if (whatsapp !== null && !isValidWhatsapp(whatsapp)) {
      throw new BadRequestException('Informe um WhatsApp válido: celular com DDD + 9.');
    }
    normalized.whatsapp = whatsapp === null ? null : formatPhone(whatsapp);
  }

  return normalized;
}
