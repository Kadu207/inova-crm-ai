'use client';

/**
 * Spec 038 — telas do app do técnico, híbrido aprovado por Carlos:
 * layout A (claro, linha do tempo) p/ técnico/cliente e layout B
 * (painel de comando grafite) p/ gestor. Apresentação por papel com
 * alternância manual; regra/permissão/validação só no backend
 * (/calendar/field/*). Transições sem rede vão p/ fila offline com
 * chave de idempotência e são reenviadas quando a conexão volta.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiDownloadBlob, apiFetch, apiUploadForm } from '@/lib/api';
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
  parseUploadIntents,
  uploadIntentKey,
  completeUploadIntent,
  photoKindLabel,
  routeOrder,
  statusLabel,
  uploadBlockedReason,
  type FieldAppointment,
  type FieldChecklistItem,
  type FieldDayRoute,
  type FieldReminderConfig,
  type FieldTechnician,
  type FieldPhoto,
  type FieldPhotoKind,
  type FieldLayout,
  type OfflineTransition,
} from '@/lib/field-app';

type ExecutionDetail = {
  event: FieldAppointment;
  execution: {
    notes?: string | null;
    materials?: string | null;
    signatureName?: string | null;
    hasSignature?: boolean;
    signatureWaivedReason?: string | null;
    notDoneReason?: string | null;
  } | null;
  checklist: FieldChecklistItem[];
  photos: FieldPhoto[];
};

const QUEUE_KEY = 'inova-field-offline-queue';
const UPLOAD_INTENTS_KEY = 'inova-field-upload-intents';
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

/**
 * Spec 061 fatia 4: chave da intenção de upload foto/assinatura persiste
 * por 7 dias no aparelho (só metadado). Retry/sync tardio repete a
 * chave e o backend deduplica; sucesso encerra a intenção.
 */
function loadUploadIntents() {
  try {
    return parseUploadIntents(window.localStorage.getItem(UPLOAD_INTENTS_KEY));
  } catch {
    return [];
  }
}

function saveUploadIntents(intents: ReturnType<typeof parseUploadIntents>) {
  try {
    window.localStorage.setItem(UPLOAD_INTENTS_KEY, JSON.stringify(intents));
  } catch {
    /* best-effort; sem persistir, o retry na mesma tela ainda repete */
  }
}

