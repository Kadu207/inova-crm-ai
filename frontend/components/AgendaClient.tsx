'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { apiFetch } from '@/lib/api';

type AgendaEvent = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  type?: string;
  provider?: string;
  readOnly?: boolean;
};

type AgendaPayload = {
  from: string;
  to: string;
  events: AgendaEvent[];
  tasks: AgendaEvent[];
};

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function formatDay(date: Date): string {
  return date.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
}

export function AgendaClient() {
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()));
  const [data, setData] = useState<AgendaPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const range = useMemo(() => {
    const from = new Date(anchor);
    const to = new Date(anchor);
    to.setDate(to.getDate() + 7);
    return { from, to };
  }, [anchor]);

  const load = useCallback(async () => {
    const params = new URLSearchParams({
      from: range.from.toISOString(),
      to: range.to.toISOString(),
    });
    const result = await apiFetch<AgendaPayload>(`/calendar/events?${params.toString()}`);
    if (!result.ok) {
      setError(result.error.message);
      setData({
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        events: [],
        tasks: [],
      });
      return;
    }
    setError(null);
    setData(result.data);
  }, [range.from, range.to]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const provider = window.location.hash.includes('outlook') ? 'outlook' : 'google';
    if (!code) return;
    void apiFetch('/calendar/oauth/exchange', {
      method: 'POST',
      body: { provider, code },
    }).then((result) => {
      setNotice(result.ok ? 'Calendário conectado.' : result.error.message);
      window.history.replaceState({}, '', '/agenda');
    });
  }, []);

  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(anchor);
    day.setDate(day.getDate() + index);
    return day;
  });

  const items = [...(data?.events ?? []), ...(data?.tasks ?? [])];

  async function createEvent() {
    if (!title.trim() || !when) return;
    const starts = new Date(when);
    const ends = new Date(starts.getTime() + 30 * 60 * 1000);
    const result = await apiFetch('/calendar/events', {
      method: 'POST',
      body: {
        title: title.trim(),
        startsAt: starts.toISOString(),
        endsAt: ends.toISOString(),
        type: 'meeting',
      },
    });
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setTitle('');
    setWhen('');
    await load();
  }

  async function connect(provider: 'google' | 'outlook') {
    const result = await apiFetch<{ url: string }>(`/calendar/connect/${provider}`);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    window.location.href = result.data.url;
  }

  if (!data && !error) {
    return (
      <>
        <PageHeader
          eyebrow="Operação"
          title="Agenda"
          description="Compromissos e follow-ups da semana."
        />
        <LoadingState />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Agenda"
        description="Semana atual: eventos do CRM, tarefas com prazo e calendários Google/Outlook."
        action={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => void connect('google')}
            >
              Google
            </button>
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => void connect('outlook')}
            >
              Outlook
            </button>
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => void apiFetch('/calendar/sync', { method: 'POST' }).then(() => load())}
            >
              Sincronizar
            </button>
          </div>
        }
      />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {notice ? <p className="mb-3 text-sm text-flame">{notice}</p> : null}

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() =>
            setAnchor((current) => {
              const next = new Date(current);
              next.setDate(next.getDate() - 7);
              return next;
            })
          }
        >
          Semana anterior
        </button>
        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() => setAnchor(startOfWeek(new Date()))}
        >
          Hoje
        </button>
        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() =>
            setAnchor((current) => {
              const next = new Date(current);
              next.setDate(next.getDate() + 7);
              return next;
            })
          }
        >
          Próxima
        </button>
        <input
          className="input-field min-w-[12rem] flex-1"
          placeholder="Título do compromisso"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <input
          className="input-field"
          type="datetime-local"
          value={when}
          onChange={(event) => setWhen(event.target.value)}
        />
        <button type="button" className="btn-primary text-xs" onClick={() => void createEvent()}>
          Novo evento
        </button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          title="Agenda vazia nesta semana"
          description="Crie um compromisso ou conecte Google/Outlook."
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-7">
          {days.map((day) => {
            const key = day.toDateString();
            const dayItems = items.filter((item) => new Date(item.startsAt).toDateString() === key);
            return (
              <section key={key} className="card-panel min-h-[10rem] p-3">
                <h3 className="text-xs uppercase tracking-wide text-faint">{formatDay(day)}</h3>
                <ul className="mt-2 space-y-2">
                  {dayItems.map((item) => (
                    <li
                      key={item.id}
                      className="rounded-md border border-line bg-ink/30 px-2 py-1 text-xs text-bone"
                    >
                      <p className="font-medium">{item.title}</p>
                      <p className="text-faint">
                        {new Date(item.startsAt).toLocaleTimeString('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {item.type ? ` · ${item.type}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
