'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { EntityCard } from '@/components/EntityCard';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';
import { buildAgendaHref } from '@/lib/agenda-link';

const CHATWOOT_URL = process.env.NEXT_PUBLIC_CHATWOOT_URL ?? 'https://chat-crm.inovatitech.com.br';

type ChannelFilter = 'all' | 'whatsapp' | 'telegram' | 'instagram' | 'web' | 'groups';

type ConversationRow = {
  id: string;
  status: string;
  channel?: string | null;
  chatwootId?: number | null;
  lastMessageAt?: string | null;
  contact?: {
    id: string;
    name: string;
    phone?: string | null;
    email?: string | null;
    telegramUsername?: string | null;
  } | null;
  lead?: { id: string; title: string; status: string } | null;
};

type ConversationMessage = {
  id: string;
  direction: string;
  channel?: string | null;
  body?: string | null;
  contentType?: string | null;
  sentAt: string;
  attachments?: Array<{ fileType?: string; fileName?: string; dataUrl?: string }> | null;
};

type ConversationDetail = ConversationRow & {
  messages?: ConversationMessage[];
};

type AiSummarizeResult = {
  conversationId: string;
  summary: string;
  topics: string[];
  sentiment: string;
  messageCount: number;
};

type AiSuggestReplyResult = {
  conversationId: string;
  draft: string;
  confidence: number;
  disclaimer: string;
  channel?: string | null;
};

type AiSuggestNextStepResult = {
  entityType: string;
  entityId: string;
  suggestedAction: string;
  confidence: number;
};

type AiAssistKind = 'summary' | 'reply' | 'next' | null;

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function channelLabel(channel?: string | null): string {
  switch ((channel ?? '').toLowerCase()) {
    case 'telegram':
      return 'Telegram';
    case 'whatsapp':
      return 'WhatsApp';
    case 'email':
      return 'Email';
    case 'instagram':
      return 'Instagram';
    case 'facebook':
      return 'Facebook';
    case 'api':
      // Legacy Evolution rows before Spec 033 channel remap
      return 'WhatsApp';
    case 'web':
      return 'Site';
    case 'groups':
      return 'Grupo';
    case 'sms':
      return 'SMS';
    case 'chatwoot':
      return 'Chatwoot';
    default: {
      if (!channel) return '—';
      return channel;
    }
  }
}

function contactMeta(contact?: ConversationRow['contact']): string | null {
  if (!contact) return null;
  if (contact.telegramUsername) return `@${contact.telegramUsername.replace(/^@+/, '')}`;
  return contact.phone ?? null;
}

function convTone(status: string): 'ok' | 'warn' | 'neutral' | 'bad' | 'flame' {
  switch (status) {
    case 'OPEN':
      return 'flame';
    case 'PENDING':
      return 'warn';
    case 'RESOLVED':
      return 'ok';
    default:
      return 'neutral';
  }
}

const FILTERS: { id: ChannelFilter; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'web', label: 'Site' },
  { id: 'groups', label: 'Grupos' },
];

