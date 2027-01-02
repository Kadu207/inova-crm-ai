import { BadRequestException } from '@nestjs/common';

/**
 * Spec 076 Fatia 1 — normalização/classificação pura da Busca Global (§6.2).
 * Sem banco: decide QUAIS campos pesquisar e COM QUAL agulha normalizada, a
 * partir do termo cru e do recorte `fields`. O casamento (ILIKE trgm) e o
 * ranking ficam no service, sobre as MESMAS expressões dos índices (§6.5).
 */

export type ContactSearchField = 'name' | 'document' | 'email' | 'phone' | 'instagram';

export const CONTACT_SEARCH_FIELDS: readonly ContactSearchField[] = [
  'name',
  'document',
  'email',
  'phone',
  'instagram',
];

/** Mín. de caracteres/dígitos de uma agulha para casar (§6.1/§6.2). */
export const MIN_TEXT_NEEDLE = 3;
export const MIN_DIGIT_NEEDLE = 3;

export interface ContactSearchPlan {
  /** true → responder `data:[]` (termo curto/vazio/só formatação ou sem campo elegível). */
  empty: boolean;
  /** Nome: cada palavra normalizada casa como substring, em AND. */
  name?: { words: string[] };
  /** Documento: dígitos (substring) de CPF/CNPJ. */
  document?: { digits: string };
  /** Telefone: dígitos (substring) contra phone/phoneSecondary/whatsapp. */
  phone?: { digits: string };
  /** E-mail: substring (minúsculas). */
  email?: { needle: string };
  /** Instagram: substring do handle (sem @, minúsculas). */
  instagram?: { needle: string };
}

/** Remove acentos (NFD) — espelha `immutable_unaccent` do índice do nome. */
export function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Nome acento-insensível em minúsculas; pontuação vira espaço; colapsa espaços. */
export function normalizeNameTerm(value: string): string {
  return stripAccents(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Handle de Instagram: tira `@` inicial, minúsculas, trim. */
export function normalizeHandleTerm(value: string): string {
  return stripAccents(value).toLowerCase().replace(/^@+/, '').trim();
}

/** Só dígitos do termo. */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

/** Escapa curingas de LIKE (`\ % _`) para casar o trecho literalmente. */
export function escapeLike(value: string): string {
  return value.replace(/([\\%_])/g, '\\$1');
}

/**
 * Dígitos de telefone para busca: remove o DDI `55` inicial quando o conjunto
 * tem 12–13 dígitos (espelha o armazenamento nacional do cadastro, ex.
 * `(31) 99784-0377` → `31997840377`), para casar `+55 31 99784-0377`.
 */
export function normalizePhoneTerm(value: string): string {
  const digits = digitsOnly(value);
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return digits.slice(2);
  }
  return digits;
}

/**
 * Valida/recorta o parâmetro `fields` (CSV). Ausente/vazio → todos os campos.
 * Token fora do enum → 400 (§6.1).
 */
export function parseSearchFields(raw?: string | null): ContactSearchField[] {
  if (raw === undefined || raw === null) return [...CONTACT_SEARCH_FIELDS];
  const tokens = raw
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return [...CONTACT_SEARCH_FIELDS];
  const out: ContactSearchField[] = [];
  for (const token of tokens) {
    if (!(CONTACT_SEARCH_FIELDS as readonly string[]).includes(token)) {
      throw new BadRequestException(
        `Campo de busca inválido: "${token}". Use um subconjunto de ${CONTACT_SEARCH_FIELDS.join(', ')}.`,
      );
    }
    if (!out.includes(token as ContactSearchField)) out.push(token as ContactSearchField);
  }
  return out;
}

const FORMATTING_ONLY = /^[\s().\-/+]*$/;

/** O termo (sem espaço) é só dígitos + formatação de documento/telefone? */
function isNumericPure(trimmed: string): boolean {
  const withoutFormatting = trimmed.replace(/[\s().\-/+]/g, '');
  return withoutFormatting.length > 0 && /^[0-9]+$/.test(withoutFormatting);
}

/**
 * Plano de busca a partir do termo cru e dos campos elegíveis (§6.2).
 * `fields` já validado (use `parseSearchFields`); ausente = todos.
 */
export function buildContactSearchPlan(
  rawQuery: string | null | undefined,
  fields: ContactSearchField[] = [...CONTACT_SEARCH_FIELDS],
): ContactSearchPlan {
  const allowed = new Set(fields);
  const trimmed = (rawQuery ?? '').trim();

  // Vazio ou só formatação → nunca lista tudo.
  if (trimmed.length === 0 || FORMATTING_ONLY.test(trimmed)) {
    return { empty: true };
  }

  const plan: ContactSearchPlan = { empty: true };

  // 1) Numérico puro → documento/telefone (dígitos).
  if (isNumericPure(trimmed)) {
    const docDigits = digitsOnly(trimmed);
    const phoneDig = normalizePhoneTerm(trimmed);
    if (allowed.has('document') && docDigits.length >= MIN_DIGIT_NEEDLE) {
      plan.document = { digits: docDigits };
    }
    if (allowed.has('phone') && phoneDig.length >= MIN_DIGIT_NEEDLE) {
      plan.phone = { digits: phoneDig };
    }
    plan.empty = !plan.document && !plan.phone;
    return plan;
  }

  // 2) Começa com @ → instagram.
  if (trimmed.startsWith('@')) {
    const needle = normalizeHandleTerm(trimmed);
    if (allowed.has('instagram') && needle.length >= MIN_TEXT_NEEDLE) {
      plan.instagram = { needle };
    }
    plan.empty = !plan.instagram;
    return plan;
  }

  // 3) Contém @ no meio → e-mail.
  if (trimmed.includes('@')) {
    const needle = trimmed.toLowerCase();
    if (allowed.has('email') && needle.length >= MIN_TEXT_NEEDLE) {
      plan.email = { needle };
    }
    plan.empty = !plan.email;
    return plan;
  }

  // 4) Texto comum → nome + reserva e-mail/instagram.
  const normalizedName = normalizeNameTerm(trimmed);
  const words = normalizedName.split(' ').filter((w) => w.length > 0);
  const compactLen = words.join('').length;
  if (compactLen >= MIN_TEXT_NEEDLE) {
    if (allowed.has('name') && words.length > 0) plan.name = { words };
    if (allowed.has('email')) plan.email = { needle: trimmed.toLowerCase() };
    const handle = normalizeHandleTerm(trimmed);
    if (allowed.has('instagram') && handle.length >= MIN_TEXT_NEEDLE) {
      plan.instagram = { needle: handle };
    }
  }
  plan.empty = !plan.name && !plan.email && !plan.instagram;
  return plan;
}
