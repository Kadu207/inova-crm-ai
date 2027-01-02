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

/**
 * Um CPF nunca tem letras (só o CNPJ alfanumérico tem). `isValidCpf` ignora
 * não-dígitos e `formatDocument` preserva alfanuméricos, então sem esta guarda
 * um 'X52998224725' passaria como CPF e seria gravado inválido. Pontuação do
 * CPF (`.`/`-`) continua ok; o CNPJ alfanumérico é tratado no caminho de PJ.
 */
function hasLetters(value: string): boolean {
  return /[A-Za-z]/.test(value);
}

/** Handle do Instagram: remove `@` inicial, minúsculas, trim. Vazio → null. */
export function normalizeInstagram(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const handle = value.trim().replace(/^@+/, '').trim().toLowerCase();
  return handle ? handle : null;
}

/** Estado atual do registro no PATCH: usado para casar tipo↔documento. */
export interface ContactIdentityCurrent {
  personType?: ClientType | null;
  document?: string | null;
}

/**
 * Normaliza só os campos enviados. `current` traz o estado atual do registro
 * (no PATCH) para casar PF/PJ com o documento quando só um dos dois vem — mesma
 * lógica de `normalizeClientData` (Spec 072). Duas direções:
 *  - só o documento vem → valida contra o tipo ATUAL (`current.personType`);
 *  - só o tipo vem (trocou) → revalida o documento ATUAL (`current.document`)
 *    contra o novo tipo, 400 se incompatível (senão o CPF antigo ficaria
 *    gravado sob PJ, um registro que a criação recusaria).
 */
export function normalizeContactIdentity(
  dto: ContactIdentityInput,
  current?: ContactIdentityCurrent,
): NormalizedContactIdentity {
  const normalized: NormalizedContactIdentity = {};

  if (dto.personType !== undefined) {
    normalized.personType = dto.personType ?? null;
  }
  const currentType = current?.personType;
  const type = dto.personType !== undefined ? dto.personType : currentType;

  const document = cleanText(dto.document);
  if (document !== undefined) {
    if (document === null) {
      normalized.document = null;
    } else if (type === ClientType.PF) {
      if (hasLetters(document) || !isValidCpf(document)) {
        throw new BadRequestException('Informe um CPF válido para cliente PF.');
      }
      normalized.document = formatDocument(document);
    } else if (type === ClientType.PJ) {
      if (!isValidCnpj(document)) {
        throw new BadRequestException('Informe um CNPJ válido para cliente PJ.');
      }
      normalized.document = formatDocument(document);
    } else if (isValidCnpj(document)) {
      // Sem tipo: o CNPJ (numérico ou alfanumérico) é checado primeiro.
      normalized.document = formatDocument(document);
    } else if (!hasLetters(document) && isValidCpf(document)) {
      // CPF só é aceito sem letras (letra aqui = pseudo-CPF, não CPF real).
      normalized.document = formatDocument(document);
    } else {
      throw new BadRequestException('Informe um CPF ou CNPJ válido.');
    }
  } else if (dto.personType !== undefined && dto.personType !== currentType && current?.document) {
    // PATCH trocou o tipo sem reenviar o documento: revalida o documento ATUAL
    // contra o novo tipo (coerente com "formato errado = 400").
    if (
      dto.personType === ClientType.PF &&
      (hasLetters(current.document) || !isValidCpf(current.document))
    ) {
      // hasLetters espelha o guard do caminho principal (L87): isValidCpf ignora
      // não-dígitos, então um legado alfanumérico não pode escorregar para PF.
      throw new BadRequestException(
        'Tipo alterado para PF, mas o documento atual não é um CPF válido. Reenvie o documento ou limpe-o.',
      );
    }
    if (dto.personType === ClientType.PJ && !isValidCnpj(current.document)) {
      throw new BadRequestException(
        'Tipo alterado para PJ, mas o documento atual não é um CNPJ válido. Reenvie o documento ou limpe-o.',
      );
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
