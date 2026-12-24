'use client';

import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { apiFetch } from '@/lib/api';

type Agent = { id: string; name: string; description: string; actions: string[] };
type Run = {
  id: string;
  agentId: string;
  action: string;
  status: string;
  content: string;
  createdAt?: string;
};

const STATUS_LABEL: Record<string, string> = {
  pending_approval: 'Aguardando aprovação',
  approved_for_human_execution: 'Aprovada para execução humana',
  rejected: 'Recusada',
};

export function AiAgentsClient() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [agentId, setAgentId] = useState('');
  const [context, setContext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [catalog, queue] = await Promise.all([
      apiFetch<Agent[]>('/ai/agents'),
      apiFetch<Run[]>('/ai/agents/runs'),
    ]);
    if (catalog.ok) {
      setAgents(catalog.data);
      setAgentId((current) => current || catalog.data[0]?.id || '');
    } else {
      setError(catalog.error.message);
    }
    if (queue.ok) setRuns(queue.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAgent() {
    if (!agentId || context.trim().length < 2) return;
    setBusy(true);
    setError(null);
    const result = await apiFetch<Run>(`/ai/agents/${agentId}/run`, {
      method: 'POST',
      body: { context },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setContext('');
    await load();
  }

  async function decide(id: string, decision: 'approve' | 'reject') {
    setBusy(true);
    const result = await apiFetch<Run>(`/ai/agents/runs/${id}/${decision}`, { method: 'POST' });
    setBusy(false);
    if (!result.ok) setError(result.error.message);
    await load();
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agentes de IA"
        description="A IA sugere, o backend decide e você aprova. Nada é enviado nem precificado sem aprovação humana."
      />
      {error ? <p className="text-sm text-red-400">{error}</p> : null}

      <section className="card-panel space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => setAgentId(agent.id)}
              className={`rounded-lg border p-4 text-left ${
                agentId === agent.id ? 'border-orange-500' : 'border-line'
              }`}
            >
              <strong>{agent.name}</strong>
              <p className="mt-1 text-sm opacity-80">{agent.description}</p>
            </button>
          ))}
        </div>
        <textarea
          value={context}
          onChange={(event) => setContext(event.target.value)}
          rows={4}
          placeholder="Descreva o pedido, a conversa ou o problema (sem senhas ou tokens)"
          className="w-full rounded-lg border border-line bg-transparent p-3"
        />
        <button
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={() => void runAgent()}
        >
          Gerar sugestão
        </button>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Fila de aprovação</h2>
        {runs.length === 0 ? <p className="text-sm opacity-80">Nenhuma sugestão ainda.</p> : null}
        {runs.map((run) => (
          <article key={run.id} className="card-panel space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <strong>
                {agents.find((agent) => agent.id === run.agentId)?.name ?? run.agentId}
              </strong>
              <span className="opacity-70">{run.action}</span>
              <span className="rounded-full border border-line px-2 py-0.5">
                {STATUS_LABEL[run.status] ?? run.status}
              </span>
            </div>
            <pre className="whitespace-pre-wrap text-sm">{run.content}</pre>
            {run.status === 'pending_approval' ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => void decide(run.id, 'approve')}
                >
                  Aprovar
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy}
                  onClick={() => void decide(run.id, 'reject')}
                >
                  Recusar
                </button>
              </div>
            ) : null}
          </article>
        ))}
      </section>
    </div>
  );
}
