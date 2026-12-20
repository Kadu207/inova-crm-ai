/**
 * Link para criar atendimento técnico na agenda a partir de uma conversa
 * (/atendimento) ou de um lead, já com os vínculos e o contexto
 * pré-preenchidos. A AgendaClient lê esses query params ao montar.
 */
export type AgendaLinkContext = {
  conversationId?: string | null;
  leadId?: string | null;
  /** Título sugerido do atendimento (editável no formulário). */
  title?: string | null;
  /** Nome do cliente/contato exibido como vínculo no formulário. */
  client?: string | null;
};

export function buildAgendaHref(context: AgendaLinkContext): string {
  const params = new URLSearchParams();
  if (context.conversationId) params.set('conversationId', context.conversationId);
  if (context.leadId) params.set('leadId', context.leadId);
  if (context.title?.trim()) params.set('title', context.title.trim());
  if (context.client?.trim()) params.set('client', context.client.trim());
  const query = params.toString();
  return query ? `/agenda?${query}` : '/agenda';
}

export function parseAgendaLinkContext(search: string): AgendaLinkContext {
  const params = new URLSearchParams(search);
  return {
    conversationId: params.get('conversationId'),
    leadId: params.get('leadId'),
    title: params.get('title'),
    client: params.get('client'),
  };
}
