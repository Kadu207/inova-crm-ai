/**
 * Spec 038 — telas do app do técnico (híbrido A/B).
 * Só apresentação: toda regra, permissão e validação continua no backend
 * (rotas /calendar/field/*). Estes helpers decidem layout e o que mostrar;
 * o backend recusa qualquer ação fora da regra.
 */

export type FieldLayout = 'A' | 'B';

export type FieldAppointment = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  serviceType?: string | null;
  address?: string | null;
  notes?: string | null;
  travelMinutes?: number;
  assignedTo?: { id: string; name: string } | null;
  fieldExecution?: { id: string } | null;
};

export type FieldPhotoKind = 'BEFORE' | 'DURING' | 'AFTER';

export type FieldPhoto = {
  id: string;
  kind: string;
  caption?: string | null;
  createdAt: string;
  downloadPath: string;
};

export type FieldChecklistItem = {
  id: string;
  label: string;
  required: boolean;
  done: boolean;
};

export type OfflineTransition = {
  eventId: string;
  body: Record<string, unknown> & { to: string; idempotencyKey: string };
  queuedAt: string;
};

const STATUS_LABEL: Record<string, string> = {
  REQUESTED: 'Solicitado',
  CONFIRMED: 'Confirmado',
  EN_ROUTE: 'A caminho',
  IN_PROGRESS: 'Em atendimento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  NOT_DONE: 'Não realizado',
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

/**
 * Matriz de permissão do app do técnico — espelho de UX das @Roles e da
 * regra fina do backend (field-execution.controller/service). O backend
 * continua sendo a única fonte de regra; aqui só decide o que mostrar.
 * Acesso: ADMIN/MANAGER/SUPPORT (+ SUPER_ADMIN, que o guard já libera).
 * Gestão (checklist/link): ADMIN/MANAGER. Execução em campo: ADMIN/SUPPORT
 * — MANAGER acompanha, não executa (backend recusa com 403).
 */
export const FIELD_ACCESS_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SUPPORT'] as const;
export const FIELD_MANAGER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] as const;
export const FIELD_WRITER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'] as const;

export function canAccessFieldApp(role: string | null | undefined): boolean {
  return (FIELD_ACCESS_ROLES as readonly string[]).includes(role ?? '');
}

export function isFieldManager(role: string | null | undefined): boolean {
  return (FIELD_MANAGER_ROLES as readonly string[]).includes(role ?? '');
}

export function canExecuteField(role: string | null | undefined): boolean {
  return (FIELD_WRITER_ROLES as readonly string[]).includes(role ?? '');
}

/** Híbrido aprovado: A claro p/ técnico/cliente, B painel p/ gestor. */
export function defaultLayoutForRole(role: string | null | undefined): FieldLayout {
  return role === 'ADMIN' || role === 'MANAGER' || role === 'SUPER_ADMIN' ? 'B' : 'A';
}

/** Próximas transições que a tela oferece; o backend valida de verdade. */
export function nextActions(status: string): string[] {
  switch (status) {
    case 'CONFIRMED':
      return ['EN_ROUTE', 'NOT_DONE'];
    case 'EN_ROUTE':
      return ['IN_PROGRESS', 'NOT_DONE'];
    case 'IN_PROGRESS':
      return ['COMPLETED', 'NOT_DONE'];
    default:
      return [];
  }
}

const CLOSED = new Set(['COMPLETED', 'CANCELLED', 'NOT_DONE']);

/** Rota do dia: abertos primeiro, em ordem cronológica. */
export function routeOrder(list: FieldAppointment[]): FieldAppointment[] {
  return [...list].sort((a, b) => {
    const closedDelta = Number(CLOSED.has(a.status)) - Number(CLOSED.has(b.status));
    if (closedDelta !== 0) return closedDelta;
    return new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
  });
}

/**
 * Espelho de UX da regra do backend: concluir exige checklist obrigatório
 * completo e assinatura ou justificativa. O backend continua recusando.
 */
export type SignatureState = {
  signatureName?: string;
  /** Assinatura desenhada já salva no backend (hasSignature do detalhe). */
  hasSignature?: boolean;
  signatureWaivedReason?: string;
};

/**
 * Espelho de UX: assinatura pronta = nome + desenho salvo no backend,
 * ou justificativa de ausência. Nome sozinho não conclui (backend recusa).
 */
export function signatureReady(signature: SignatureState): boolean {
  if (signature.signatureWaivedReason?.trim()) return true;
  return Boolean(signature.signatureName?.trim() && signature.hasSignature);
}

export function canComplete(checklist: FieldChecklistItem[], signature: SignatureState): boolean {
  const checklistOk = checklist.every((item) => !item.required || item.done);
  return checklistOk && signatureReady(signature);
}

const PHOTO_KIND_LABEL: Record<string, string> = {
  BEFORE: 'Antes',
  DURING: 'Durante',
  AFTER: 'Depois',
};

export function photoKindLabel(kind: string): string {
  return PHOTO_KIND_LABEL[kind] ?? kind;
}

/**
 * Offline honesto: foto/assinatura (arquivo) não entram na fila local de
 * transições. Sem rede o envio é bloqueado com aviso e o desenho/arquivo
 * fica na tela para reenviar — nada é dado como salvo sem o backend.
 */
export function uploadBlockedReason(online: boolean): string | null {
  return online
    ? null
    : 'Sem conexão: foto e assinatura precisam de rede para salvar. ' +
        'O desenho/arquivo fica nesta tela; reenvie quando a conexão voltar.';
}

export function enqueueOffline(
  queue: OfflineTransition[],
  item: OfflineTransition,
): OfflineTransition[] {
  if (queue.some((entry) => entry.body.idempotencyKey === item.body.idempotencyKey)) {
    return queue;
  }
  return [...queue, item];
}

export function parseOfflineQueue(raw: string | null): OfflineTransition[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is OfflineTransition =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        typeof (entry as OfflineTransition).eventId === 'string' &&
        typeof (entry as OfflineTransition).body?.to === 'string' &&
        typeof (entry as OfflineTransition).body?.idempotencyKey === 'string',
    );
  } catch {
    return [];
  }
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
  });
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Spec 044 — rota do dia montada no backend; frontend só apresenta links. */
export type FieldRouteStop = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  address?: string | null;
  mapsUrl: string | null;
};

export type FieldDayRoute = {
  date: string;
  technicianId: string;
  stops: FieldRouteStop[];
  routeUrl: string | null;
};

/** Spec 068 — técnico selecionável no slatec (lista e regra vêm do backend). */
export type FieldTechnician = { id: string; name: string; role: string };

/** Spec 044 — config do lembrete Telegram (só gestor altera; backend valida). */
export type FieldReminderConfig = {
  id: string;
  userId: string;
  enabled: boolean;
  leadMinutes: number;
  telegramChatId?: string | null;
  user?: { id: string; name: string; role: string } | null;
};