export function FieldAppClient() {
  const role = getSession()?.role ?? null;
  // Espelho de UX da matriz do backend: gestor gere, técnico executa.
  const isManager = isFieldManager(role);
  const canExecute = canExecuteField(role);
  const [layout, setLayout] = useState<FieldLayout>(() => defaultLayoutForRole(role));
  // Spec 053: btn-ghost é claro (tema grafite); no layout A o texto sumia.
  const ghostButton =
    layout === 'A'
      ? 'inline-flex min-h-11 items-center justify-center rounded-md border border-black/25 bg-transparent px-4 py-2.5 text-sm font-medium text-[#1b1b1d] transition-colors hover:border-[#fb640a] hover:text-[#c24e00] sm:min-h-0 sm:py-2'
      : 'btn-ghost';
  // Spec 070: sem color-scheme, a lista nativa do select abre branca no
  // Chrome/Windows e as option herdam o texto claro do tema grafite
  // (nomes quase invisíveis no layout B). Fundo/texto/color-scheme
  // explícitos por layout, no select e nas option.
  const technicianSelectClass =
    layout === 'A'
      ? 'w-full rounded-lg border border-black/25 bg-white p-3 text-sm text-[#1b1b1d] [color-scheme:light]'
      : 'w-full rounded-lg border border-line bg-[#232326] p-3 text-sm text-[#f4f1ec] [color-scheme:dark]';
  const technicianOptionClass =
    layout === 'A' ? 'bg-white text-[#1b1b1d]' : 'bg-[#232326] text-[#f4f1ec]';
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
  // Spec 044: rota do dia + lembretes (regra no backend; aqui só apresenta).
  const [dayRoute, setDayRoute] = useState<FieldDayRoute | null>(null);
  const [reminderConfigs, setReminderConfigs] = useState<FieldReminderConfig[]>([]);
  const [technicians, setTechnicians] = useState<FieldTechnician[]>([]);
  const [techniciansError, setTechniciansError] = useState<string | null>(null);
  const [reminderTechId, setReminderTechId] = useState<string>('');
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reminderLead, setReminderLead] = useState(60);
  const [reminderChatId, setReminderChatId] = useState('');
  const [photoKind, setPhotoKind] = useState<FieldPhotoKind>('BEFORE');
  const [photoCaption, setPhotoCaption] = useState('');
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null);
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [signatureUrl, setSignatureUrl] = useState<string | null>(null);
  const [hasDrawn, setHasDrawn] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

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
    // Spec 068: seletor de técnico vem do backend (ativos de campo do
    // tenant), nunca dos atendimentos da janela — sem atendimento na
    // semana o seletor ficava vazio nos layouts A e B.
    if (isManager) {
      const techs = await apiFetch<FieldTechnician[]>('/calendar/field/technicians');
      if (techs.ok) {
        setTechnicians(techs.data);
        setTechniciansError(null);
      } else {
        setTechniciansError(`Não foi possível carregar os técnicos: ${techs.error.message}`);
      }
    }
  }, [today, isManager]);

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

  // Miniaturas/assinatura via download autorizado (blob com login):
  // nenhuma URL pública nem caminho de storage chega à tela.
  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    const created: string[] = [];
    void (async () => {
      const urls: Record<string, string> = {};
      for (const photo of detail.photos) {
        const result = await apiDownloadBlob(photo.downloadPath);
        if (result.ok && !cancelled) {
          urls[photo.id] = URL.createObjectURL(result.data);
          created.push(urls[photo.id]);
        }
      }
      if (!cancelled) setPhotoUrls(urls);
      if (detail.execution?.hasSignature) {
        const result = await apiDownloadBlob(`/calendar/events/${detail.event.id}/field/signature`);
        if (result.ok && !cancelled) {
          const url = URL.createObjectURL(result.data);
          created.push(url);
          setSignatureUrl(url);
        }
      } else if (!cancelled) {
        setSignatureUrl(null);
      }
    })();
    return () => {
      cancelled = true;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
    // detail muda a cada recarga; fotos/assinatura acompanham o detalhe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.event.id, detail?.photos.length, detail?.execution?.hasSignature]);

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

  async function uploadPendingPhoto() {
    if (!detail || !pendingPhoto) return;
    const blocked = uploadBlockedReason(navigator.onLine);
    if (blocked) {
      setError(blocked);
      return;
    }
    const fingerprint = [
      pendingPhoto.name,
      pendingPhoto.size,
      pendingPhoto.lastModified,
      photoKind,
      photoCaption.trim(),
    ].join(':');
    const intent = uploadIntentKey(loadUploadIntents(), {
      eventId: detail.event.id,
      kind: 'photo',
      fingerprint,
    });
    saveUploadIntents(intent.intents);
    const form = new FormData();
    form.append('photo', pendingPhoto);
    form.append('kind', photoKind);
    if (photoCaption.trim()) form.append('caption', photoCaption.trim());
    form.append('takenAt', new Date(pendingPhoto.lastModified).toISOString());
    form.append('idempotencyKey', intent.key);
    setBusy(true);
    const result = await apiUploadForm(
      `/calendar/events/${detail.event.id}/field/photos/upload`,
      form,
    );
    setBusy(false);
    if (!result.ok) {
      // Arquivo continua selecionado para reenviar; nada foi dado como salvo.
      setError(
        result.error.status === 0
          ? (uploadBlockedReason(false) ?? result.error.message)
          : result.error.message,
      );
      return;
    }
    saveUploadIntents(
      completeUploadIntent(loadUploadIntents(), {
        eventId: detail.event.id,
        kind: 'photo',
        fingerprint,
      }),
    );
    setPendingPhoto(null);
    setPhotoCaption('');
    setError(null);
    setNotice(`Foto (${photoKindLabel(photoKind).toLowerCase()}) salva no atendimento.`);
    await loadDetail(detail.event.id);
  }

  function canvasPoint(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function startDrawing(event: React.PointerEvent<HTMLCanvasElement>) {
    event.preventDefault();
    canvasRef.current?.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    lastPointRef.current = canvasPoint(event);
  }

  function draw(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !lastPointRef.current) return;
    const point = canvasPoint(event);
    ctx.strokeStyle = '#1b1b1d';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    lastPointRef.current = point;
    setHasDrawn(true);
  }

  function clearSignature() {
    const canvas = canvasRef.current;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  }

  async function saveSignature() {
    if (!detail || !canvasRef.current) return;
    if (!signatureName.trim()) {
      setError('Informe o nome de quem assinou antes de salvar a assinatura.');
      return;
    }
    const blocked = uploadBlockedReason(navigator.onLine);
    if (blocked) {
      setError(blocked);
      return;
    }
    const blob = await new Promise<Blob | null>((resolve) =>
      canvasRef.current?.toBlob(resolve, 'image/png'),
    );
    if (!blob) {
      setError('Não foi possível gerar a imagem da assinatura; assine de novo.');
      return;
    }
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const fingerprint = `${signatureName.trim()}:${[...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')}`;
    const intent = uploadIntentKey(loadUploadIntents(), {
      eventId: detail.event.id,
      kind: 'signature',
      fingerprint,
    });
    saveUploadIntents(intent.intents);
    const form = new FormData();
    form.append('signature', blob, 'assinatura.png');
    form.append('signatureName', signatureName.trim());
    form.append('idempotencyKey', intent.key);
    setBusy(true);
    const result = await apiUploadForm(
      `/calendar/events/${detail.event.id}/field/signature/upload`,
      form,
    );
    setBusy(false);
    if (!result.ok) {
      // Desenho continua no canvas para reenviar.
      setError(
        result.error.status === 0
          ? (uploadBlockedReason(false) ?? result.error.message)
          : result.error.message,
      );
      return;
    }
    saveUploadIntents(
      completeUploadIntent(loadUploadIntents(), {
        eventId: detail.event.id,
        kind: 'signature',
        fingerprint,
      }),
    );
    clearSignature();
    setError(null);
    setNotice('Assinatura salva no atendimento.');
    await loadDetail(detail.event.id);
  }

  async function generateClientLink() {
    if (!detail) return;
    const result = await apiFetch<{
      token: string | null;
      expiresAt: string;
      idempotencyReplayed?: boolean;
    }>(`/calendar/events/${detail.event.id}/field/client-link`, {
      method: 'POST',
      body: {},
    });
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (!result.data.token) {
      // Retry da mesma tentativa: link já gerado segue válido, token cru
      // não volta. Novo clique gera link novo (e revoga o anterior).
      setNotice(
        'Esta tentativa já tinha gerado o link do cliente (ele continua válido). Se não copiou, gere novamente para criar um link novo.',
      );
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
      {techniciansError ? <p className="text-sm text-red-500">{techniciansError}</p> : null}
      <p className="text-sm opacity-80">
        Aviso pelo bot da Inova antes do atendimento. O técnico precisa ter conversado com o bot;
        informe o id numérico do chat dele.
      </p>
      <select
        value={reminderTechId}
        onChange={(event) => pickReminderTech(event.target.value)}
        className={technicianSelectClass}
        aria-label="Técnico do lembrete"
      >
        <option value="" className={technicianOptionClass}>
          Selecione o técnico…
        </option>
        {technicians.map((tech) => (
          <option key={tech.id} value={tech.id} className={technicianOptionClass}>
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
    ? canComplete(detail.checklist, {
        signatureName,
        hasSignature: detail.execution?.hasSignature,
        signatureWaivedReason: waivedReason,
      })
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
          <button type="button" className={ghostButton} onClick={() => void defineChecklist()}>
            Salvar checklist
          </button>
        </div>
      ) : null}

      {detail.photos.length > 0 ? (
        <div className="space-y-2">
          <h3 className="font-semibold">Fotos do atendimento</h3>
          <div className="grid grid-cols-3 gap-2">
            {detail.photos.map((photo) => (
              <figure key={photo.id} className="space-y-1">
                {photoUrls[photo.id] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={photoUrls[photo.id]}
                    alt={`Foto ${photoKindLabel(photo.kind).toLowerCase()} do atendimento`}
                    className="aspect-square w-full rounded-lg object-cover"
                  />
                ) : (
                  <div className="flex aspect-square w-full items-center justify-center rounded-lg bg-black/5 text-xs opacity-60">
                    carregando…
                  </div>
                )}
                <figcaption className="text-xs opacity-70">
                  {photoKindLabel(photo.kind)}
                  {photo.caption ? ` · ${photo.caption}` : ''}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      ) : null}

      {detail.execution?.hasSignature && signatureUrl ? (
        <div className="space-y-1">
          <h3 className="font-semibold">Assinatura do cliente</h3>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={signatureUrl}
            alt={`Assinatura de ${detail.execution.signatureName ?? 'cliente'}`}
            className="max-h-28 rounded-lg border border-line bg-white object-contain p-2"
          />
          <p className="text-xs opacity-70">{detail.execution.signatureName}</p>
        </div>
      ) : null}

      {canExecute && actions.length > 0 ? (
        <div className="space-y-3">
          <div className="space-y-2">
            <h3 className="font-semibold">Foto do atendimento</h3>
            <div className="flex gap-2" role="group" aria-label="Momento da foto">
              {(['BEFORE', 'DURING', 'AFTER'] as FieldPhotoKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setPhotoKind(kind)}
                  className={photoKind === kind ? 'btn-primary' : ghostButton}
                >
                  {photoKindLabel(kind)}
                </button>
              ))}
            </div>
            <label className="btn-primary flex min-h-12 cursor-pointer items-center justify-center">
              Tirar foto / escolher da galeria
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(event) => {
                  setPendingPhoto(event.target.files?.[0] ?? null);
                  setError(null);
                }}
              />
            </label>
            {pendingPhoto ? (
              <div className="space-y-2">
                <p className="text-sm opacity-80">
                  Selecionada: {pendingPhoto.name} ({photoKindLabel(photoKind).toLowerCase()})
                </p>
                <input
                  value={photoCaption}
                  onChange={(event) => setPhotoCaption(event.target.value)}
                  placeholder="Legenda (opcional)"
                  className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void uploadPendingPhoto()}
                  className="btn-primary min-h-12 w-full"
                >
                  Enviar foto
                </button>
              </div>
            ) : null}
          </div>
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
            <div className="space-y-2">
              <h3 className="font-semibold">Assinatura do cliente</h3>
              <input
                value={signatureName}
                onChange={(event) => setSignatureName(event.target.value)}
                placeholder="Nome de quem assinou (cliente)"
                className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
              />
              <canvas
                ref={canvasRef}
                width={600}
                height={220}
                aria-label="Área para o cliente assinar com o dedo"
                className="h-44 w-full touch-none rounded-lg border border-line bg-white"
                onPointerDown={startDrawing}
                onPointerMove={draw}
                onPointerUp={() => {
                  drawingRef.current = false;
                }}
                onPointerCancel={() => {
                  drawingRef.current = false;
                }}
              />
              <p className="text-xs opacity-70">
                {detail.execution?.hasSignature
                  ? 'Assinatura já salva. Assinar de novo substitui a anterior.'
                  : 'Peça para o cliente assinar com o dedo na área branca e toque em salvar.'}
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  disabled={busy || !hasDrawn}
                  onClick={() => void saveSignature()}
                  className="btn-primary min-h-12 flex-1"
                >
                  Salvar assinatura
                </button>
                <button
                  type="button"
                  disabled={busy || !hasDrawn}
                  onClick={clearSignature}
                  className={`${ghostButton} min-h-12`}
                >
                  Limpar
                </button>
              </div>
              <input
                value={waivedReason}
                onChange={(event) => setWaivedReason(event.target.value)}
                placeholder="Ou justificativa de ausência do cliente"
                className="w-full rounded-lg border border-line bg-transparent p-3 text-sm"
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
                className={action === 'NOT_DONE' ? ghostButton : 'btn-primary'}
              >
                {ACTION_LABEL[action] ?? action}
              </button>
            ))}
          </div>
          {actions.includes('COMPLETED') && !completeReady ? (
            <p className="text-sm opacity-80">
              Para concluir: checklist obrigatório completo e assinatura desenhada salva (com nome)
              ou justificativa.
            </p>
          ) : null}
        </div>
      ) : null}

      {isManager ? (
        <div className="space-y-2 border-t border-line pt-4">
          <h3 className="font-semibold">Link do cliente</h3>
          <div className="flex flex-wrap gap-3">
            <button type="button" className={ghostButton} onClick={() => void generateClientLink()}>
              Gerar link de acompanhamento
            </button>
            <button type="button" className={ghostButton} onClick={() => void revokeClientLink()}>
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
            className={layout === option ? 'btn-primary' : ghostButton}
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
