import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CalendarEventStatus,
  CalendarServiceType,
  LeadSource,
  Prisma,
  TaskPriority,
  TenantStatus,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../tenancy/tenant-context';
import {
  ConfirmBookingRequestDto,
  CreateCalendarEventDto,
  PublicBookingRequestDto,
  RejectBookingRequestDto,
  UpdateAvailabilityConfigDto,
  UpdateCalendarEventDto,
} from './dto/calendar.dto';
import {
  AVAILABILITY_CONFIG_KEY,
  AvailabilityConfig,
  resolveAvailabilityConfig,
  validateAvailabilityConfig,
} from './availability-config';
import { computePublicAvailability, PublicAvailability } from './public-availability';
import { BookingNotification, TelegramBookingNotifier } from './telegram-booking-notifier';
import { NotificationsService } from '../notifications/notifications.service';
import {
  assertCurrentActorRole,
  IdempotencyService,
  IdempotentResult,
  IDEMPOTENCY_TTL_PUBLIC_MS,
} from '../idempotency/idempotency.service';

/** Delegates usados pelos helpers, seja via PrismaService ou via tx. */
type CalendarDb = Pick<
  Prisma.TransactionClient,
  'user' | 'conversation' | 'lead' | 'task' | 'calendarEvent'
>;

type Provider = 'google' | 'outlook';

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
};

/** Statuses that occupy the technician's agenda (block other appointments). */
const OCCUPYING_STATUSES: CalendarEventStatus[] = [
  CalendarEventStatus.REQUESTED,
  CalendarEventStatus.CONFIRMED,
  CalendarEventStatus.EN_ROUTE,
  CalendarEventStatus.IN_PROGRESS,
];

/** Allowed status transitions for a technical-service appointment. */
const STATUS_TRANSITIONS: Record<CalendarEventStatus, CalendarEventStatus[]> = {
  REQUESTED: [CalendarEventStatus.CONFIRMED, CalendarEventStatus.CANCELLED],
  CONFIRMED: [
    CalendarEventStatus.EN_ROUTE,
    CalendarEventStatus.IN_PROGRESS,
    CalendarEventStatus.COMPLETED,
    CalendarEventStatus.CANCELLED,
  ],
  EN_ROUTE: [
    CalendarEventStatus.IN_PROGRESS,
    CalendarEventStatus.COMPLETED,
    CalendarEventStatus.CANCELLED,
  ],
  IN_PROGRESS: [
    CalendarEventStatus.COMPLETED,
    CalendarEventStatus.CANCELLED,
    CalendarEventStatus.NOT_DONE,
  ],
  COMPLETED: [],
  // Reopening a cancelled appointment goes back to requested/confirmed.
  CANCELLED: [CalendarEventStatus.REQUESTED, CalendarEventStatus.CONFIRMED],
  // Spec 038: não realizado em campo pode ser reagendado pelo gestor.
  NOT_DONE: [CalendarEventStatus.REQUESTED, CalendarEventStatus.CONFIRMED],
};

const STATUS_LABEL: Record<CalendarEventStatus, string> = {
  REQUESTED: 'Solicitado',
  CONFIRMED: 'Confirmado',
  EN_ROUTE: 'Em deslocamento',
  IN_PROGRESS: 'Em atendimento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  NOT_DONE: 'Não realizado',
};

const SERVICE_LABEL: Record<CalendarServiceType, string> = {
  INSTALLATION: 'Instalação',
  MAINTENANCE: 'Manutenção',
  TECHNICAL_VISIT: 'Visita técnica',
  QUOTE: 'Orçamento',
  FOLLOW_UP: 'Follow-up',
  BLOCK: 'Bloqueio',
  OTHER: 'Outro',
};

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  LOW: 'Baixa',
  MEDIUM: 'Média',
  HIGH: 'Alta',
  URGENT: 'Urgente',
};

/** Spec 050: janela máxima da agenda para papéis restritos (tela usa 7 dias). */
const RESTRICTED_AGENDA_WINDOW_MS = 31 * 24 * 60 * 60_000;

export interface ListCalendarEventsFilters {
  assignedToId?: string;
  status?: CalendarEventStatus;
}

