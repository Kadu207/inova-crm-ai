'use client';

/**
 * Spec 038 — telas do app do técnico, híbrido aprovado por Carlos:
 * layout A (claro, linha do tempo) p/ técnico/cliente e layout B
 * (painel de comando grafite) p/ gestor. Apresentação por papel com
 * alternância manual; regra/permissão/validação só no backend
 * (/calendar/field/*). Transições sem rede vão p/ fila offline com
 * chave de idempotência e são reenviadas quando a conexão volta.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { getSession } from '@/lib/auth';
import {
  canComplete,
  canExecuteField,
  isFieldManager,
  defaultLayoutForRole,
  enqueueOffline,
  formatDay,
  formatTime,
  isSameDay,
  nextActions,
  parseOfflineQueue,
  routeOrder,
  statusLabel,
  type FieldAppointment,
  type FieldChecklistItem,
  type FieldDayRoute,
  type FieldReminderConfig,
  type FieldLayout,
  type OfflineTransition,
} from '@/lib/field-app';

type ExecutionDetail = {
  event: FieldAppointment;
  execution: {
    notes?: string | null;
    materials?: string | null;
    signatureName?: string | null;
    signatureWaivedReason?: string | null;
    notDoneReason?: string | null;
  } | null;
  checklist: FieldChecklistItem[];
  photos: { id: string; kind: string; caption?: string | null; createdAt: string }[];
};

const QUEUE_KEY = 'inova-field-offline-queue';
const ACTION_LABEL: Record<string, string> = {
  EN_ROUTE: 'Estou a caminho',
  IN_PROGRESS: 'Cheguei, iniciar atendimento',
  COMPLETED: 'Concluir atendimento',
  NOT_DONE: 'Não realizado',
};

function loadQueue(): OfflineTransition[] {
  try {
    return parseOfflineQueue(window.localStorage.getItem(QUEUE_KEY));
  } catch {
    return [];
  }
}

function saveQueue(queue: OfflineTransition[]) {
  try {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* fila é best-effort; backend continua sendo a fonte da verdade */
  }
}

