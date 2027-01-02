import { maskDocument, maskPhone } from '../common/client-data';
import { Actor, canSeeFullClientDocument } from '../common/document-access';

/**
 * Spec 076 Fatia 0 — apresentação do contato com máscara de campos sensíveis.
 * Regra (decisão de Carlos, mais restritiva que a 072), IGUAL para `document` e
 * `whatsapp` (telefone de WhatsApp real):
 * - COMPLETO só na ficha (não-lista) e só para SUPER_ADMIN/ADMIN/MANAGER.
 * - SALES, SUPPORT, VIEWER (e sem ator) recebem MASCARADO.
 * - Listagem/busca (`list: true`) mascaram para TODOS.
 * `instagram` e `phoneSecondary` seguem VISÍVEIS (decisão de Carlos: por ora só o
 * WhatsApp espelha a máscara do documento).
 */
export type ContactLike = { document?: string | null; whatsapp?: string | null } & Record<
  string,
  unknown
>;

export function presentContact<T extends ContactLike>(
  contact: T,
  actor: Actor | null | undefined,
  options: { list?: boolean } = {},
): T {
  const full = options.list !== true && canSeeFullClientDocument(actor ?? null);
  if (full) return contact;
  return {
    ...contact,
    document: maskDocument(contact.document ?? null),
    whatsapp: maskPhone(contact.whatsapp ?? null),
  };
}