@Injectable()
export class CalendarService {
  private readonly idempotency: IdempotencyService;
  private readonly notifications: NotificationsService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly telegramNotifier?: TelegramBookingNotifier,
    @Optional() idempotency?: IdempotencyService,
    @Optional() notifications?: NotificationsService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
    this.notifications = notifications ?? new NotificationsService(prisma);
  }

  private db(tx?: Prisma.TransactionClient): CalendarDb {
    return (tx ?? this.prisma) as unknown as CalendarDb;
  }

  /** Serializa uma seção crítica por tenant+chave dentro da transação. */
  private async advisoryLock(tx: Prisma.TransactionClient, scope: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
  }

  async list(
    tenantId: string,
    fromIso?: string,
    toIso?: string,
    filters: ListCalendarEventsFilters = {},
    actor?: { sub: string; role: UserRole },
  ) {
    const { from, to } = this.parsePeriod(fromIso, toIso, filters);
    // Spec 050: SUPPORT/VIEWER não varrem a agenda inteira (contornava o
    // bloqueio de exportação); janela máxima de 31 dias por consulta.
    if (
      (actor?.role === UserRole.SUPPORT || actor?.role === UserRole.VIEWER) &&
      to.getTime() - from.getTime() > RESTRICTED_AGENDA_WINDOW_MS
    ) {
      throw new BadRequestException('Período máximo de 31 dias para este papel na agenda');
    }
    // Spec 050: técnico só lista os próprios atendimentos, mesmo pedindo
    // outro responsável na query (mesmo padrão de tarefas/OS).
    const scopedFilters =
      actor?.role === UserRole.SUPPORT ? { ...filters, assignedToId: actor.sub } : filters;
    const rawEvents = await this.queryEvents(tenantId, from, to, scopedFilters);
    // Spec 050: VIEWER vê a grade, sem PII (endereço/notes/cliente) de
    // evento atribuído a outro; o próprio evento mantém o detalhe.
    const events =
      actor?.role === UserRole.VIEWER
        ? rawEvents.map((event) =>
            event.assignedToId === actor.sub
              ? event
              : {
                  ...event,
                  address: null,
                  notes: null,
                  lead: null,
                  conversation: null,
                },
          )
        : rawEvents;
    const tasks = await this.prisma.task.findMany({
      where: {
        tenantId,
        deletedAt: null,
        dueDate: { gte: from, lte: to },
        // Spec 048: na agenda, técnico só vê as próprias tarefas.
        ...(actor?.role === UserRole.SUPPORT
          ? { assignedToId: actor.sub }
          : filters.assignedToId
            ? { assignedToId: filters.assignedToId }
            : {}),
      },
      select: { id: true, title: true, dueDate: true, status: true },
    });
    const taskItems = tasks
      .filter((task) => task.dueDate)
      .map((task) => ({
        id: `task:${task.id}`,
        title: task.title,
        startsAt: task.dueDate,
        endsAt: task.dueDate,
        type: 'task',
        provider: 'crm',
        status: task.status,
        readOnly: true,
      }));
    return { from, to, events, tasks: taskItems };
  }

  /**
   * CSV export of appointments for the period/filters, tenant-scoped.
   * Semicolon-delimited with a UTF-8 BOM so Excel in pt-BR opens it
   * with accents and columns intact. Tasks are not appointments and
   * stay out of the export.
   */
  async exportCsv(
    tenantId: string,
    fromIso?: string,
    toIso?: string,
    filters: ListCalendarEventsFilters = {},
  ): Promise<string> {
    const { from, to } = this.parsePeriod(fromIso, toIso, filters);
    const events = await this.queryEvents(tenantId, from, to, filters);
    const header = [
      'Início',
      'Fim',
      'Título',
      'Cliente',
      'Técnico',
      'Status',
      'Tipo de serviço',
      'Prioridade',
      'Endereço',
      'Deslocamento (min)',
      'Observações',
    ];
    const rows = events.map((event) => {
      const contact = event.lead?.contact ?? event.conversation?.contact;
      const client = contact
        ? contact.phone
          ? `${contact.name} · ${contact.phone}`
          : contact.name
        : (event.lead?.title ?? '');
      return [
        formatDateTimePtBr(event.startsAt),
        formatDateTimePtBr(event.endsAt),
        event.title,
        client,
        event.assignedTo?.name ?? '',
        STATUS_LABEL[event.status] ?? event.status,
        event.serviceType ? (SERVICE_LABEL[event.serviceType] ?? event.serviceType) : '',
        PRIORITY_LABEL[event.priority] ?? event.priority,
        event.address ?? '',
        String(event.travelMinutes ?? 0),
        event.notes ?? '',
      ];
    });
    return (
      '\uFEFF' + [header, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n'
    );
  }

  private parsePeriod(
    fromIso: string | undefined,
    toIso: string | undefined,
    filters: ListCalendarEventsFilters,
  ) {
    const from = fromIso ? new Date(fromIso) : startOfWeek(new Date());
    const to = toIso ? new Date(toIso) : endOfWeek(from);
    if (filters.status && !Object.values(CalendarEventStatus).includes(filters.status)) {
      throw new BadRequestException(`Invalid status filter: ${filters.status}`);
    }
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
      throw new BadRequestException('Invalid period: "to" must be after "from"');
    }
    return { from, to };
  }

  private queryEvents(tenantId: string, from: Date, to: Date, filters: ListCalendarEventsFilters) {
    return this.prisma.calendarEvent.findMany({
      where: {
        tenantId,
        // Overlap with the window, so a long event that started before
        // the window still shows up.
        startsAt: { lt: to },
        endsAt: { gt: from },
        ...(filters.assignedToId ? { assignedToId: filters.assignedToId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      },
      include: {
        assignedTo: { select: { id: true, name: true } },
        lead: {
          select: {
            id: true,
            title: true,
            contact: { select: { id: true, name: true, phone: true } },
          },
        },
        conversation: {
          select: {
            id: true,
            contact: { select: { id: true, name: true, phone: true } },
          },
        },
      },
      orderBy: { startsAt: 'asc' },
    });
  }

  /**
   * Technicians selectable in the agenda UI (id/name/role only).
   * Spec 050: SUPPORT recebe só o próprio registro, não a lista do tenant.
   */
  async technicians(tenantId: string, actor?: { sub: string; role: UserRole }) {
    return this.prisma.user.findMany({
      where: {
        tenantId,
        ...(actor?.role === UserRole.SUPPORT ? { id: actor.sub } : {}),
      },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
  }

  /**
   * Public-availability config (phase 2), defaults when never saved.
   * Pass `tx` from PrismaService.withTenant in unauthenticated flows: the
   * tenant-scoped delegates require ALS tenant context, which public routes
   * never get (TenantGuard/TenantRlsInterceptor skip @Public handlers).
   */
  async getAvailabilityConfig(
    tenantId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<AvailabilityConfig> {
    const where = { tenantId_key: { tenantId, key: AVAILABILITY_CONFIG_KEY } };
    const row = tx
      ? await tx.tenantConfig.findUnique({ where })
      : await this.prisma.tenantConfig.findUnique({ where });
    return resolveAvailabilityConfig(row?.value);
  }

  async updateAvailabilityConfig(
    tenantId: string,
    dto: UpdateAvailabilityConfigDto,
  ): Promise<AvailabilityConfig> {
    const current = await this.getAvailabilityConfig(tenantId);
    const config = validateAvailabilityConfig({ ...current, ...dto });
    if (config.technicianIds.length > 0) {
      const found = await this.prisma.user.findMany({
        where: { tenantId, id: { in: config.technicianIds } },
        select: { id: true },
      });
      if (found.length !== config.technicianIds.length) {
        throw new BadRequestException('Técnico participante não encontrado neste tenant.');
      }
    }
    await this.prisma.tenantConfig.upsert({
      where: { tenantId_key: { tenantId, key: AVAILABILITY_CONFIG_KEY } },
      create: {
        tenantId,
        key: AVAILABILITY_CONFIG_KEY,
        value: config as never,
      },
      update: { value: config as never },
    });
    return config;
  }

  /**
   * Public free-slot grid (phase 2, PR 2). Unauthenticated, scoped to the
   * public tenant slug; returns only free start times — never event data.
   * Period is clamped to the configured horizon.
   */
  async publicAvailability(
    tenantSlug: string,
    fromIso?: string,
    toIso?: string,
  ): Promise<PublicAvailability> {
    const tenant = await this.prisma.tenant.findFirst({
      where: { OR: [{ slug: tenantSlug }, { id: tenantSlug }] },
      select: { id: true },
    });
    if (!tenant) throw new NotFoundException('Agenda não encontrada.');
    const from = fromIso ? new Date(fromIso) : undefined;
    const to = toIso ? new Date(toIso) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new BadRequestException('Período inválido.');
    }
    if (from && to && to <= from) throw new BadRequestException('Período inválido.');

    // Public route: no JWT, so TenantGuard/TenantRlsInterceptor never set
    // the ALS tenant and every tenant-scoped delegate would throw
    // "requires tenant context" (500 in production). Resolve the tenant by
    // slug above (Tenant is allowed without context), then read config,
    // technicians and events inside withTenant so RLS app.tenant_id is set
    // on the same connection — the documented pattern for public flows.
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const config = await this.getAvailabilityConfig(tenant.id, tx);
      // Fail-closed: capacity is exactly the configured participating
      // technicians. With none configured, no slot is offered; never fall
      // back to every tenant user (any role, active or not), otherwise
      // creating a non-technician user would silently inflate capacity.
      const technicianIds = config.technicianIds;
      const now = new Date();
      const horizonEnd = new Date(now.getTime() + (config.horizonDays + 1) * 24 * 60 * 60_000);
      const events = await tx.calendarEvent.findMany({
        where: {
          tenantId: tenant.id,
          status: { in: OCCUPYING_STATUSES },
          startsAt: { lt: horizonEnd },
          endsAt: { gt: now },
          // A request whose retention already lapsed no longer holds the
          // slot, even before the expiration cron formalizes it.
          OR: [
            { status: { not: CalendarEventStatus.REQUESTED } },
            { retentionExpiresAt: null },
            { retentionExpiresAt: { gt: now } },
          ],
        },
        // Only what occupation math needs; title/client/address never loaded.
        select: {
          startsAt: true,
          endsAt: true,
          travelMinutes: true,
          assignedToId: true,
          provider: true,
          serviceType: true,
        },
      });
      return computePublicAvailability(config, technicianIds, events, now, {
        from,
        to,
      });
    });
  }

  /**
   * Public booking request (phase 2, PR 3). Unauthenticated: resolves the
   * tenant by slug, then does EVERYTHING inside withTenant (RLS), like
   * publicAvailability — tenant-scoped delegates would throw without ALS
   * context on @Public routes (production 500 regression, PR #14).
   *
   * The chosen slot is revalidated against the same public grid at
   * creation time; if it filled up meanwhile, nothing is created and the
   * client is asked to pick another time. Creates/reuses the contact by
   * WhatsApp, a lead (source WEB) and an event REQUESTED (CONFIRMED when
   * the config bookingMode is DIRECT) holding the slot for the configured
   * retention. A pending request from the same WhatsApp is reused/updated
   * instead of stacking a second one. Response carries no internal ids
   * and no other client's data.
   */
  async publicBookingRequest(
    tenantSlug: string,
    dto: PublicBookingRequestDto,
    now: Date = new Date(),
    idempotencyKey?: string,
  ) {
    return (await this.publicBookingRequestIdempotent(tenantSlug, dto, now, idempotencyKey)).result;
  }

  /**
   * Booking público (spec 061 fatia 1, classe C pública): escopo
   * tenant resolvido no servidor + superfície + chave, TTL 48h, replay
   * genérico sem PII. Sem chave, locks advisory por WhatsApp+slot
   * serializam a dedup/capacidade — concorrente não duplica
   * contato+lead+evento+Telegram.
   */
  async publicBookingRequestIdempotent(
    tenantSlug: string,
    dto: PublicBookingRequestDto,
    now: Date = new Date(),
    idempotencyKey?: string,
  ): Promise<
    IdempotentResult<{
      status: CalendarEventStatus;
      startsAt: string;
      endsAt: string;
      bookingMode: string;
      retentionExpiresAt: string | null;
      deduplicated: boolean;
      message: string;
    }>
  > {
    // Honeypot anti-spam: real visitors never fill the hidden field.
    if (dto.website?.trim()) throw new BadRequestException('Solicitação inválida.');
    // Privacy consent is mandatory and recorded on the lead (phase 2, PR 5).
    if (dto.privacyAccepted !== true) {
      throw new BadRequestException(
        'Para solicitar, confirme que leu como usamos seus dados (Política de Privacidade).',
      );
    }
    const privacy = {
      accepted: true,
      // Server clock is authoritative; the client timestamp is kept as sent.
      acceptedAt: now.toISOString(),
      clientAcceptedAt: dto.privacyAcceptedAt ?? null,
      policyVersion: dto.privacyPolicyVersion?.trim() || '2026-12-20',
    };

    const name = dto.name?.trim();
    if (!name || name.length < 2) throw new BadRequestException('Informe seu nome.');
    const whatsapp = normalizeWhatsapp(dto.whatsapp);
    const city = dto.city?.trim();
    const state = dto.state?.trim().toUpperCase();
    if (!city) throw new BadRequestException('Informe a cidade do atendimento.');
    if (!state || !BRAZILIAN_UFS.includes(state)) {
      throw new BadRequestException('Informe a UF do atendimento (ex.: MG).');
    }
    const serviceType = dto.serviceType ?? CalendarServiceType.OTHER;
    if (serviceType === CalendarServiceType.BLOCK) {
      throw new BadRequestException('Tipo de serviço inválido.');
    }
    const description = dto.description?.trim() || undefined;
    const startsAt = new Date(dto.startsAt);
    if (Number.isNaN(startsAt.getTime())) {
      throw new BadRequestException('Horário inválido.');
    }

    const tenant = await this.prisma.tenant.findFirst({
      where: { OR: [{ slug: tenantSlug }, { id: tenantSlug }] },
      select: { id: true },
    });
    if (!tenant) throw new NotFoundException('Agenda não encontrada.');

    // Set only when a NEW request is created (never on deduplication);
    // notified after the transaction commits, failure-isolated.
    let notification: (BookingNotification & { eventId: string }) | null = null;
    const outcome = await this.idempotency.execute({
      tenantId: tenant.id,
      actorType: 'public',
      actorId: 'public-booking',
      operationId: 'calendar.public-booking.create',
      key: idempotencyKey,
      fingerprintPayload: { tenantId: tenant.id, dto },
      ttlMs: IDEMPOTENCY_TTL_PUBLIC_MS,
      execute: async (tx) => {
        await this.advisoryLock(tx, `${tenant.id}:booking-whatsapp:${whatsapp}`);
        await this.advisoryLock(tx, `${tenant.id}:booking-slot:${startsAt.toISOString()}`);
        const config = await this.getAvailabilityConfig(tenant.id, tx);
        const endsAt = new Date(startsAt.getTime() + config.durationMinutes * 60_000);

        // Deduplication first: same WhatsApp with a pending request (or the
        // exact same slot already held) reuses it instead of creating
        // another lead/event on top — same spirit as the widget lead fix.
        const contact = await tx.contact.findFirst({
          where: {
            tenantId: tenant.id,
            deletedAt: null,
            OR: [{ whatsappExternalId: whatsapp }, { phone: whatsapp }],
          },
          select: { id: true, name: true },
        });
        if (contact) {
          const pending = await tx.calendarEvent.findFirst({
            where: {
              tenantId: tenant.id,
              provider: 'crm',
              lead: { contactId: contact.id },
              OR: [
                {
                  status: CalendarEventStatus.REQUESTED,
                  startsAt: { gt: now },
                },
                { status: { in: OCCUPYING_STATUSES }, startsAt },
              ],
            },
            orderBy: { startsAt: 'asc' },
            select: {
              id: true,
              leadId: true,
              status: true,
              startsAt: true,
              endsAt: true,
              notes: true,
              retentionExpiresAt: true,
            },
          });
          if (
            pending &&
            pending.status === CalendarEventStatus.REQUESTED &&
            pending.retentionExpiresAt &&
            pending.retentionExpiresAt <= now
          ) {
            // Retention lapsed: free the old request (lead preserved) and
            // fall through to create a fresh one for the chosen slot.
            await tx.calendarEvent.update({
              where: { id: pending.id },
              data: {
                status: CalendarEventStatus.CANCELLED,
                cancelledAt: now,
                retentionExpiresAt: null,
                notes: appendNote(pending.notes, expiredNote(now)),
              },
            });
            if (pending.leadId) {
              const lead = await tx.lead.findFirst({
                where: { id: pending.leadId, tenantId: tenant.id },
                select: { notes: true, customFields: true },
              });
              if (lead) {
                await tx.lead.update({
                  where: { id: pending.leadId },
                  data: {
                    notes: appendNote(lead.notes, expiredNote(now)),
                    customFields: bookingCustomFields(lead.customFields, 'expired') as never,
                  },
                });
              }
            }
          } else if (pending) {
            if (pending.leadId) {
              const existingLead = await tx.lead.findFirst({
                where: { id: pending.leadId, tenantId: tenant.id },
                select: { customFields: true },
              });
              await tx.lead.update({
                where: { id: pending.leadId },
                data: {
                  notes: publicRequestNotes({
                    name,
                    whatsapp,
                    city,
                    state,
                    serviceType,
                    description,
                    startsAt: pending.startsAt,
                    privacy,
                  }),
                  customFields: {
                    ...(existingLead?.customFields as Record<string, unknown> | null),
                    privacy,
                  } as never,
                },
              });
            }
            const deduped = {
              status: pending.status,
              startsAt: pending.startsAt.toISOString(),
              endsAt: pending.endsAt.toISOString(),
              bookingMode: config.bookingMode,
              retentionExpiresAt:
                pending.retentionExpiresAt?.toISOString() ?? retentionFromNotes(pending.notes),
              deduplicated: true,
              message:
                'Já existe uma solicitação pendente para este WhatsApp. Confirmamos pelo WhatsApp informado.',
            };
            return {
              result: deduped,
              status: 201,
              resourceType: 'calendar-event',
              resourceId: pending.id,
              snapshot: { ...deduped },
            };
          }
        }

        // Revalidate the slot against the live public grid (window,
        // min notice, horizon, occupation with travel buffer).
        // Same fail-closed rule as publicAvailability: only configured
        // participating technicians count as capacity.
        const technicianIds = config.technicianIds;
        const events = await tx.calendarEvent.findMany({
          where: {
            tenantId: tenant.id,
            status: { in: OCCUPYING_STATUSES },
            startsAt: { lt: new Date(endsAt.getTime() + 24 * 60 * 60_000) },
            endsAt: { gt: new Date(startsAt.getTime() - 24 * 60 * 60_000) },
            OR: [
              { status: { not: CalendarEventStatus.REQUESTED } },
              { retentionExpiresAt: null },
              { retentionExpiresAt: { gt: now } },
            ],
          },
          select: {
            startsAt: true,
            endsAt: true,
            travelMinutes: true,
            assignedToId: true,
            provider: true,
            serviceType: true,
          },
        });
        const grid = computePublicAvailability(config, technicianIds, events, now);
        const slotIso = startsAt.toISOString();
        if (!grid.days.some((day) => day.slots.includes(slotIso))) {
          throw new ConflictException(
            'Este horário não está mais disponível. Escolha outro horário.',
          );
        }

        const direct = config.bookingMode === 'DIRECT';
        const status = direct ? CalendarEventStatus.CONFIRMED : CalendarEventStatus.REQUESTED;
        // Retention holds the slot until Carlos confirms; never past the
        // appointment itself. The expiration cron (PR 4) frees it after.
        const retentionExpiresAt = direct
          ? null
          : new Date(
              Math.min(now.getTime() + config.retentionHours * 60 * 60_000, startsAt.getTime()),
            );

        const savedContact =
          contact ??
          (await tx.contact.create({
            data: {
              tenantId: tenant.id,
              name,
              phone: whatsapp,
              whatsappExternalId: whatsapp,
            },
            select: { id: true, name: true },
          }));
        const notes = publicRequestNotes({
          name,
          whatsapp,
          city,
          state,
          serviceType,
          description,
          startsAt,
          retentionExpiresAt,
          privacy,
        });
        const lead = await tx.lead.create({
          data: {
            tenantId: tenant.id,
            contactId: savedContact.id,
            title: `Solicitação de atendimento — ${name}`,
            source: LeadSource.WEB,
            notes,
            customFields: {
              origin: 'public-booking',
              whatsapp,
              city,
              state,
              serviceType,
              description: description ?? null,
              requestedStartsAt: slotIso,
              retentionExpiresAt: retentionExpiresAt?.toISOString() ?? null,
              privacy,
            } as never,
          },
          select: { id: true },
        });
        const event = await tx.calendarEvent.create({
          data: {
            tenantId: tenant.id,
            title: `Atendimento solicitado — ${name}`,
            startsAt,
            endsAt,
            type: 'meeting',
            status,
            serviceType,
            travelMinutes: config.travelMinutes,
            address: dto.address?.trim() || undefined,
            notes,
            leadId: lead.id,
            retentionExpiresAt,
            provider: 'crm',
          },
          select: { id: true, status: true, startsAt: true, endsAt: true },
        });

        notification = {
          eventId: event.id,
          name,
          whatsapp,
          city,
          state,
          serviceLabel: SERVICE_LABEL[serviceType],
          startsAt,
          direct,
        };
        const created = {
          status: event.status,
          startsAt: event.startsAt.toISOString(),
          endsAt: event.endsAt.toISOString(),
          bookingMode: config.bookingMode,
          retentionExpiresAt: retentionExpiresAt?.toISOString() ?? null,
          deduplicated: false,
          message: direct
            ? 'Horário reservado. Confirmamos os detalhes pelo WhatsApp informado.'
            : 'Solicitação recebida. Confirmamos pelo WhatsApp informado.',
        };
        return {
          result: created,
          status: 201,
          resourceType: 'calendar-event',
          resourceId: event.id,
          snapshot: { ...created },
        };
      },
      replay: async (tx, record) => {
        const snapshot = record.response_snapshot as {
          status: CalendarEventStatus;
          startsAt: string;
          endsAt: string;
          bookingMode: string;
          retentionExpiresAt: string | null;
          message: string;
        } | null;
        if (snapshot) return { ...snapshot, deduplicated: true };
        const event = record.resource_id
          ? await tx.calendarEvent.findFirst({
              where: { id: record.resource_id, tenantId: tenant.id },
              select: {
                status: true,
                startsAt: true,
                endsAt: true,
                retentionExpiresAt: true,
              },
            })
          : null;
        if (!event) throw new GoneException('Solicitação não existe mais');
        return {
          status: event.status,
          startsAt: event.startsAt.toISOString(),
          endsAt: event.endsAt.toISOString(),
          bookingMode: 'REQUEST',
          retentionExpiresAt: event.retentionExpiresAt?.toISOString() ?? null,
          deduplicated: true,
          message: 'Solicitação já registrada. Confirmamos pelo WhatsApp informado.',
        };
      },
    });
    // Assigned inside the transaction closure above; TS cannot see it.
    const pendingNotification = notification as (BookingNotification & { eventId: string }) | null;
    if (!outcome.replayed && pendingNotification && this.telegramNotifier) {
      // Spec 061 fatia 2b: envio pelo ledger (dedup por evento da agenda).
      // Best-effort: the booking already committed; a Telegram failure
      // must never fail the request. unknown não reenvia; failed entra
      // no sweep de retry.
      try {
        const notifier = this.telegramNotifier;
        await this.notifications.deliverOnce({
          tenantId: tenant.id,
          kind: 'booking-request',
          dedupKey: `booking:${pendingNotification.eventId}`,
          text: notifier.buildText(pendingNotification),
          send: () => notifier.sendOutcome(notifier.buildText(pendingNotification)),
        });
      } catch {
        // Ledger/notifier já logam; nunca derruba o agendamento commitado.
      }
    }
    return outcome;
  }

  /**
   * Confirm a pending public request (phase 2, PR 4): Carlos chooses the
   * technician and may adjust the travel buffer. Conflict rules are the
   * same as any appointment; retention is cleared and the lead is marked
   * confirmed (never deleted).
   */
  async confirmBookingRequest(
    tenantId: string,
    id: string,
    dto: ConfirmBookingRequestDto,
    actorUserId?: string,
    now: Date = new Date(),
    idempotencyKey?: string,
  ) {
    return (
      await this.confirmBookingRequestIdempotent(
        tenantId,
        id,
        dto,
        actorUserId,
        now,
        idempotencyKey,
      )
    ).result;
  }

  /**
   * Confirmar solicitação (spec 061 fatia 1, classe B): lock da linha +
   * update condicional em REQUESTED + lead na mesma transação. Retry com
   * a mesma chave replaya; sem chave, segunda chamada barra no estado.
   */
  async confirmBookingRequestIdempotent(
    tenantId: string,
    id: string,
    dto: ConfirmBookingRequestDto,
    actorUserId?: string,
    now: Date = new Date(),
    idempotencyKey?: string,
  ) {
    // Retenção vencida expira fora da transação idempotente (o efeito de
    // liberar o horário precisa commitar mesmo com o erro 409).
    const pre = await runWithTenant(tenantId, async () =>
      this.prisma.calendarEvent.findFirst({ where: { id, tenantId } }),
    );
    if (
      pre &&
      pre.status === CalendarEventStatus.REQUESTED &&
      pre.retentionExpiresAt &&
      pre.retentionExpiresAt <= now
    ) {
      await runWithTenant(tenantId, async () => this.expireBookingRequest(tenantId, pre, now));
      throw new ConflictException(
        'A retenção desta solicitação expirou e o horário foi liberado. ' +
          'O lead foi preservado; combine um novo horário com o cliente.',
      );
    }
    return this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: actorUserId,
      operationId: 'calendar.booking.confirm',
      key: idempotencyKey,
      fingerprintPayload: { eventId: id, dto },
      execute: async (tx) => {
        const existing = await this.lockEvent(tx, tenantId, id);
        if (existing.status !== CalendarEventStatus.REQUESTED) {
          throw new BadRequestException('Só uma solicitação pendente pode ser confirmada.');
        }
        if (existing.retentionExpiresAt && existing.retentionExpiresAt <= now) {
          throw new ConflictException(
            'A retenção desta solicitação expirou e o horário foi liberado. ' +
              'O lead foi preservado; combine um novo horário com o cliente.',
          );
        }
        await this.assertReferencesBelongToTenant(tenantId, { assignedToId: dto.assignedToId }, tx);
        const travelMinutes = dto.travelMinutes ?? existing.travelMinutes;
        await this.advisoryLock(tx, `${tenantId}:calendar-tech:${dto.assignedToId}`);
        await this.assertNoConflict(
          tenantId,
          {
            assignedToId: dto.assignedToId,
            startsAt: existing.startsAt,
            endsAt: existing.endsAt,
            travelMinutes,
            excludeEventId: id,
          },
          tx,
        );
        const actorId = await this.resolveActorId(tenantId, actorUserId, tx);
        const updated = await tx.calendarEvent.updateMany({
          where: { id, tenantId, status: CalendarEventStatus.REQUESTED },
          data: {
            status: CalendarEventStatus.CONFIRMED,
            assignedToId: dto.assignedToId,
            travelMinutes,
            retentionExpiresAt: null,
            cancelledAt: null,
            notes: appendNote(existing.notes, `Solicitação confirmada em ${now.toISOString()}.`),
            updatedById: actorId,
          },
        });
        if (updated.count === 0) {
          throw new BadRequestException('Só uma solicitação pendente pode ser confirmada.');
        }
        await this.markLeadBooking(tenantId, existing.leadId, 'confirmed', now, undefined, tx);
        const event = await tx.calendarEvent.findFirst({
          where: { id, tenantId },
        });
        if (!event) throw new NotFoundException(`Event ${id} not found`);
        return {
          result: event,
          status: 201,
          resourceType: 'calendar-event',
          resourceId: id,
        };
      },
      authorizeReplay: async (tx) => {
        if (actorUserId) {
          await assertCurrentActorRole(tx, tenantId, actorUserId, [
            UserRole.ADMIN,
            UserRole.MANAGER,
            UserRole.SALES,
          ]);
        }
      },
      replay: async (tx) => this.replayEvent(tx, tenantId, id),
    });
  }

  async rejectBookingRequest(
    tenantId: string,
    id: string,
    dto: RejectBookingRequestDto,
    actorUserId?: string,
    now: Date = new Date(),
    idempotencyKey?: string,
  ) {
    return (
      await this.rejectBookingRequestIdempotent(tenantId, id, dto, actorUserId, now, idempotencyKey)
    ).result;
  }

  /** Recusar solicitação (classe B): idem confirmar, liberando o horário. */
  async rejectBookingRequestIdempotent(
    tenantId: string,
    id: string,
    dto: RejectBookingRequestDto,
    actorUserId?: string,
    now: Date = new Date(),
    idempotencyKey?: string,
  ) {
    return this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: actorUserId,
      operationId: 'calendar.booking.reject',
      key: idempotencyKey,
      fingerprintPayload: { eventId: id, dto },
      execute: async (tx) => {
        const existing = await this.lockEvent(tx, tenantId, id);
        if (existing.status !== CalendarEventStatus.REQUESTED) {
          throw new BadRequestException('Só uma solicitação pendente pode ser recusada.');
        }
        const actorId = await this.resolveActorId(tenantId, actorUserId, tx);
        const reason = dto.reason?.trim();
        const updated = await tx.calendarEvent.updateMany({
          where: { id, tenantId, status: CalendarEventStatus.REQUESTED },
          data: {
            status: CalendarEventStatus.CANCELLED,
            cancelledAt: now,
            retentionExpiresAt: null,
            notes: appendNote(
              existing.notes,
              `Solicitação recusada em ${now.toISOString()}.${reason ? ` Motivo: ${reason}` : ''}`,
            ),
            updatedById: actorId,
          },
        });
        if (updated.count === 0) {
          throw new BadRequestException('Só uma solicitação pendente pode ser recusada.');
        }
        await this.markLeadBooking(tenantId, existing.leadId, 'rejected', now, reason, tx);
        const event = await tx.calendarEvent.findFirst({
          where: { id, tenantId },
        });
        if (!event) throw new NotFoundException(`Event ${id} not found`);
        return {
          result: event,
          status: 201,
          resourceType: 'calendar-event',
          resourceId: id,
        };
      },
      authorizeReplay: async (tx) => {
        if (actorUserId) {
          await assertCurrentActorRole(tx, tenantId, actorUserId, [
            UserRole.ADMIN,
            UserRole.MANAGER,
            UserRole.SALES,
          ]);
        }
      },
      replay: async (tx) => this.replayEvent(tx, tenantId, id),
    });
  }

  private async lockEvent(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM calendar_events WHERE id = ${id} AND tenant_id = ${tenantId} FOR UPDATE
    `;
    if (locked.length === 0) throw new NotFoundException(`Event ${id} not found`);
    const event = await tx.calendarEvent.findFirst({ where: { id, tenantId } });
    if (!event) throw new NotFoundException(`Event ${id} not found`);
    return event;
  }

  private async replayEvent(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const event = await tx.calendarEvent.findFirst({ where: { id, tenantId } });
    if (!event) throw new GoneException('Evento não existe mais');
    return event;
  }

  /**
   * Platform job (phase 2, PR 4): expire pending public requests whose
   * retention lapsed, freeing the slot and preserving the lead. Runs per
   * tenant inside runWithTenant so RLS context is set, like checkSlaAll.
   */
  async expireStaleBookingRequests(
    now: Date = new Date(),
  ): Promise<{ tenants: number; expired: number }> {
    const tenants = await this.prisma.tenant.findMany({
      where: { status: { in: [TenantStatus.ACTIVE, TenantStatus.TRIAL] } },
      select: { id: true },
    });
    let expired = 0;
    for (const tenant of tenants) {
      expired += await runWithTenant(tenant.id, async () => {
        const stale = await this.prisma.calendarEvent.findMany({
          where: {
            tenantId: tenant.id,
            provider: 'crm',
            status: CalendarEventStatus.REQUESTED,
            retentionExpiresAt: { lte: now },
          },
        });
        for (const event of stale) {
          await this.expireBookingRequest(tenant.id, event, now);
        }
        return stale.length;
      });
    }
    return { tenants: tenants.length, expired };
  }

  private async expireBookingRequest(
    tenantId: string,
    event: { id: string; leadId: string | null; notes: string | null },
    now: Date,
  ) {
    await this.prisma.calendarEvent.update({
      where: { id: event.id },
      data: {
        status: CalendarEventStatus.CANCELLED,
        cancelledAt: now,
        retentionExpiresAt: null,
        notes: appendNote(event.notes, expiredNote(now)),
      },
    });
    await this.markLeadBooking(tenantId, event.leadId, 'expired', now);
  }

  /** Stamp the outcome on the lead; the lead itself is always preserved. */
  private async markLeadBooking(
    tenantId: string,
    leadId: string | null,
    outcome: 'confirmed' | 'rejected' | 'expired',
    now: Date,
    reason?: string,
    tx?: Prisma.TransactionClient,
  ) {
    if (!leadId) return;
    const db = this.db(tx);
    const lead = await db.lead.findFirst({
      where: { id: leadId, tenantId },
      select: { notes: true, customFields: true },
    });
    if (!lead) return;
    const line =
      outcome === 'confirmed'
        ? `Solicitação confirmada em ${now.toISOString()}.`
        : outcome === 'rejected'
          ? `Solicitação recusada em ${now.toISOString()}.${reason ? ` Motivo: ${reason}` : ''}`
          : expiredNote(now);
    await db.lead.update({
      where: { id: leadId },
      data: {
        notes: appendNote(lead.notes, line),
        customFields: bookingCustomFields(lead.customFields, outcome) as never,
      },
    });
  }

  async create(
    tenantId: string,
    dto: CreateCalendarEventDto,
    actorUserId?: string,
    idempotencyKey?: string,
  ) {
    return (await this.createIdempotent(tenantId, dto, actorUserId, idempotencyKey)).result;
  }

  /**
   * Criar evento (spec 061 fatia 1, classe C): chave por tentativa e
   * lock advisory por técnico — check de conflito e insert na mesma
   * transação serializada, sem corrida de duplo agendamento.
   */
  async createIdempotent(
    tenantId: string,
    dto: CreateCalendarEventDto,
    actorUserId?: string,
    idempotencyKey?: string,
  ) {
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    this.assertValidRange(startsAt, endsAt);
    return this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: actorUserId,
      operationId: 'calendar.event.create',
      key: idempotencyKey,
      fingerprintPayload: { dto },
      execute: async (tx) => {
        await this.assertReferencesBelongToTenant(tenantId, dto, tx);
        const status = dto.status ?? CalendarEventStatus.CONFIRMED;
        const travelMinutes = dto.travelMinutes ?? 0;
        if (dto.assignedToId && OCCUPYING_STATUSES.includes(status)) {
          await this.advisoryLock(tx, `${tenantId}:calendar-tech:${dto.assignedToId}`);
          await this.assertNoConflict(
            tenantId,
            { assignedToId: dto.assignedToId, startsAt, endsAt, travelMinutes },
            tx,
          );
        }
        const actorId = await this.resolveActorId(tenantId, actorUserId, tx);
        const event = await tx.calendarEvent.create({
          data: {
            tenantId,
            title: dto.title.trim(),
            startsAt,
            endsAt,
            allDay: dto.allDay ?? false,
            type: dto.type ?? 'meeting',
            status,
            serviceType: dto.serviceType,
            priority: dto.priority,
            address: dto.address?.trim() || undefined,
            travelMinutes,
            notes: dto.notes,
            assignedToId: dto.assignedToId,
            conversationId: dto.conversationId,
            leadId: dto.leadId,
            taskId: dto.taskId,
            provider: 'crm',
            createdById: actorId,
            updatedById: actorId,
            cancelledAt: status === CalendarEventStatus.CANCELLED ? new Date() : undefined,
          },
        });
        return {
          result: event,
          status: 201,
          resourceType: 'calendar-event',
          resourceId: event.id,
        };
      },
      authorizeReplay: async (tx) => {
        if (actorUserId) {
          await assertCurrentActorRole(tx, tenantId, actorUserId, [
            UserRole.ADMIN,
            UserRole.MANAGER,
            UserRole.SALES,
          ]);
        }
      },
      replay: async (tx, record) => {
        if (!record.resource_id) throw new GoneException('Evento não existe mais');
        return this.replayEvent(tx, tenantId, record.resource_id);
      },
    });
  }

  async update(tenantId: string, id: string, dto: UpdateCalendarEventDto, actorUserId?: string) {
    const existing = await this.prisma.calendarEvent.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException(`Event ${id} not found`);

    const startsAt = dto.startsAt ? new Date(dto.startsAt) : existing.startsAt;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : existing.endsAt;
    this.assertValidRange(startsAt, endsAt);
    await this.assertReferencesBelongToTenant(tenantId, dto);

    const status = dto.status ?? existing.status;
    if (dto.status && dto.status !== existing.status) {
      const allowed = STATUS_TRANSITIONS[existing.status as CalendarEventStatus] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException(
          `Invalid status transition: ${existing.status} -> ${dto.status}`,
        );
      }
    }
    const assignedToId = dto.assignedToId === undefined ? existing.assignedToId : dto.assignedToId;
    const travelMinutes = dto.travelMinutes ?? existing.travelMinutes;
    if (assignedToId && OCCUPYING_STATUSES.includes(status)) {
      await this.assertNoConflict(tenantId, {
        assignedToId,
        startsAt,
        endsAt,
        travelMinutes,
        excludeEventId: id,
      });
    }
    const actorId = await this.resolveActorId(tenantId, actorUserId);
    return this.prisma.calendarEvent.update({
      where: { id },
      data: {
        title: dto.title?.trim(),
        startsAt: dto.startsAt ? startsAt : undefined,
        endsAt: dto.endsAt ? endsAt : undefined,
        allDay: dto.allDay,
        type: dto.type,
        status: dto.status,
        serviceType: dto.serviceType,
        priority: dto.priority,
        address: dto.address === undefined ? undefined : dto.address?.trim() || null,
        travelMinutes: dto.travelMinutes,
        notes: dto.notes,
        assignedToId: dto.assignedToId,
        conversationId: dto.conversationId,
        leadId: dto.leadId,
        taskId: dto.taskId,
        cancelledAt:
          status === CalendarEventStatus.CANCELLED
            ? (existing.cancelledAt ?? new Date())
            : status !== existing.status
              ? null
              : undefined,
        updatedById: actorId,
      },
    });
  }

  /**
   * Cancelling preserves history: the event stays with status CANCELLED
   * and cancelledAt set, instead of a hard delete. Idempotent.
   */
  async remove(tenantId: string, id: string, actorUserId?: string) {
    const existing = await this.prisma.calendarEvent.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException(`Event ${id} not found`);
    if (existing.status === CalendarEventStatus.CANCELLED) return existing;
    if (existing.status === CalendarEventStatus.COMPLETED) {
      throw new BadRequestException('A completed appointment cannot be cancelled');
    }
    const actorId = await this.resolveActorId(tenantId, actorUserId);
    return this.prisma.calendarEvent.update({
      where: { id },
      data: {
        status: CalendarEventStatus.CANCELLED,
        cancelledAt: new Date(),
        updatedById: actorId,
      },
    });
  }

  private assertValidRange(startsAt: Date, endsAt: Date) {
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      throw new BadRequestException('startsAt and endsAt must be valid dates');
    }
    if (endsAt <= startsAt) {
      throw new BadRequestException('endsAt must be after startsAt');
    }
  }

  /** Every referenced record must exist and belong to the same tenant. */
  private async assertReferencesBelongToTenant(
    tenantId: string,
    refs: {
      assignedToId?: string | null;
      conversationId?: string | null;
      leadId?: string | null;
      taskId?: string | null;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const db = this.db(tx);
    if (refs.assignedToId) {
      const user = await db.user.findFirst({
        where: { id: refs.assignedToId, tenantId },
        select: { id: true },
      });
      if (!user) throw new BadRequestException('assignedToId does not belong to this tenant');
    }
    if (refs.conversationId) {
      const conversation = await db.conversation.findFirst({
        where: { id: refs.conversationId, tenantId },
        select: { id: true },
      });
      if (!conversation) {
        throw new BadRequestException('conversationId does not belong to this tenant');
      }
    }
    if (refs.leadId) {
      const lead = await db.lead.findFirst({
        where: { id: refs.leadId, tenantId, deletedAt: null },
        select: { id: true },
      });
      if (!lead) throw new BadRequestException('leadId does not belong to this tenant');
    }
    if (refs.taskId) {
      const task = await db.task.findFirst({
        where: { id: refs.taskId, tenantId, deletedAt: null },
        select: { id: true },
      });
      if (!task) throw new BadRequestException('taskId does not belong to this tenant');
    }
  }

  /**
   * A technician cannot have two occupying appointments whose occupied
   * windows overlap. The occupied window starts travelMinutes before
   * startsAt (travel to reach the client) and ends at endsAt, so the
   * next appointment's travel cannot overlap the previous one.
   * Cancelled/completed appointments do not block. BLOCK service type
   * counts as occupation like any other occupying status.
   */
  private async assertNoConflict(
    tenantId: string,
    candidate: {
      assignedToId: string;
      startsAt: Date;
      endsAt: Date;
      travelMinutes: number;
      excludeEventId?: string;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const occupiedFrom = new Date(candidate.startsAt.getTime() - candidate.travelMinutes * 60_000);
    // Broad window: any event that could overlap once its own travel
    // buffer (max 1440 minutes) is applied.
    const searchFrom = new Date(occupiedFrom.getTime() - 1440 * 60_000);
    const others = await this.db(tx).calendarEvent.findMany({
      where: {
        tenantId,
        assignedToId: candidate.assignedToId,
        status: { in: OCCUPYING_STATUSES },
        startsAt: { lt: candidate.endsAt },
        endsAt: { gt: searchFrom },
        ...(candidate.excludeEventId ? { id: { not: candidate.excludeEventId } } : {}),
      },
      select: {
        id: true,
        title: true,
        startsAt: true,
        endsAt: true,
        travelMinutes: true,
      },
    });
    const conflict = others.find((other) => {
      const otherFrom = other.startsAt.getTime() - other.travelMinutes * 60_000;
      return (
        otherFrom < candidate.endsAt.getTime() && occupiedFrom.getTime() < other.endsAt.getTime()
      );
    });
    if (conflict) {
      throw new ConflictException(
        `Technician already has an appointment overlapping this time: "${conflict.title}" ` +
          `(${conflict.startsAt.toISOString()} - ${conflict.endsAt.toISOString()})`,
      );
    }
  }

  /** Audit actor only when it is a real user of the tenant (FK safety). */
  private async resolveActorId(
    tenantId: string,
    actorUserId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string | undefined> {
    if (!actorUserId) return undefined;
    const user = await this.db(tx).user.findFirst({
      where: { id: actorUserId, tenantId },
      select: { id: true },
    });
    return user?.id;
  }

  connectUrl(provider: string): { url: string } {
    if (provider !== 'google' && provider !== 'outlook') {
      throw new BadRequestException('provider must be google or outlook');
    }
    const redirect = this.redirectUri();
    if (provider === 'google') {
      const clientId = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim();
      if (!clientId) {
        throw new ServiceUnavailableException('GOOGLE_CLIENT_ID is not configured');
      }
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        scope: 'https://www.googleapis.com/auth/calendar.events',
      });
      return {
        url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      };
    }
    const clientId = this.config.get<string>('MICROSOFT_CLIENT_ID')?.trim();
    if (!clientId) {
      throw new ServiceUnavailableException('MICROSOFT_CLIENT_ID is not configured');
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      response_mode: 'query',
      scope: 'offline_access Calendars.ReadWrite User.Read',
    });
    return {
      url: `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`,
    };
  }

  async exchange(tenantId: string, userId: string, provider: Provider, code: string) {
    const tokens = await this.requestTokens(provider, code);
    const expiresAt = tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null;
    return this.prisma.calendarAccount.upsert({
      where: { tenantId_userId_provider: { tenantId, userId, provider } },
      create: {
        tenantId,
        userId,
        provider,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt,
      },
      update: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? undefined,
        expiresAt,
      },
    });
  }

  async sync(tenantId: string, userId: string) {
    const accounts = await this.prisma.calendarAccount.findMany({
      where: { tenantId, userId },
    });
    let imported = 0;
    for (const account of accounts) {
      const provider = account.provider as Provider;
      const items = await this.fetchExternal(provider, account.accessToken);
      for (const item of items) {
        await this.prisma.calendarEvent.upsert({
          where: {
            tenantId_provider_externalId: {
              tenantId,
              provider,
              externalId: item.externalId,
            },
          },
          create: {
            tenantId,
            title: item.title,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
            provider,
            externalId: item.externalId,
            type: 'meeting',
          },
          update: {
            title: item.title,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
          },
        });
        imported += 1;
      }
    }
    return { accounts: accounts.length, imported };
  }

  private redirectUri(): string {
    return (
      this.config.get<string>('CALENDAR_OAUTH_REDIRECT')?.trim() ||
      'https://crm.inovatitech.com.br/agenda'
    );
  }

  private async requestTokens(provider: Provider, code: string): Promise<TokenResponse> {
    if (provider === 'google') {
      const clientId = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim();
      const clientSecret = this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim();
      if (!clientId || !clientSecret) {
        throw new ServiceUnavailableException('Google OAuth is not configured');
      }
      return this.postForm('https://oauth2.googleapis.com/token', {
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: this.redirectUri(),
        grant_type: 'authorization_code',
      });
    }
    const clientId = this.config.get<string>('MICROSOFT_CLIENT_ID')?.trim();
    const clientSecret = this.config.get<string>('MICROSOFT_CLIENT_SECRET')?.trim();
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException('Microsoft OAuth is not configured');
    }
    return this.postForm('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: this.redirectUri(),
      grant_type: 'authorization_code',
    });
  }

  private async postForm(url: string, body: Record<string, string>): Promise<TokenResponse> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    if (!response.ok) {
      throw new BadRequestException(`Calendar OAuth failed (${response.status})`);
    }
    return (await response.json()) as TokenResponse;
  }

  private async fetchExternal(provider: Provider, accessToken: string) {
    if (provider === 'google') {
      const response = await fetch(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=50&singleEvents=true&orderBy=startTime',
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!response.ok) return [];
      const json = (await response.json()) as {
        items?: Array<{
          id: string;
          summary?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
        }>;
      };
      return (json.items ?? []).map((item) => ({
        externalId: item.id,
        title: item.summary || 'Evento Google',
        startsAt: new Date(item.start?.dateTime || item.start?.date || Date.now()),
        endsAt: new Date(item.end?.dateTime || item.end?.date || Date.now()),
      }));
    }
    const response = await fetch('https://graph.microsoft.com/v1.0/me/events?$top=50', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) return [];
    const json = (await response.json()) as {
      value?: Array<{
        id: string;
        subject?: string;
        start?: { dateTime?: string };
        end?: { dateTime?: string };
      }>;
    };
    return (json.value ?? []).map((item) => ({
      externalId: item.id,
      title: item.subject || 'Evento Outlook',
      startsAt: new Date(item.start?.dateTime || Date.now()),
      endsAt: new Date(item.end?.dateTime || Date.now()),
    }));
  }
}

/** Quote a CSV cell when needed; neutralize spreadsheet formulas. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** dd/mm/aaaa hh:mm in America/Sao_Paulo, regardless of server TZ. */
function formatDateTimePtBr(date: Date): string {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfWeek(from: Date): Date {
  const copy = new Date(from);
  copy.setDate(copy.getDate() + 7);
  return copy;
}

const BRAZILIAN_UFS = [
  'AC',
  'AL',
  'AP',
  'AM',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MT',
  'MS',
  'MG',
  'PA',
  'PB',
  'PR',
  'PE',
  'PI',
  'RJ',
  'RN',
  'RS',
  'RO',
  'RR',
  'SC',
  'SP',
  'SE',
  'TO',
];

/** Digits-only WhatsApp with country code (55) for dedupe/storage. */
function normalizeWhatsapp(raw: string | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  const withCountry = digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
  if (!/^55\d{10,11}$/.test(withCountry)) {
    throw new BadRequestException('Informe um WhatsApp válido com DDD.');
  }
  return withCountry;
}

function publicRequestNotes(input: {
  name: string;
  whatsapp: string;
  city: string;
  state: string;
  serviceType: CalendarServiceType;
  description?: string;
  startsAt: Date;
  retentionExpiresAt?: Date | null;
  privacy?: { acceptedAt: string; policyVersion: string };
}): string {
  const lines = [
    'Solicitação pela página pública de horários.',
    `Cliente: ${input.name}`,
    `WhatsApp: ${input.whatsapp}`,
    `Cidade/UF: ${input.city}/${input.state}`,
    `Serviço: ${SERVICE_LABEL[input.serviceType] ?? input.serviceType}`,
    `Horário solicitado: ${input.startsAt.toISOString()}`,
  ];
  if (input.description) lines.push(`Descrição: ${input.description}`);
  if (input.retentionExpiresAt) {
    lines.push(`Retenção até: ${input.retentionExpiresAt.toISOString()}`);
  }
  if (input.privacy) {
    lines.push(
      `Aceite de privacidade: ${input.privacy.acceptedAt} (política ${input.privacy.policyVersion})`,
    );
  }
  return lines.join('\n');
}

function retentionFromNotes(notes: string | null): string | null {
  const match = notes?.match(/Retenção até: (\S+)/);
  return match?.[1] ?? null;
}

function appendNote(notes: string | null, line: string): string {
  return notes?.trim() ? `${notes.trim()}\n${line}` : line;
}

function expiredNote(now: Date): string {
  return (
    `Solicitação expirada em ${now.toISOString()} ` +
    '(retenção vencida; horário liberado, lead preservado).'
  );
}

function bookingCustomFields(
  current: unknown,
  outcome: 'confirmed' | 'rejected' | 'expired',
): Record<string, unknown> {
  const base =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : {};
  return { ...base, bookingStatus: outcome, retentionExpiresAt: null };
}
