'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { apiDownloadText, apiFetch } from '@/lib/api';
import { getSession } from '@/lib/auth';
import { parseAgendaLinkContext, type AgendaLinkContext } from '@/lib/agenda-link';

type EventStatus =
  'REQUESTED' | 'CONFIRMED' | 'EN_ROUTE' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
type ServiceType =
  'INSTALLATION' | 'MAINTENANCE' | 'TECHNICAL_VISIT' | 'QUOTE' | 'FOLLOW_UP' | 'BLOCK' | 'OTHER';
type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

type AgendaEvent = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  type?: string;
  provider?: string;
  readOnly?: boolean;
  status?: EventStatus | string;
  serviceType?: ServiceType | null;
  priority?: Priority;
  address?: string | null;
  travelMinutes?: number;
  notes?: string | null;
  assignedToId?: string | null;
  assignedTo?: { id: string; name: string } | null;
  retentionExpiresAt?: string | null;
  lead?: {
    id: string;
    title: string;
    contact?: { id: string; name: string; phone?: string | null } | null;
  } | null;
  conversation?: {
    id: string;
    contact?: { id: string; name: string; phone?: string | null } | null;
  } | null;
};

type AgendaPayload = {
  from: string;
  to: string;
  events: AgendaEvent[];
  tasks: AgendaEvent[];
};

type Technician = { id: string; name: string; role?: string };

type AvailabilityWindow = { weekday: number; start: string; end: string };
type AvailabilityConfig = {
  timezone: string;
  windows: AvailabilityWindow[];
  durationMinutes: number;
  travelMinutes: number;
  minNoticeHours: number;
  horizonDays: number;
  retentionHours: number;
  bookingMode: 'REQUEST' | 'DIRECT';
  technicianIds: string[];
};

const WEEKDAY_LABEL = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

const STATUS_LABEL: Record<EventStatus, string> = {
  REQUESTED: 'Solicitado',
  CONFIRMED: 'Confirmado',
  EN_ROUTE: 'Em deslocamento',
  IN_PROGRESS: 'Em atendimento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
};

const STATUS_COLOR: Record<EventStatus, string> = {
  REQUESTED: '#f59e0b',
  CONFIRMED: '#38bdf8',
  EN_ROUTE: '#a78bfa',
  IN_PROGRESS: '#fb923c',
  COMPLETED: '#34d399',
  CANCELLED: '#f87171',
};