export function FieldAppClient() {
  const role = getSession()?.role ?? null;
  // Espelho de UX da matriz do backend: gestor gere, técnico executa.
  const isManager = isFieldManager(role);
  const canExecute = canExecuteField(role);
  const [layout, setLayout] = useState<FieldLayout>(() => defaultLayoutForRole(role));
  const [appointments, setAppointments] = useState<FieldAppointment[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<OfflineTransition[]>([]);
  const [notes, setNotes] = useState('');
  const [materials, setMaterials] = useState('');
  const [reason, setReason] = useState('');
  const [signatureName, setSignatureName] = useState('');
  const [waivedReason, setWaivedReason] = useState('');
  const [checklistDraft, setChecklistDraft] = useState('');
  const [clientLink, setClientLink] = useState<string | null>(null);
  // Spec 043: rota do dia + lembretes (regra no backend; aqui só apresenta).
  const [dayRoute, setDayRoute] = useState<FieldDayRoute | null>(null);
  const [reminderConfigs, setReminderConfigs] = useState<FieldReminderConfig[]>([]);
  const [reminderTechId, setReminderTechId] = useState<string>('');
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reminderLead, setReminderLead] = useState(60);
  const [reminderChatId, setReminderChatId] = useState('');

  const today = useMemo(() => new Date(), []);
  const ordered = useMemo(() => routeOrder(appointments), [appointments]);
  const todayList = ordered.filter((item) => isSameDay(new Date(item.startsAt), today));
  const next = todayList.find(
    (item) => !['COMPLETED', 'CANCELLED', 'NOT_DONE'].includes(item.status),
  );
  const doneToday = todayList.filter((item) => item.status === 'COMPLETED').length;

  const flushQueue = useCallback(async () => {
    let pending = loadQueue();
    if (pending.length === 0) return;
    for (const item of [...pending]) {
      const result = await apiFetch(`/calendar/events/${item.eventId}/field/transition`, {
        method: 'POST',
        body: item.body,
      });
      if (result.ok) {
        pending = pending.filter((entry) => entry.body.idempotencyKey !== item.body.idempotencyKey);
      } else if (result.error.status >= 400 && result.error.status < 500) {
        // Backend recusou (regra): não adianta reenviar.
        pending = pending.filter((entry) => entry.body.idempotencyKey !== item.body.idempotencyKey);
        setError(`Ação offline recusada pelo servidor: ${result.error.message}`);
      } else {
        break;
      }
    }
    saveQueue(pending);
    setQueue(pending);
  }, []);

  const load = useCallback(async () => {
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const to = new Date(from.getTime() + 7 * 24 * 60 * 60_000);
    const result = await apiFetch<FieldAppointment[]>(
      `/calendar/field/appointments?from=${from.toISOString()}&to=${to.toISOString()}`,
    );
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setAppointments(result.data);
    setSelectedId((current) => current ?? routeOrder(result.data)[0]?.id ?? null);
    const route = await apiFetch<FieldDayRoute>('/calendar/field/route');
    if (route.ok) setDayRoute(route.data);
    const configs = await apiFetch<FieldReminderConfig[]>('/calendar/field/reminders/configs');
    if (configs.ok) setReminderConfigs(configs.data);
  }, [today]);

  const loadDetail = useCallback(async (id: string) => {
    const result = await apiFetch<ExecutionDetail>(`/calendar/events/${id}/field`);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setDetail(result.data);
    setNotes(result.data.execution?.notes ?? '');
    setMaterials(result.data.execution?.materials ?? '');
    setSignatureName(result.data.execution?.signatureName ?? '');
    setWaivedReason(result.data.execution?.signatureWaivedReason ?? '');
    setClientLink(null);
  }, []);

  useEffect(() => {
    setQueue(loadQueue());
    void (async () => {
      await flushQueue();
      await load();
    })();
    const onOnline = () => void flushQueue().then(load);
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flushQueue, load]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // Gestor vê a rota do técnico do atendimento selecionado (backend decide).
  const routeTechId = isManager ? detail?.event.assignedTo?.id : undefined;
  useEffect(() => {
    if (!routeTechId) return;
    void (async () => {
      const route = await apiFetch<FieldDayRoute>(
        `/calendar/field/route?technicianId=${encodeURIComponent(routeTechId)}`,
      );
      if (route.ok) setDayRoute(route.data);
    })();
  }, [routeTechId]);

  async function transition(to: string) {
    if (!detail) return;
    const body: OfflineTransition['body'] = {
      to,
      idempotencyKey: `${detail.event.id}-${to}-${Date.now()}`,
      occurredAt: new Date().toISOString(),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(materials.trim() ? { materials: materials.trim() } : {}),
      ...(to === 'NOT_DONE' && reason.trim() ? { reason: reason.trim() } : {}),
      ...(to === 'COMPLETED' && signatureName.trim()
        ? { signatureName: signatureName.trim() }
        : {}),
      ...(to === 'COMPLETED' && waivedReason.trim()
        ? { signatureWaivedReason: waivedReason.trim() }
        : {}),
    };
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiFetch(`/calendar/events/${detail.event.id}/field/transition`, {
      method: 'POST',
      body,
    });
    setBusy(false);
    if (!result.ok) {
      if (result.error.status >= 500 || !navigator.onLine) {
        const nextQueue = enqueueOffline(loadQueue(), {
          eventId: detail.event.id,
          body,
          queuedAt: new Date().toISOString(),
        });
        saveQueue(nextQueue);
        setQueue(nextQueue);
        setNotice('Sem conexão: ação guardada e será enviada quando a rede voltar.');
        return;
      }
      setError(result.error.message);
      return;
    }
    setNotice(`Atendimento atualizado: ${statusLabel(to)}.`);
    await load();
    await loadDetail(detail.event.id);
  }

  async function toggleChecklist(item: FieldChecklistItem) {
    if (!detail) return;
    const result = await apiFetch(
      `/calendar/events/${detail.event.id}/field/checklist/${item.id}`,
      { method: 'PATCH', body: { done: !item.done } },
    );
    if (!result.ok) setError(result.error.message);
    await loadDetail(detail.event.id);
  }

  async function defineChecklist() {
    if (!detail) return;
    const items = checklistDraft
      .split('\n')
      .map((label) => label.trim())
      .filter(Boolean)
      .map((label) => ({ label, required: true }));
    if (items.length === 0) return;
    const result = await apiFetch(`/calendar/events/${detail.event.id}/field/checklist`, {
      method: 'POST',
      body: { items },
    });
    if (!result.ok) setError(result.error.message);
    else setChecklistDraft('');
    await loadDetail(detail.event.id);
  }

  async function generateClientLink() {
    if (!detail) return;
    const result = await apiFetch<{ token: string; expiresAt: string }>(
      `/calendar/events/${detail.event.id}/field/client-link`,
      { method: 'POST', body: {} },
    );
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setClientLink(`${window.location.origin}/acompanhar#${result.data.token}`);
  }

  async function revokeClientLink() {
    if (!detail) return;
    const result = await apiFetch(`/calendar/events/${detail.event.id}/field/client-link`, {
      method: 'DELETE',
    });
    if (!result.ok) setError(result.error.message);
    else {
      setClientLink(null);
      setNotice('Links do cliente revogados.');
    }
  }

  const technicians = Array.from(
    new Map(
      appointments
        .filter((item) => item.assignedTo)
        .map((item) => [item.assignedTo!.id, item.assignedTo!]),
    ).values(),
  );
  const ownReminder = reminderConfigs[0] ?? null;
  const selectedStop = dayRoute?.stops.find((stop) => stop.id === detail?.event.id) ?? null;

  function pickReminderTech(techId: string) {
    setReminderTechId(techId);
    const existing = reminderConfigs.find((config) => config.userId === techId);
    setReminderEnabled(existing?.enabled ?? false);
    setReminderLead(existing?.leadMinutes ?? 60);
    setReminderChatId(existing?.telegramChatId ?? '');
  }

  async function saveReminderConfig() {
    if (!reminderTechId) return;
    setBusy(true);
    const result = await apiFetch(`/calendar/field/reminders/configs/${reminderTechId}`, {
      method: 'PUT',
      body: {
        enabled: reminderEnabled,
        leadMinutes: reminderLead,
        telegramChatId: reminderChatId.trim() || null,
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setNotice('Lembrete do técnico atualizado.');
    await load();
  }

  const reminderPanel = isManager ? (
    <section className="space-y-3">
      <h3 className="font-semibold">Lembrete Telegram do técnico (gestor)</h3>
      <p className="text-sm opacity-80">
        Aviso pelo bot da Inova antes do atendimento. O técnico precisa ter conversado com o bot;
        informe o id numérico do chat dele.
      </p>
      <select
        value={reminderTechId}
        onChange={(event) => pickReminderTech(event.target.value)}
        className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
        aria-label="Técnico do lembrete"
      >
        <option value="">Selecione o técnico…</option>
        {technicians.map((tech) => (
          <option key={tech.id} value={tech.id}>
            {tech.name}
          </option>
        ))}
      </select>
      {reminderTechId ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={reminderEnabled}
              onChange={(event) => setReminderEnabled(event.target.checked)}
              className="h-5 w-5"
            />
            Lembrete ligado
          </label>
          <label className="text-sm">
            Antecedência (min)
            <input
              type="number"
              min={5}
              max={1440}
              value={reminderLead}
              onChange={(event) => setReminderLead(Number(event.target.value))}
              className="mt-1 w-full rounded-lg border border-line bg-transparent p-3"
            />
          </label>
          <label className="text-sm">
            Chat id no Telegram
            <input
              value={reminderChatId}
              onChange={(event) => setReminderChatId(event.target.value)}
              placeholder="Ex.: 123456789"
              className="mt-1 w-full rounded-lg border border-line bg-transparent p-3"
            />
          </label>
        </div>
      ) : null}
      <button
        type="button"
        className="btn-primary"
        disabled={busy || !reminderTechId}
        onClick={() => void saveReminderConfig()}
      >
        Salvar lembrete
      </button>
    </section>
  ) : (
    <section className="space-y-1">
      <h3 className="font-semibold">Seu lembrete no Telegram</h3>
      <p className="text-sm opacity-80">
        {ownReminder?.enabled
          ? `Ligado: aviso ${ownReminder.leadMinutes} min antes de cada atendimento confirmado.`
          : 'Desligado. Peça ao gestor para ligar o seu lembrete.'}
      </p>
    </section>
  );

  const routePanel = dayRoute?.routeUrl ? (
    <a
      href={dayRoute.routeUrl}
      target="_blank"
      rel="noreferrer"
      className="btn-primary inline-block"
    >
      Abrir rota do dia no mapa ({dayRoute.stops.length} parada
      {dayRoute.stops.length === 1 ? '' : 's'})
    </a>
  ) : null;

  const actions = detail ? nextActions(detail.event.status) : [];
  const completeReady = detail
    ? canComplete(detail.checklist, { signatureName, signatureWaivedReason: waivedReason })
    : false;

  const detailPanel = detail ? (
    <section className="space-y-4">
      <header>
        <h2 className="text-xl font-semibold">{detail.event.title}</h2>
        <p className="text-sm opacity-80">
          {formatDay(detail.event.startsAt)} · {formatTime(detail.event.startsAt)}–
          {formatTime(detail.event.endsAt)} · {statusLabel(detail.event.status)}
          {detail.event.assignedTo ? ` · ${detail.event.assignedTo.name}` : ''}
        </p>
        {detail.event.address ? <p className="mt-1 text-sm">{detail.event.address}</p> : null}
        {selectedStop?.mapsUrl ? (
          <p className="mt-1 text-sm">
            <a
              href={selectedStop.mapsUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline"
            >
              Como chegar (mapa)
            </a>
          </p>
        ) : null}
        {detail.event.notes ? (
          <p className="mt-1 text-sm opacity-80">{detail.event.notes}</p>
        ) : null}
      </header>

      {detail.checklist.length > 0 ? (
        <div className="space-y-2">
          <h3 className="font-semibold">Checklist</h3>
          {detail.checklist.map((item) => (
            <label key={item.id} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={item.done}
                disabled={busy || !canExecute || !actions.length}
                onChange={() => void toggleChecklist(item)}
                className="h-5 w-5"
              />
              <span className={item.done ? 'line-through opacity-60' : ''}>
                {item.label}
                {item.required ? ' *' : ''}
              </span>
            </label>
          ))}
        </div>
      ) : null}

      {isManager && actions.length > 0 ? (
        <div className="space-y-2">
          <h3 className="font-semibold">Definir checklist (gestor)</h3>
          <textarea
            value={checklistDraft}
            onChange={(event) => setChecklistDraft(event.target.value)}
            rows={3}
            placeholder={'Um item por linha\nEx.: Testar com o cliente'}
            className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
          />
          <button type="button" className="btn-ghost" onClick={() => void defineChecklist()}>
            Salvar checklist
          </button>
        </div>
      ) : null}

      {detail.photos.length > 0 ? (
        <p className="text-sm opacity-80">
          Fotos registradas: {detail.photos.length} (
          {detail.photos.map((photo) => photo.kind).join(', ')})
        </p>
      ) : null}

      {canExecute && actions.length > 0 ? (
        <div className="space-y-3">
          <textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={3}
            placeholder="Notas do atendimento"
            className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
          />
          <input
            value={materials}
            onChange={(event) => setMaterials(event.target.value)}
            placeholder="Materiais utilizados"
            className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
          />
          {actions.includes('COMPLETED') ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={signatureName}
                onChange={(event) => setSignatureName(event.target.value)}
                placeholder="Nome de quem assinou (cliente)"
                className="rounded-lg border border-line bg-transparent p-3 text-sm"
              />
              <input
                value={waivedReason}
                onChange={(event) => setWaivedReason(event.target.value)}
                placeholder="Ou justificativa de ausência do cliente"
                className="rounded-lg border border-line bg-transparent p-3 text-sm"
              />
            </div>
          ) : null}
          {actions.includes('NOT_DONE') ? (
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Motivo se não realizado (obrigatório nesse caso)"
              className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
            />
          ) : null}
          <div className="flex flex-wrap gap-3">
            {actions.map((action) => (
              <button
                key={action}
                type="button"
                disabled={
                  busy ||
                  (action === 'COMPLETED' && !completeReady) ||
                  (action === 'NOT_DONE' && !reason.trim())
                }
                onClick={() => void transition(action)}
                className={action === 'NOT_DONE' ? 'btn-ghost' : 'btn-primary'}
              >
                {ACTION_LABEL[action] ?? action}
              </button>
            ))}
          </div>
          {actions.includes('COMPLETED') && !completeReady ? (
            <p className="text-sm opacity-80">
              Para concluir: checklist obrigatório completo e assinatura ou justificativa.
            </p>
          ) : null}
        </div>
      ) : null}

      {isManager ? (
        <div className="space-y-2 border-t border-line pt-4">
          <h3 className="font-semibold">Link do cliente</h3>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn-ghost" onClick={() => void generateClientLink()}>
              Gerar link de acompanhamento
            </button>
            <button type="button" className="btn-ghost" onClick={() => void revokeClientLink()}>
              Revogar links
            </button>
          </div>
          {clientLink ? (
            <p className="break-all text-sm">
              Envie ao cliente: <span className="font-medium">{clientLink}</span>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  ) : (
    <p className="text-sm opacity-80">Selecione um atendimento.</p>
  );

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">App do técnico</h1>
        <p className="text-sm opacity-80">
          {layout === 'A'
            ? 'Sua rota do dia, em ordem. Toque no atendimento para executar.'
            : 'Painel de comando da equipe em campo.'}
          {queue.length > 0 ? ` ${queue.length} ação(ões) aguardando conexão.` : ''}
        </p>
      </div>
      <div className="flex gap-2" role="group" aria-label="Layout">
        {(['A', 'B'] as FieldLayout[]).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setLayout(option)}
            className={layout === option ? 'btn-primary' : 'btn-ghost'}
          >
            Layout {option}
          </button>
        ))}
      </div>
    </div>
  );

  if (layout === 'A') {
    return (
      <div className="mx-auto max-w-2xl space-y-5 rounded-2xl bg-[#f4f1ec] p-4 text-[#1b1b1d] sm:p-6">
        {header}
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        {notice ? <p className="text-sm text-green-800">{notice}</p> : null}
        {next ? (
          <button
            type="button"
            onClick={() => setSelectedId(next.id)}
            className="block w-full rounded-2xl bg-[#fb640a] p-5 text-left text-[#160b04]"
          >
            <span className="text-sm font-medium">
              Próximo atendimento · {formatTime(next.startsAt)}
            </span>
            <span className="mt-1 block text-xl font-semibold">{next.title}</span>
            {next.address ? <span className="mt-1 block text-sm">{next.address}</span> : null}
          </button>
        ) : null}
        <ol className="relative space-y-3 border-l-2 border-[#fb640a]/40 pl-5">
          {ordered.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => setSelectedId(item.id)}
                className={`block w-full rounded-xl border bg-white p-4 text-left ${
                  selectedId === item.id ? 'border-[#fb640a]' : 'border-black/10'
                }`}
              >
                <span className="text-sm font-medium">
                  {formatDay(item.startsAt)} · {formatTime(item.startsAt)} ·{' '}
                  {statusLabel(item.status)}
                </span>
                <span className="mt-1 block font-semibold">{item.title}</span>
                {item.address ? (
                  <span className="block text-sm opacity-70">{item.address}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ol>
        {ordered.length === 0 ? (
          <p className="text-sm opacity-70">Nenhum atendimento nos próximos 7 dias.</p>
        ) : null}
        {routePanel}
        <div className="rounded-2xl bg-white p-5">{reminderPanel}</div>
        <div className="rounded-2xl bg-white p-5">{detailPanel}</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}
      {error ? <p className="text-sm text-red-400">{error}</p> : null}
      {notice ? <p className="text-sm text-green-400">{notice}</p> : null}
      <section className="grid gap-3 sm:grid-cols-4">
        {[
          ['Hoje', String(todayList.length)],
          ['Concluídos hoje', String(doneToday)],
          ['Próximo', next ? formatTime(next.startsAt) : '—'],
          ['Semana', String(ordered.length)],
        ].map(([label, value]) => (
          <div key={label} className="card-panel">
            <p className="text-sm opacity-70">{label}</p>
            <p className="mt-1 text-2xl font-semibold">{value}</p>
          </div>
        ))}
      </section>
      {routePanel}
      <section className="card-panel">{reminderPanel}</section>
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="opacity-70">
                <th className="py-2 pr-3">Quando</th>
                <th className="py-2 pr-3">Atendimento</th>
                <th className="py-2 pr-3">Técnico</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((item) => (
                <tr
                  key={item.id}
                  onClick={() => setSelectedId(item.id)}
                  className={`cursor-pointer border-t border-line ${
                    selectedId === item.id ? 'text-[#fb640a]' : ''
                  }`}
                >
                  <td className="py-3 pr-3">
                    {formatDay(item.startsAt)} {formatTime(item.startsAt)}
                  </td>
                  <td className="py-3 pr-3 font-medium">{item.title}</td>
                  <td className="py-3 pr-3">{item.assignedTo?.name ?? '—'}</td>
                  <td className="py-3">{statusLabel(item.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ordered.length === 0 ? (
            <p className="py-4 text-sm opacity-70">Nenhum atendimento nos próximos 7 dias.</p>
          ) : null}
        </section>
        <section className="card-panel">{detailPanel}</section>
      </div>
    </div>
  );
}
