'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { apiFetch } from '@/lib/api';
import {
  formatBusinessMinutes,
  formatDeadline,
  SLA_PRIORITY_LABEL,
  SLA_STATE_LABEL,
  SlaPanel,
  SlaTicketView,
} from '@/lib/sla';

/**
 * Spec 040 — painel de prazos do SLA.
 * Gestor vê a fila inteira (/sla/panel); técnico vê os próprios prazos
 * (/sla/my). Toda regra (relógio, estado, permissão) é do backend —
 * esta tela só apresenta e chama a API.
 */
export function SlaPanelClient() {
  const [panel, setPanel] = useState<SlaPanel | null>(null);
  const [scope, setScope] = useState<'gestor' | 'tecnico'>('gestor');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('NORMAL');
  const [customerKind, setCustomerKind] = useState('AVULSO');
  const [channel, setChannel] = useState('MANUAL');
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const gestor = await apiFetch<SlaPanel>('/sla/panel');
    if (gestor.ok) {
      setPanel(gestor.data);
      setScope('gestor');
      setError(null);
    } else if (gestor.error.status === 403) {
      const mine = await apiFetch<SlaPanel>('/sla/my');
      if (mine.ok) {
        setPanel(mine.data);
        setScope('tecnico');
        setError(null);
      } else {
        setError(mine.error.message);
      }
    } else {
      setError(gestor.error.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function openTicket() {
    if (!title.trim()) return;
    const result = await apiFetch<SlaTicketView>('/sla/tickets', {
      method: 'POST',
      body: { title: title.trim(), priority, customerKind, channel },
    });
    if (result.ok) {
      setFeedback(`Atendimento aberto com protocolo ${result.data.protocol}.`);
      setTitle('');
      await load();
    } else {
      setFeedback(result.error.message);
    }
  }

  async function act(ticket: SlaTicketView, action: string, body?: unknown) {
    const result = await apiFetch(`/sla/tickets/${ticket.id}/${action}`, {
      method: 'POST',
      body: body ?? {},
    });
    setFeedback(result.ok ? `${ticket.protocol}: ação registrada.` : result.error.message);
    await load();
  }

  if (loading && !panel) return <LoadingState label="Carregando prazos de SLA…" />;
  if (error && !panel) return <ErrorState message={error} onRetry={() => void load()} />;

  const counts = panel?.counts;
  return (
    <div className="space-y-6">
      <PageHeader
        title="SLA e protocolos"
        description={
          scope === 'gestor'
            ? 'Painel de prazos: vencidos, em risco e em atenção. Relógio em horário comercial, pausado em bloqueio da empresa e em pausas auditadas. Meta interna — ainda não é promessa ao cliente.'
            : 'Seus prazos de atendimento, com protocolo e marcos calculados pelo backend.'
        }
      />

      {counts ? (
        <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {[
            ['Vencidos', counts.vencidos],
            ['Em risco (≥80%)', counts.emRisco],
            ['Atenção (≥50%)', counts.atencao],
            ['Pausados', counts.pausados],
            ['Em dia', counts.emDia],
          ].map(([label, value]) => (
            <article key={label as string} className="card-panel">
              <p className="text-xs font-medium uppercase tracking-wide text-faint">{label}</p>
              <p className="mt-2 font-display text-3xl tracking-tight text-bone">{value}</p>
            </article>
          ))}
        </section>
      ) : null}

      <section className="card-panel space-y-3">
        <h2 className="font-display text-lg text-bone">Abrir atendimento</h2>
        <div className="flex flex-wrap gap-2">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Título do atendimento"
            className="min-w-64 flex-1 rounded-md border border-white/10 bg-transparent px-3 py-2 text-sm text-bone"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            className="rounded-md border border-white/10 bg-transparent px-3 py-2 text-sm text-bone"
            aria-label="Prioridade"
          >
            <option value="CRITICAL">Crítica</option>
            <option value="HIGH">Alta</option>
            <option value="NORMAL">Normal</option>
            <option value="LOW">Baixa</option>
          </select>
          <select
            value={customerKind}
            onChange={(e) => setCustomerKind(e.target.value)}
            className="rounded-md border border-white/10 bg-transparent px-3 py-2 text-sm text-bone"
            aria-label="Tipo de cliente"
          >
            <option value="AVULSO">Avulso</option>
            <option value="CONTRATO">Contrato</option>
          </select>
          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            className="rounded-md border border-white/10 bg-transparent px-3 py-2 text-sm text-bone"
            aria-label="Canal"
          >
            <option value="MANUAL">Manual</option>
            <option value="SITE">Site</option>
            <option value="WHATSAPP">WhatsApp</option>
            <option value="TELEGRAM">Telegram</option>
            <option value="INSTAGRAM">Instagram</option>
          </select>
          <button
            type="button"
            onClick={() => void openTicket()}
            className="rounded-md bg-flame px-4 py-2 text-sm font-medium text-white"
          >
            Abrir e gerar protocolo
          </button>
        </div>
        {feedback ? <p className="text-sm text-smoke">{feedback}</p> : null}
      </section>

      <section className="space-y-3">
        {(panel?.tickets ?? []).length === 0 ? (
          <p className="text-sm text-smoke">Nenhum atendimento aberto no momento.</p>
        ) : (
          panel?.tickets.map((ticket) => (
            <article key={ticket.id} className="card-panel space-y-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-mono text-sm font-semibold text-flame">
                  {ticket.protocol}
                </span>
                <span className="font-medium text-bone">{ticket.title}</span>
                <span className="text-xs text-smoke">
                  {ticket.companyName ?? 'Sem empresa'} · {ticket.assignedToName ?? 'Sem técnico'} ·{' '}
                  {SLA_PRIORITY_LABEL[ticket.priority]} ·{' '}
                  {ticket.customerKind === 'CONTRATO' ? 'Contrato' : 'Avulso'}
                </span>
                <span className="ml-auto text-sm font-medium text-bone">
                  {SLA_STATE_LABEL[ticket.state] ?? ticket.state}
                </span>
              </div>
              <div className="grid gap-2 md:grid-cols-3">
                {ticket.milestones.map((m) => (
                  <div key={m.milestone} className="rounded-md border border-white/10 p-3">
                    <p className="text-xs uppercase tracking-wide text-faint">{m.label}</p>
                    <p className="mt-1 text-sm text-bone">
                      {SLA_STATE_LABEL[m.state] ?? m.state} · {m.percent}%
                    </p>
                    <p className="text-xs text-smoke">
                      {formatBusinessMinutes(m.elapsedMinutes)} de{' '}
                      {formatBusinessMinutes(m.targetMinutes)} · prazo{' '}
                      {formatDeadline(m.deadlineAt)}
                    </p>
                    <div className="mt-2 h-1.5 overflow-hidden rounded bg-white/10">
                      <div
                        className="h-full bg-flame"
                        style={{ width: `${Math.min(100, Math.max(0, m.percent))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 text-sm">
                <button
                  type="button"
                  className="rounded-md border border-white/15 px-3 py-1.5 text-bone"
                  onClick={() => void act(ticket, 'first-response')}
                >
                  Primeira resposta
                </button>
                <button
                  type="button"
                  className="rounded-md border border-white/15 px-3 py-1.5 text-bone"
                  onClick={() => void act(ticket, 'diagnosis')}
                >
                  Diagnóstico
                </button>
                <button
                  type="button"
                  className="rounded-md border border-white/15 px-3 py-1.5 text-bone"
                  onClick={() => void act(ticket, 'resolve')}
                >
                  Resolver
                </button>
                {ticket.status === 'PAUSED' ? (
                  <button
                    type="button"
                    className="rounded-md border border-white/15 px-3 py-1.5 text-bone"
                    onClick={() => void act(ticket, 'resume')}
                  >
                    Retomar
                  </button>
                ) : (
                  <button
                    type="button"
                    className="rounded-md border border-white/15 px-3 py-1.5 text-bone"
                    onClick={() => void act(ticket, 'pause', { reason: 'WAITING_CLIENT' })}
                  >
                    Pausar (aguardando cliente)
                  </button>
                )}
              </div>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