export function AtendimentoClient() {
  const [filter, setFilter] = useState<ChannelFilter>('all');
  const [items, setItems] = useState<ConversationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState<AiAssistKind>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<string | null>(null);
  const [aiNextStep, setAiNextStep] = useState<string | null>(null);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const [syncDegraded, setSyncDegraded] = useState(false);

  useEffect(() => {
    void (async () => {
      const result = await apiFetch<{ degraded?: boolean }>('/conversations/sync-health');
      if (result.ok) setSyncDegraded(Boolean(result.data.degraded));
    })();
  }, []);

  const loadList = useCallback(async (channel: ChannelFilter) => {
    const path =
      channel === 'all'
        ? '/conversations'
        : `/conversations?channel=${encodeURIComponent(channel)}`;
    const result = await apiFetch<ConversationRow[]>(path);
    if (!result.ok) {
      setError(result.error.message);
      setItems([]);
      return;
    }
    setError(null);
    setItems(result.data);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setItems(null);
      const path =
        filter === 'all'
          ? '/conversations'
          : `/conversations?channel=${encodeURIComponent(filter)}`;
      const result = await apiFetch<ConversationRow[]>(path);
      if (cancelled) return;
      if (!result.ok) {
        setError(result.error.message);
        setItems([]);
        return;
      }
      setError(null);
      setItems(result.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [filter]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(null);
      setAiError(null);
      setAiSummary(null);
      setAiDraft(null);
      setAiNextStep(null);
      setCopyHint(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      setDetailLoading(true);
      setDetailError(null);
      setAiError(null);
      setAiSummary(null);
      setAiDraft(null);
      setAiNextStep(null);
      const result = await apiFetch<ConversationDetail>(`/conversations/${selectedId}`);
      if (cancelled) return;
      setDetailLoading(false);
      if (!result.ok) {
        setDetailError(result.error.message);
        setDetail(null);
        return;
      }
      setDetail(result.data);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const runSummarize = useCallback(async (conversationId: string) => {
    setAiLoading('summary');
    setAiError(null);
    const result = await apiFetch<AiSummarizeResult>(
      `/ai/conversations/${conversationId}/summarize`,
      {
        method: 'POST',
      },
    );
    setAiLoading(null);
    if (!result.ok) {
      setAiError(result.error.message);
      return;
    }
    setAiSummary(result.data.summary);
  }, []);

  const runSuggestReply = useCallback(async (conversationId: string) => {
    setAiLoading('reply');
    setAiError(null);
    const result = await apiFetch<AiSuggestReplyResult>(
      `/ai/conversations/${conversationId}/suggest-reply`,
      { method: 'POST' },
    );
    setAiLoading(null);
    if (!result.ok) {
      setAiError(result.error.message);
      return;
    }
    setAiDraft(result.data.draft);
  }, []);

  const runNextStep = useCallback(async (conversationId: string) => {
    setAiLoading('next');
    setAiError(null);
    const result = await apiFetch<AiSuggestNextStepResult>('/ai/suggest-next-step', {
      method: 'POST',
      body: {
        entityType: 'conversation',
        entityId: conversationId,
        conversationId,
      },
    });
    setAiLoading(null);
    if (!result.ok) {
      setAiError(result.error.message);
      return;
    }
    setAiNextStep(result.data.suggestedAction);
  }, []);

  const copyDraft = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyHint('Rascunho copiado — cole no Chatwoot.');
      window.setTimeout(() => setCopyHint(null), 2500);
    } catch {
      setCopyHint('Não foi possível copiar. Selecione o texto manualmente.');
      window.setTimeout(() => setCopyHint(null), 3000);
    }
  }, []);

  if (items === null && !error) {
    return (
      <>
        <PageHeader
          eyebrow="Canais"
          title="Atendimento"
          description="Conversas WhatsApp e Telegram via Chatwoot — origem visível no fio."
        />
        <LoadingState />
      </>
    );
  }

  if (error && items === null) {
    return (
      <>
        <PageHeader
          eyebrow="Canais"
          title="Atendimento"
          description="Conversas WhatsApp e Telegram via Chatwoot — origem visível no fio."
        />
        <ErrorState message={error} />
      </>
    );
  }

  const rows = items ?? [];

  return (
    <>
      <PageHeader
        eyebrow="Canais"
        title="Atendimento"
        description="Conversas WhatsApp e Telegram via Chatwoot — origem visível no fio."
        action={
          <a href={CHATWOOT_URL} target="_blank" rel="noreferrer" className="btn-primary">
            Abrir Chatwoot
          </a>
        }
      />
      {error ? (
        <div className="mb-3">
          <ErrorState message={error} onRetry={() => void loadList(filter)} />
        </div>
      ) : null}
      {syncDegraded ? (
        <p className="mb-3 text-sm text-warn">
          Sincronização de mensagens atrasada. Novas mensagens do Chatwoot devem aparecer em até 1
          minuto; se persistir, rode o backfill operacional.
        </p>
      ) : null}

      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={
              filter === f.id ? 'btn-primary px-3 py-1 text-xs' : 'btn-ghost px-3 py-1 text-xs'
            }
            onClick={() => {
              setFilter(f.id);
              setSelectedId(null);
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title="Nenhuma conversa"
          description="Mensagens no Chatwoot disparam lead-inbound (n8n) e aparecem aqui com a origem do canal."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-3">
            <div className="space-y-3 md:hidden">
              {rows.map((c) => {
                const title =
                  c.contact?.name ||
                  c.lead?.title ||
                  `Conversa ${c.chatwootId ?? c.id.slice(0, 8)}`;
                return (
                  <EntityCard
                    key={c.id}
                    title={title}
                    badge={<StatusBadge label={c.status} tone={convTone(c.status)} />}
                    meta={
                      <p>
                        {[
                          channelLabel(c.channel),
                          contactMeta(c.contact),
                          c.lead ? `Lead: ${c.lead.title}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        <br />
                        Última msg: {formatDate(c.lastMessageAt)}
                        {c.chatwootId != null ? ` · CW #${c.chatwootId}` : ''}
                      </p>
                    }
                    actions={
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn-ghost text-xs"
                          onClick={() => setSelectedId(c.id)}
                        >
                          Ver mensagens
                        </button>
                        <a
                          href={CHATWOOT_URL}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-ghost text-xs"
                        >
                          Responder no Chatwoot
                        </a>
                      </div>
                    }
                  />
                );
              })}
            </div>

            <div className="card-panel table-scroll hidden md:block">
              <table className="w-full min-w-[28rem] text-left text-sm text-bone">
                <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Contato / Lead</th>
                    <th className="py-2 pr-4 font-medium">Canal</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 font-medium">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((c) => (
                    <tr
                      key={c.id}
                      className={`align-top ${selectedId === c.id ? 'bg-flame/5' : ''}`}
                    >
                      <td className="max-w-md break-words py-3 pr-4">
                        <button
                          type="button"
                          className="text-left hover:text-flame"
                          onClick={() => setSelectedId(c.id)}
                        >
                          <p>
                            {c.contact?.name ||
                              c.lead?.title ||
                              `Conversa ${c.chatwootId ?? c.id.slice(0, 8)}`}
                          </p>
                          {c.lead ? (
                            <p className="mt-0.5 text-xs text-smoke">Lead: {c.lead.title}</p>
                          ) : null}
                          <p className="mt-0.5 text-xs text-faint">
                            Última: {formatDate(c.lastMessageAt)}
                          </p>
                        </button>
                      </td>
                      <td className="py-3 pr-4 text-smoke">
                        {channelLabel(c.channel)}
                        {contactMeta(c.contact) ? (
                          <p className="mt-0.5 text-xs">{contactMeta(c.contact)}</p>
                        ) : null}
                      </td>
                      <td className="py-3 pr-4">
                        <StatusBadge label={c.status} tone={convTone(c.status)} />
                      </td>
                      <td className="py-3">
                        <a
                          href={CHATWOOT_URL}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-ghost px-2 py-1 text-xs"
                        >
                          Responder
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card-panel flex min-h-[20rem] flex-col">
            {!selectedId ? (
              <p className="m-auto text-center text-sm text-smoke">
                Selecione uma conversa para ver o fio com a origem (WhatsApp ou Telegram).
              </p>
            ) : detailLoading ? (
              <LoadingState />
            ) : detailError ? (
              <ErrorState message={detailError} />
            ) : detail ? (
              <>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
                  <div>
                    <p className="font-medium text-bone">
                      {detail.contact?.name ||
                        detail.lead?.title ||
                        `Conversa ${detail.chatwootId ?? detail.id.slice(0, 8)}`}
                    </p>
                    <p className="mt-1 text-xs text-smoke">
                      {[channelLabel(detail.channel), contactMeta(detail.contact)]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      href={buildAgendaHref({
                        conversationId: detail.id,
                        leadId: detail.lead?.id,
                        title: `Atendimento — ${
                          detail.contact?.name || detail.lead?.title || 'cliente'
                        }`,
                        client: [detail.contact?.name, contactMeta(detail.contact)]
                          .filter(Boolean)
                          .join(' · '),
                      })}
                      className="btn-ghost px-2 py-1 text-xs"
                    >
                      Agendar atendimento
                    </Link>
                    <button
                      type="button"
                      className="btn-ghost px-2 py-1 text-xs"
                      onClick={() => {
                        const start = new Date();
                        start.setHours(start.getHours() + 1, 0, 0, 0);
                        const end = new Date(start.getTime() + 30 * 60 * 1000);
                        void apiFetch('/calendar/events', {
                          method: 'POST',
                          body: {
                            title: `Follow-up ${detail.contact?.name || 'conversa'}`,
                            startsAt: start.toISOString(),
                            endsAt: end.toISOString(),
                            type: 'follow_up',
                            conversationId: detail.id,
                          },
                        }).then((result) => {
                          setCopyHint(
                            result.ok ? 'Follow-up na agenda (daqui a 1h).' : result.error.message,
                          );
                          window.setTimeout(() => setCopyHint(null), 2500);
                        });
                      }}
                    >
                      Agendar follow-up
                    </button>
                    <a
                      href={CHATWOOT_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-primary px-2 py-1 text-xs"
                    >
                      Responder no Chatwoot
                    </a>
                  </div>
                </div>

                <div className="mb-3 border-b border-line pb-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-faint">
                    Sugestão IA
                  </p>
                  <p className="mt-1 text-xs text-smoke">
                    Assistência ao agente — o envio ao cliente continua só no Chatwoot.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-ghost px-2 py-1 text-xs"
                      disabled={aiLoading !== null}
                      onClick={() => void runSummarize(detail.id)}
                    >
                      {aiLoading === 'summary' ? 'Resumindo…' : 'Resumir'}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost px-2 py-1 text-xs"
                      disabled={aiLoading !== null}
                      onClick={() => void runSuggestReply(detail.id)}
                    >
                      {aiLoading === 'reply' ? 'Gerando…' : 'Sugerir resposta'}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost px-2 py-1 text-xs"
                      disabled={aiLoading !== null}
                      onClick={() => void runNextStep(detail.id)}
                    >
                      {aiLoading === 'next' ? 'Analisando…' : 'Próximo passo'}
                    </button>
                  </div>
                  {aiError ? <p className="mt-2 text-xs text-bad">{aiError}</p> : null}
                  {copyHint ? <p className="mt-2 text-xs text-flame">{copyHint}</p> : null}
                  {aiSummary ? (
                    <div className="mt-2 rounded-md border border-line bg-ink/30 px-3 py-2 text-sm text-bone">
                      <p className="text-[10px] uppercase tracking-wide text-faint">Resumo</p>
                      <p className="mt-1 whitespace-pre-wrap break-words">{aiSummary}</p>
                    </div>
                  ) : null}
                  {aiDraft ? (
                    <div className="mt-2 rounded-md border border-flame/25 bg-flame/5 px-3 py-2 text-sm text-bone">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[10px] uppercase tracking-wide text-faint">
                          Rascunho (somente leitura)
                        </p>
                        <button
                          type="button"
                          className="btn-ghost px-2 py-0.5 text-[11px]"
                          onClick={() => void copyDraft(aiDraft)}
                        >
                          Copiar
                        </button>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words">{aiDraft}</p>
                    </div>
                  ) : null}
                  {aiNextStep ? (
                    <div className="mt-2 rounded-md border border-line bg-ink/30 px-3 py-2 text-sm text-bone">
                      <p className="text-[10px] uppercase tracking-wide text-faint">
                        Próximo passo
                      </p>
                      <p className="mt-1 whitespace-pre-wrap break-words">{aiNextStep}</p>
                    </div>
                  ) : null}
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto pr-1">
                  {(detail.messages ?? []).length === 0 ? (
                    <p className="text-sm text-smoke">
                      Nenhuma mensagem gravada ainda. Novas mensagens do Chatwoot aparecem aqui.
                    </p>
                  ) : (
                    (detail.messages ?? []).map((m) => {
                      const inbound = m.direction === 'inbound';
                      return (
                        <div
                          key={m.id}
                          className={`flex ${inbound ? 'justify-start' : 'justify-end'}`}
                        >
                          <div
                            className={`max-w-[90%] rounded-lg border px-3 py-2 text-sm ${
                              inbound
                                ? 'border-line bg-ink/40 text-bone'
                                : 'border-flame/30 bg-flame/10 text-bone'
                            }`}
                          >
                            <div className="mb-1 flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-wide text-faint">
                              <span>{channelLabel(m.channel || detail.channel)}</span>
                              <span>{inbound ? 'Entrada' : 'Saída'}</span>
                              <span>{formatDate(m.sentAt)}</span>
                            </div>
                            {m.body ? (
                              <p className="whitespace-pre-wrap break-words">{m.body}</p>
                            ) : null}
                            {m.attachments && m.attachments.length > 0 ? (
                              <ul className="mt-2 space-y-1 text-xs text-smoke">
                                {m.attachments.map((a, idx) => (
                                  <li key={`${m.id}-att-${idx}`}>
                                    {a.dataUrl ? (
                                      <a
                                        href={a.dataUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-flame underline"
                                      >
                                        {a.fileName || a.fileType || 'Anexo'}
                                      </a>
                                    ) : (
                                      <span>{a.fileName || a.fileType || 'Anexo'}</span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
