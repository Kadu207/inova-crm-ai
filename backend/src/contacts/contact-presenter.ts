import { maskDocument } from '../common/client-data';
import { Actor, canSeeFullClientDocument } from '../common/document-access';

/**
 * Spec 076 Fatia 0 — apresentação do contato com máscara de documento.
 * Regra (decisão de Carlos, mais restritiva que a 072):
 * - `document` COMPLETO só na ficha (não-lista) e só para SUPER_ADMIN/ADMIN/MANAGER.
 * - SALES, SUPPORT, VIEWER (e sem ator) recebem MASCARADO.
 * - Listagem/busca (`list: true`) mascaram para TODOS.
 * Demais campos novos (instagram/whatsapp/phoneSecondary/phone/email) não são
 * mascarados — já aparecem nas telas de contato hoje.
 */
export type ContactLike = { document?: string | null } & Record<string, unknown>;

export function presentContact<T extends ContactLike>(
  contact: T,
  actor: Actor | null | undefined,
  options: { list?: boolean } = {},
): T {
  const full = options.list !== true && canSeeFullClientDocument(actor ?? null);
  if (full) return contact;
  return { ...contact, document: maskDocument(contact.document ?? null) };
}