/** Same transitions the API enforces (PR #6). */
const TRANSITIONS: Record<EventStatus, EventStatus[]> = {
  REQUESTED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['EN_ROUTE', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  EN_ROUTE: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: ['REQUESTED', 'CONFIRMED'],
};

const SERVICE_LABEL: Record<ServiceType, string> = {
  INSTALLATION: 'Instalação',
  MAINTENANCE: 'Manutenção',
  TECHNICAL_VISIT: 'Visita técnica',
  QUOTE: 'Orçamento',
  FOLLOW_UP: 'Follow-up',
  BLOCK: 'Bloqueio',
  OTHER: 'Outro',
};

const PRIORITY_LABEL: Record<Priority, string> = {
  LOW: 'Baixa',
  MEDIUM: 'Média',
  HIGH: 'Alta',
  URGENT: 'Urgente',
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

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function clientLabel(item: AgendaEvent): string | null {
  const contact = item.lead?.contact ?? item.conversation?.contact;
  if (contact?.name) return contact.phone ? `${contact.name} · ${contact.phone}` : contact.name;
  return item.lead?.title ?? null;
}

function isEventStatus(value?: string): value is EventStatus {
  return !!value && value in STATUS_LABEL;
}

type FormState = {
  title: string;
  when: string;
  durationMinutes: number;
  assignedToId: string;
  status: EventStatus;
  serviceType: ServiceType | '';
  priority: Priority;
  address: string;
  travelMinutes: number;
  notes: string;
};

const EMPTY_FORM: FormState = {
  title: '',
  when: '',
  durationMinutes: 60,
  assignedToId: '',
  status: 'CONFIRMED',
  serviceType: '',
  priority: 'MEDIUM',
  address: '',
  travelMinutes: 0,
  notes: '',
};

export function AgendaClient() {
  // Spec 048: técnico (SUPPORT) e VIEWER só visualizam a agenda.
  const canWriteAgenda = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'].includes(
    getSession()?.role ?? '',
  );
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()));
  const [data, setData] = useState<AgendaPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [filterTech, setFilterTech] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [selected, setSelected] = useState<AgendaEvent | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [linkContext, setLinkContext] = useState<AgendaLinkContext | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmTech, setConfirmTech] = useState('');
  const [confirmTravel, setConfirmTravel] = useState(20);
  const [actingOnRequest, setActingOnRequest] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityConfig | null>(null);
  const [savingAvailability, setSavingAvailability] = useState(false);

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
    if (filterTech) params.set('assignedToId', filterTech);
    if (filterStatus) params.set('status', filterStatus);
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
  }, [range.from, range.to, filterTech, filterStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void apiFetch<Technician[]>('/calendar/technicians').then((result) => {
      if (result.ok && Array.isArray(result.data)) setTechnicians(result.data);
    });
  }, []);

  useEffect(() => {
    void apiFetch<AvailabilityConfig>('/calendar/availability-config').then((result) => {
      if (result.ok) setAvailability(result.data);
    });
  }, []);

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

  // Criação a partir de /atendimento ou do lead: vínculos e título vêm
  // por query params (ver lib/agenda-link). Só pré-preenche; quem salva
  // continua sendo o formulário/API da agenda.
  useEffect(() => {
    const context = parseAgendaLinkContext(window.location.search);
    if (!context.conversationId && !context.leadId) return;
    setLinkContext(context);
    if (context.title) {
      setForm((current) => (current.title ? current : { ...current, title: context.title! }));
    }
    setNotice('Atendimento vinculado ao cliente abaixo. Escolha data, técnico e salve.');
  }, []);

  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(anchor);
    day.setDate(day.getDate() + index);
    return day;
  });

  const items = [...(data?.events ?? []), ...(data?.tasks ?? [])];

  function showError(status: number, message: string) {
    setNotice(
      status === 409
        ? `Conflito de horário: ${message} Ajuste o horário, o deslocamento ou o técnico.`
        : message,
    );
  }

  function startEdit(item: AgendaEvent) {
    const duration = Math.max(
      5,
      Math.round((new Date(item.endsAt).getTime() - new Date(item.startsAt).getTime()) / 60000),
    );
    setEditingId(item.id);
    setLinkContext(null);
    setSelected(item);
    setForm({
      title: item.title,
      when: toLocalInput(item.startsAt),
      durationMinutes: duration,
      assignedToId: item.assignedToId ?? item.assignedTo?.id ?? '',
      status: isEventStatus(item.status) ? item.status : 'CONFIRMED',
      serviceType: item.serviceType ?? '',
      priority: item.priority ?? 'MEDIUM',
      address: item.address ?? '',
      travelMinutes: item.travelMinutes ?? 0,
      notes: item.notes ?? '',
    });
  }

  function resetForm() {
    setEditingId(null);
    setLinkContext(null);
    setForm(EMPTY_FORM);
  }

  async function saveEvent() {
    if (!form.title.trim() || !form.when || saving) return;
    const starts = new Date(form.when);
    const ends = new Date(starts.getTime() + form.durationMinutes * 60 * 1000);
    const body = {
      title: form.title.trim(),
      startsAt: starts.toISOString(),
      endsAt: ends.toISOString(),
      status: form.status,
      serviceType: form.serviceType || null,
      priority: form.priority,
      address: form.address.trim() || null,
      travelMinutes: form.travelMinutes,
      notes: form.notes.trim() || null,
      assignedToId: form.assignedToId || null,
    };
    setSaving(true);
    const result = editingId
      ? await apiFetch(`/calendar/events/${editingId}`, { method: 'PATCH', body })
      : await apiFetch('/calendar/events', {
          method: 'POST',
          body: {
            ...body,
            serviceType: form.serviceType || undefined,
            type: 'meeting',
            conversationId: linkContext?.conversationId ?? undefined,
            leadId: linkContext?.leadId ?? undefined,
          },
        });
    setSaving(false);
    if (!result.ok) {
      showError(result.error.status, result.error.message);
      return;
    }
    setNotice(editingId ? 'Atendimento atualizado.' : 'Atendimento agendado.');
    resetForm();
    setSelected(null);
    await load();
  }

  // Atualiza o card na hora, sem depender do recarregamento da lista:
  // após confirmar/recusar/cancelar, o status novo aparece imediatamente
  // e o load() em seguida só reconcilia com o servidor.
  function patchLocalEvent(id: string, patch: Partial<AgendaEvent>) {
    setData((current) =>
      current
        ? {
            ...current,
            events: current.events.map((event) =>
              event.id === id ? { ...event, ...patch } : event,
            ),
          }
        : current,
    );
  }

  async function changeStatus(item: AgendaEvent, status: EventStatus) {
    const result =
      status === 'CANCELLED'
        ? await apiFetch(`/calendar/events/${item.id}`, { method: 'DELETE' })
        : await apiFetch(`/calendar/events/${item.id}`, { method: 'PATCH', body: { status } });
    if (!result.ok) {
      showError(result.error.status, result.error.message);
      return;
    }
    patchLocalEvent(item.id, { status, retentionExpiresAt: null });
    setNotice(`Status atualizado para ${STATUS_LABEL[status].toLowerCase()}.`);
    setSelected(null);
    if (editingId === item.id) resetForm();
    await load();
  }

  function selectItem(item: AgendaEvent) {
    setSelected(item);
    setConfirmTech(item.assignedToId ?? item.assignedTo?.id ?? '');
    setConfirmTravel(item.travelMinutes ?? 20);
  }

  async function confirmRequest(item: AgendaEvent) {
    if (!confirmTech || actingOnRequest) return;
    setActingOnRequest(true);
    const result = await apiFetch(`/calendar/events/${item.id}/confirm`, {
      method: 'POST',
      body: { assignedToId: confirmTech, travelMinutes: confirmTravel },
    });
    setActingOnRequest(false);
    if (!result.ok) {
      showError(result.error.status, result.error.message);
      return;
    }
    patchLocalEvent(item.id, {
      status: 'CONFIRMED',
      retentionExpiresAt: null,
      assignedToId: confirmTech,
      travelMinutes: confirmTravel,
      assignedTo: technicians.find((tech) => tech.id === confirmTech) ?? item.assignedTo,
    });
    setNotice('Solicitação confirmada. Avise o cliente pelo WhatsApp.');
    setSelected(null);
    await load();
  }

  async function rejectRequest(item: AgendaEvent) {
    if (actingOnRequest) return;
    setActingOnRequest(true);
    const result = await apiFetch(`/calendar/events/${item.id}/reject`, {
      method: 'POST',
      body: {},
    });
    setActingOnRequest(false);
    if (!result.ok) {
      showError(result.error.status, result.error.message);
      return;
    }
    patchLocalEvent(item.id, { status: 'CANCELLED', retentionExpiresAt: null });
    setNotice('Solicitação recusada; horário liberado e lead preservado.');
    setSelected(null);
    await load();
  }

  async function exportCsv() {
    const params = new URLSearchParams({
      from: range.from.toISOString(),
      to: range.to.toISOString(),
    });
    if (filterTech) params.set('assignedToId', filterTech);
    if (filterStatus) params.set('status', filterStatus);
    setExporting(true);
    const result = await apiDownloadText(`/calendar/events/export.csv?${params.toString()}`);
    setExporting(false);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    const text = result.data.startsWith('\uFEFF') ? result.data : `\uFEFF${result.data}`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    const pad = (value: number) => String(value).padStart(2, '0');
    link.href = url;
    link.download = `agenda-${range.from.getFullYear()}-${pad(range.from.getMonth() + 1)}-${pad(range.from.getDate())}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice('CSV exportado com os filtros atuais.');
  }

  async function saveAvailability() {
    if (!availability || savingAvailability) return;
    setSavingAvailability(true);
    const result = await apiFetch<AvailabilityConfig>('/calendar/availability-config', {
      method: 'PUT',
      body: availability,
    });
    setSavingAvailability(false);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setAvailability(result.data);
    setNotice('Configuração de disponibilidade salva.');
  }

  function patchWindow(weekday: number, patch: Partial<AvailabilityWindow> | null) {
    if (!availability) return;
    const windows = availability.windows.filter((w) => w.weekday !== weekday);
    if (patch) {
      const current = availability.windows.find((w) => w.weekday === weekday) ?? {
        weekday,
        start: '08:00',
        end: '18:30',
      };
      windows.push({ ...current, ...patch, weekday });
    }
    windows.sort((a, b) => a.weekday - b.weekday);
    setAvailability({ ...availability, windows });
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

  const selectedStatus = selected && isEventStatus(selected.status) ? selected.status : null;
  const selectedClient = selected ? clientLabel(selected) : null;

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Agenda"
        description="Agenda completa da semana: atendimentos técnicos, tarefas com prazo e calendários Google/Outlook."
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
        <select
          className="input-field w-auto"
          aria-label="Filtrar por técnico"
          value={filterTech}
          onChange={(event) => setFilterTech(event.target.value)}
        >
          <option value="">Todos os técnicos</option>
          {technicians.map((tech) => (
            <option key={tech.id} value={tech.id}>
              {tech.name}
            </option>
          ))}
        </select>
        <select
          className="input-field w-auto"
          aria-label="Filtrar por status"
          value={filterStatus}
          onChange={(event) => setFilterStatus(event.target.value)}
        >
          <option value="">Todos os status</option>
          {(Object.keys(STATUS_LABEL) as EventStatus[]).map((status) => (
            <option key={status} value={status}>
              {STATUS_LABEL[status]}
            </option>
          ))}
        </select>
        {canWriteAgenda ? (
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={exporting}
            onClick={() => void exportCsv()}
          >
            {exporting ? 'Exportando…' : 'Exportar CSV'}
          </button>
        ) : null}
      </div>

      {availability && ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(getSession()?.role ?? '') ? (
        <details className="card-panel mb-4">
          <summary className="cursor-pointer text-sm font-medium text-bone">
            Disponibilidade pública (página de horários livres)
          </summary>
          <p className="mb-3 mt-2 text-xs text-faint">
            Regras que a página pública vai usar. Padrão: solicitação com a sua confirmação. Sem
            nenhum técnico participante marcado, nenhum horário é oferecido.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {WEEKDAY_LABEL.map((label, weekday) => {
              const window = availability.windows.find((w) => w.weekday === weekday);
              return (
                <div key={weekday} className="flex items-center gap-2 text-xs text-faint">
                  <label className="flex w-20 items-center gap-1">
                    <input
                      type="checkbox"
                      checked={!!window}
                      onChange={(event) => patchWindow(weekday, event.target.checked ? {} : null)}
                    />
                    {label}
                  </label>
                  <input
                    className="input-field w-auto"
                    type="time"
                    aria-label={`${label} início`}
                    disabled={!window}
                    value={window?.start ?? '08:00'}
                    onChange={(event) => patchWindow(weekday, { start: event.target.value })}
                  />
                  <input
                    className="input-field w-auto"
                    type="time"
                    aria-label={`${label} fim`}
                    disabled={!window}
                    value={window?.end ?? '18:30'}
                    onChange={(event) => patchWindow(weekday, { end: event.target.value })}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {(
              [
                ['durationMinutes', 'Duração padrão (min)'],
                ['travelMinutes', 'Folga/deslocamento (min)'],
                ['minNoticeHours', 'Antecedência mínima (h)'],
                ['horizonDays', 'Horizonte (dias)'],
                ['retentionHours', 'Retenção da solicitação (h)'],
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="text-xs text-faint">
                {label}
                <input
                  className="input-field"
                  type="number"
                  value={availability[field]}
                  onChange={(event) =>
                    setAvailability({ ...availability, [field]: Number(event.target.value) })
                  }
                />
              </label>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="text-xs text-faint">
              Modo de reserva
              <select
                className="input-field"
                value={availability.bookingMode}
                onChange={(event) =>
                  setAvailability({
                    ...availability,
                    bookingMode: event.target.value as AvailabilityConfig['bookingMode'],
                  })
                }
              >
                <option value="REQUEST">Solicitação (eu confirmo)</option>
                <option value="DIRECT">Reserva direta</option>
              </select>
            </label>
            <div className="text-xs text-faint">
              Técnicos participantes
              <div className="mt-1 flex flex-wrap gap-3">
                {technicians.map((tech) => (
                  <label key={tech.id} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={availability.technicianIds.includes(tech.id)}
                      onChange={(event) =>
                        setAvailability({
                          ...availability,
                          technicianIds: event.target.checked
                            ? [...availability.technicianIds, tech.id]
                            : availability.technicianIds.filter((id) => id !== tech.id),
                        })
                      }
                    />
                    {tech.name}
                  </label>
                ))}
              </div>
            </div>
            <button
              type="button"
              className="btn-ghost text-xs"
              disabled={savingAvailability}
              onClick={() => void saveAvailability()}
            >
              {savingAvailability ? 'Salvando…' : 'Salvar disponibilidade'}
            </button>
          </div>
        </details>
      ) : null}

      {canWriteAgenda ? (
        <section className="card-panel mb-4">
          <h2 className="mb-3 text-sm font-medium text-bone">
            {editingId ? 'Editar atendimento' : 'Novo atendimento'}
          </h2>
          {!editingId && linkContext ? (
            <p className="mb-3 text-xs text-faint">
              Cliente vinculado:{' '}
              <span className="text-bone">
                {linkContext.client || linkContext.title || 'conversa/lead selecionado'}
              </span>
              {linkContext.conversationId ? ' · origem: conversa' : ''}
              {linkContext.leadId ? ' · origem: lead' : ''}{' '}
              <button
                type="button"
                className="text-flame underline"
                onClick={() => setLinkContext(null)}
              >
                Limpar vínculo
              </button>
            </p>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input
              className="input-field sm:col-span-2"
              placeholder="Título do atendimento"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
            />
            <input
              className="input-field"
              type="datetime-local"
              aria-label="Data e hora de início"
              value={form.when}
              onChange={(event) => setForm({ ...form, when: event.target.value })}
            />
            <label className="text-xs text-faint">
              Duração (min)
              <input
                className="input-field"
                type="number"
                min={5}
                step={5}
                value={form.durationMinutes}
                onChange={(event) =>
                  setForm({ ...form, durationMinutes: Number(event.target.value) || 60 })
                }
              />
            </label>
            <select
              className="input-field"
              aria-label="Técnico responsável"
              value={form.assignedToId}
              onChange={(event) => setForm({ ...form, assignedToId: event.target.value })}
            >
              <option value="">Sem técnico</option>
              {technicians.map((tech) => (
                <option key={tech.id} value={tech.id}>
                  {tech.name}
                </option>
              ))}
            </select>
            <select
              className="input-field"
              aria-label="Tipo de serviço"
              value={form.serviceType}
              onChange={(event) =>
                setForm({ ...form, serviceType: event.target.value as ServiceType | '' })
              }
            >
              <option value="">Tipo de serviço</option>
              {(Object.keys(SERVICE_LABEL) as ServiceType[]).map((type) => (
                <option key={type} value={type}>
                  {SERVICE_LABEL[type]}
                </option>
              ))}
            </select>
            <select
              className="input-field"
              aria-label="Prioridade"
              value={form.priority}
              onChange={(event) => setForm({ ...form, priority: event.target.value as Priority })}
            >
              {(Object.keys(PRIORITY_LABEL) as Priority[]).map((priority) => (
                <option key={priority} value={priority}>
                  Prioridade {PRIORITY_LABEL[priority].toLowerCase()}
                </option>
              ))}
            </select>
            <select
              className="input-field"
              aria-label="Status"
              value={form.status}
              onChange={(event) => setForm({ ...form, status: event.target.value as EventStatus })}
            >
              {(editingId
                ? [form.status, ...TRANSITIONS[form.status]]
                : (['REQUESTED', 'CONFIRMED'] as EventStatus[])
              ).map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABEL[status]}
                </option>
              ))}
            </select>
            <input
              className="input-field sm:col-span-2"
              placeholder="Endereço do atendimento"
              value={form.address}
              onChange={(event) => setForm({ ...form, address: event.target.value })}
            />
            <label className="text-xs text-faint">
              Deslocamento (min)
              <input
                className="input-field"
                type="number"
                min={0}
                max={1440}
                step={5}
                value={form.travelMinutes}
                onChange={(event) =>
                  setForm({ ...form, travelMinutes: Number(event.target.value) || 0 })
                }
              />
            </label>
            <input
              className="input-field"
              placeholder="Observações internas"
              value={form.notes}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
            />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary text-xs"
              disabled={saving || !form.title.trim() || !form.when}
              onClick={() => void saveEvent()}
            >
              {editingId ? 'Salvar alterações' : 'Agendar atendimento'}
            </button>
            {editingId ? (
              <button type="button" className="btn-ghost text-xs" onClick={resetForm}>
                Cancelar edição
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {selected ? (
        <section className="card-panel mb-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-bone">{selected.title}</h2>
              <p className="mt-1 text-xs text-faint">
                {new Date(selected.startsAt).toLocaleDateString('pt-BR')} ·{' '}
                {formatTime(selected.startsAt)}–{formatTime(selected.endsAt)}
                {selectedStatus ? ` · ${STATUS_LABEL[selectedStatus]}` : ''}
                {selected.serviceType ? ` · ${SERVICE_LABEL[selected.serviceType]}` : ''}
                {selected.priority
                  ? ` · Prioridade ${PRIORITY_LABEL[selected.priority].toLowerCase()}`
                  : ''}
              </p>
              {selectedClient ? (
                <p className="mt-1 text-xs text-faint">Cliente: {selectedClient}</p>
              ) : null}
              {selected.assignedTo?.name ? (
                <p className="mt-1 text-xs text-faint">Técnico: {selected.assignedTo.name}</p>
              ) : null}
              {selected.address ? (
                <p className="mt-1 text-xs text-faint">Endereço: {selected.address}</p>
              ) : null}
              {selected.travelMinutes ? (
                <p className="mt-1 text-xs text-faint">
                  Deslocamento: {selected.travelMinutes} min
                </p>
              ) : null}
              {selectedStatus === 'REQUESTED' && selected.retentionExpiresAt ? (
                <p className="mt-1 text-xs text-faint">
                  Horário segurado até{' '}
                  {new Date(selected.retentionExpiresAt).toLocaleString('pt-BR', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  ; sem confirmação, expira e o horário libera (o lead fica).
                </p>
              ) : null}
              {selected.notes ? (
                <p className="mt-1 text-xs text-faint">Observações: {selected.notes}</p>
              ) : null}
            </div>
            <button type="button" className="btn-ghost text-xs" onClick={() => setSelected(null)}>
              Fechar
            </button>
          </div>
          {canWriteAgenda &&
          !selected.readOnly &&
          selected.provider !== 'google' &&
          selected.provider !== 'outlook' ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => startEdit(selected)}
              >
                Editar
              </button>
              {selectedStatus === 'REQUESTED' ? (
                <>
                  <select
                    className="input-field w-auto"
                    aria-label="Técnico que vai atender"
                    value={confirmTech}
                    onChange={(event) => setConfirmTech(event.target.value)}
                  >
                    <option value="">Escolha o técnico</option>
                    {technicians.map((tech) => (
                      <option key={tech.id} value={tech.id}>
                        {tech.name}
                      </option>
                    ))}
                  </select>
                  <label className="text-xs text-faint">
                    Deslocamento (min)
                    <input
                      className="input-field w-auto"
                      type="number"
                      min={0}
                      max={1440}
                      step={5}
                      value={confirmTravel}
                      onChange={(event) => setConfirmTravel(Number(event.target.value) || 0)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn-primary text-xs"
                    disabled={!confirmTech || actingOnRequest}
                    onClick={() => void confirmRequest(selected)}
                  >
                    Confirmar solicitação
                  </button>
                  <button
                    type="button"
                    className="btn-ghost text-xs"
                    disabled={actingOnRequest}
                    onClick={() => void rejectRequest(selected)}
                  >
                    Recusar solicitação
                  </button>
                </>
              ) : selectedStatus ? (
                TRANSITIONS[selectedStatus].map((status) => (
                  <button
                    key={status}
                    type="button"
                    className="btn-ghost text-xs"
                    onClick={() => void changeStatus(selected, status)}
                  >
                    {status === 'CANCELLED'
                      ? 'Cancelar atendimento'
                      : `Marcar ${STATUS_LABEL[status].toLowerCase()}`}
                  </button>
                ))
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title="Agenda vazia nesta semana"
          description="Agende um atendimento ou conecte Google/Outlook."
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
                  {dayItems.map((item) => {
                    const status = isEventStatus(item.status) ? item.status : null;
                    const client = clientLabel(item);
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => selectItem(item)}
                          className="w-full rounded-md border border-line bg-ink/30 px-2 py-1 text-left text-xs text-bone"
                          style={
                            status ? { borderLeft: `3px solid ${STATUS_COLOR[status]}` } : undefined
                          }
                        >
                          <p className="font-medium">{item.title}</p>
                          <p className="text-faint">
                            {formatTime(item.startsAt)}–{formatTime(item.endsAt)}
                            {status ? ` · ${STATUS_LABEL[status]}` : ''}
                          </p>
                          {item.assignedTo?.name ? (
                            <p className="text-faint">Técnico: {item.assignedTo.name}</p>
                          ) : null}
                          {client ? <p className="text-faint">{client}</p> : null}
                          {item.serviceType ? (
                            <p className="text-faint">{SERVICE_LABEL[item.serviceType]}</p>
                          ) : null}
                          {status === 'REQUESTED' && item.retentionExpiresAt ? (
                            <p className="text-faint">
                              Segurado até{' '}
                              {new Date(item.retentionExpiresAt).toLocaleString('pt-BR', {
                                day: '2-digit',
                                month: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </p>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
