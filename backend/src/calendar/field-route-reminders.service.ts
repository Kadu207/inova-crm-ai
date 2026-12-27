import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import {
  AuditAction,
  CalendarEventStatus,
  FieldReminderDeliveryStatus,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { JwtPayload } from '../common/constants';
import { PrismaService } from '../prisma/prisma.service';
import { FieldReminderTelegramNotifier } from './field-reminder-telegram-notifier';

/**
 * Spec 044 — mapa de rota do dia + lembretes Telegram do app do técnico.
 *
 * Regra só no backend: papel efetivo vem do banco (não da claim do JWT),
 * técnico (SUPPORT) só vê a própria rota/config/entregas, só gestor
 * (ADMIN/MANAGER/SUPER_ADMIN) configura lembrete, SALES/VIEWER ficam fora.
 * Links de mapa são montados aqui; nenhum rastreamento/localização do
 * aparelho é pedido, lido ou guardado. Toda operação roda em transação
 * com app.tenant_id (RLS) via withTenant.
 */

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: UserRole; name: string };

const MANAGER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER];
/** Quem executa em campo e pode receber lembrete (spec 038). */
const FIELD_WRITER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT];
const ROUTE_STATUSES: CalendarEventStatus[] = [
  CalendarEventStatus.CONFIRMED,
  CalendarEventStatus.EN_ROUTE,
  CalendarEventStatus.IN_PROGRESS,
];
const MAX_ATTEMPTS = 3;
export const REMINDER_LEAD_MIN = 5;
export const REMINDER_LEAD_MAX = 1440;
const DEFAULT_FIELD_APP_URL = 'https://crm.inovatitech.com.br/app-tecnico';

/** Link de como chegar (Google Maps Directions, sem chave e sem origem). */
export function buildMapsUrl(address: string): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
}

/** Rota completa: destino = última parada, waypoints = intermediárias. */
export function buildRouteUrl(addresses: string[]): string | null {
  const stops = addresses.map((a) => a.trim()).filter(Boolean);
  if (stops.length === 0) return null;
  const destination = stops[stops.length - 1];
  const waypoints = stops.slice(0, -1);
  const base = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`;
  if (waypoints.length === 0) return base;
  return `${base}&waypoints=${waypoints.map(encodeURIComponent).join('%7C')}`;
}

/**
 * Janela UTC de um dia em America/Sao_Paulo (UTC-3 fixo, sem horário de
 * verão desde 2019 — mesmo critério do relatório mensal de SLA).
 */
export function dayRangeSaoPaulo(date: string): { from: Date; to: Date } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  if (!match) throw new BadRequestException('Data inválida (AAAA-MM-DD).');
  const [, y, m, d] = match;
  const from = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 3));
  // Rejeita datas inexistentes (ex.: 2026-02-30 rola para março).
  if (
    from.getUTCFullYear() !== Number(y) ||
    from.getUTCMonth() !== Number(m) - 1 ||
    from.getUTCDate() !== Number(d)
  ) {
    throw new BadRequestException('Data inválida (AAAA-MM-DD).');
  }
  return { from, to: new Date(from.getTime() + 24 * 60 * 60_000) };
}

function todaySaoPaulo(now = new Date()): string {
  return new Date(now.getTime() - 3 * 60 * 60_000).toISOString().slice(0, 10);
}

export interface UpsertReminderConfigDto {
  enabled?: boolean;
  leadMinutes?: number;
  telegramChatId?: string | null;
}

@Injectable()
export class FieldRouteRemindersService {
  private readonly logger = new Logger(FieldRouteRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: FieldReminderTelegramNotifier,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** Rota do dia: técnico só a própria; gestor pode pedir a de um técnico. */
  async getDayRoute(tenantId: string, user: JwtPayload, date?: string, technicianId?: string) {
    const day = date?.trim() || todaySaoPaulo();
    const { from, to } = dayRangeSaoPaulo(day);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const targetId = await this.resolveRouteTarget(tx, tenantId, actor, technicianId);
      const events = await tx.calendarEvent.findMany({
        where: {
          tenantId,
          assignedToId: targetId,
          status: { in: ROUTE_STATUSES },
          startsAt: { gte: from, lt: to },
        },
        include: { assignedTo: { select: { id: true, name: true } } },
        orderBy: { startsAt: 'asc' },
      });
      const stops = [...events]
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
        .map((event) => ({
          id: event.id,
          title: event.title,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          status: event.status,
          address: event.address,
          assignedTo: event.assignedTo,
          mapsUrl: event.address?.trim() ? buildMapsUrl(event.address.trim()) : null,
        }));
      return {
        date: day,
        technicianId: targetId,
        stops,
        routeUrl: buildRouteUrl(
          stops.map((stop) => stop.address ?? '').filter((address) => address.trim()),
        ),
      };
    });
  }

  /**
   * Spec 068: técnicos selecionáveis no slatec (lembrete), vindos do banco —
   * nunca derivados dos atendimentos da janela (sem atendimento, a lista
   * ficava vazia mesmo com técnico ativo). Só gestor; papel conferido no
   * banco. Elegível = ativo e executa em campo (mesma regra do lembrete).
   */
  async listFieldTechnicians(tenantId: string, user: JwtPayload) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role)) {
        throw new ForbiddenException('Somente gestor/admin lista os técnicos do slatec');
      }
      return tx.user.findMany({
        where: { tenantId, isActive: true, role: { in: FIELD_WRITER_ROLES } },
        select: { id: true, name: true, role: true },
        orderBy: { name: 'asc' },
      });
    });
  }

  /** Gestor lista todas as configs do tenant; técnico só a própria. */
  async listReminderConfigs(tenantId: string, user: JwtPayload) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      this.assertFieldAccess(actor);
      return tx.fieldReminderConfig.findMany({
        where: {
          tenantId,
          ...(MANAGER_ROLES.includes(actor.role) ? {} : { userId: actor.id }),
        },
        include: { user: { select: { id: true, name: true, role: true } } },
        orderBy: { createdAt: 'asc' },
      });
    });
  }

  /** Só gestor configura lembrete (ligar/desligar, antecedência, destino). */
  async upsertReminderConfig(
    tenantId: string,
    user: JwtPayload,
    targetUserId: string,
    dto: UpsertReminderConfigDto,
  ) {
    if (
      dto.leadMinutes !== undefined &&
      (!Number.isInteger(dto.leadMinutes) ||
        dto.leadMinutes < REMINDER_LEAD_MIN ||
        dto.leadMinutes > REMINDER_LEAD_MAX)
    ) {
      throw new BadRequestException(
        `Antecedência deve estar entre ${REMINDER_LEAD_MIN} e ${REMINDER_LEAD_MAX} minutos`,
      );
    }
    const chatId =
      dto.telegramChatId === undefined ? undefined : dto.telegramChatId?.trim() || null;
    if (chatId !== undefined && chatId !== null && !/^-?\d{1,20}$/.test(chatId)) {
      throw new BadRequestException('telegramChatId deve ser o id numérico do chat no Telegram');
    }
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role)) {
        throw new ForbiddenException('Somente gestor/admin configura lembretes do técnico');
      }
      const target = await tx.user.findFirst({
        where: { id: targetUserId, tenantId },
        select: { id: true, role: true, name: true, isActive: true },
      });
      if (!target || !target.isActive) {
        throw new NotFoundException('Técnico não encontrado neste tenant');
      }
      if (!FIELD_WRITER_ROLES.includes(target.role)) {
        throw new BadRequestException('Lembrete é para quem executa atendimento em campo');
      }
      const existing = await tx.fieldReminderConfig.findFirst({
        where: { tenantId, userId: targetUserId },
      });
      const data = {
        enabled: dto.enabled ?? existing?.enabled ?? false,
        leadMinutes: dto.leadMinutes ?? existing?.leadMinutes ?? 60,
        telegramChatId: chatId === undefined ? (existing?.telegramChatId ?? null) : chatId,
        updatedById: actor.id,
      };
      const config = await tx.fieldReminderConfig.upsert({
        where: { tenantId_userId: { tenantId, userId: targetUserId } },
        create: { tenantId, userId: targetUserId, ...data },
        update: data,
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: actor.id,
          action: existing ? AuditAction.UPDATE : AuditAction.CREATE,
          entityType: 'field_reminder_config',
          entityId: config.id,
          // Chat id nunca vai para a auditoria — só se está configurado.
          metadata: {
            source: 'slatec',
            technicianId: targetUserId,
            enabled: data.enabled,
            leadMinutes: data.leadMinutes,
            hasTelegramChatId: Boolean(data.telegramChatId),
          },
        },
      });
      return config;
    });
  }

  /** Técnico só as próprias entregas; gestor pode filtrar por técnico. */
  async listReminderDeliveries(tenantId: string, user: JwtPayload, technicianId?: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      this.assertFieldAccess(actor);
      const userId = MANAGER_ROLES.includes(actor.role) ? technicianId : actor.id;
      return tx.fieldReminderDelivery.findMany({
        where: { tenantId, ...(userId ? { userId } : {}) },
        include: {
          calendarEvent: { select: { id: true, title: true, startsAt: true, address: true } },
          user: { select: { id: true, name: true } },
        },
        orderBy: { scheduledFor: 'desc' },
        take: 100,
      });
    });
  }

  /**
   * Dispara os lembretes devidos de um tenant. Idempotente: a linha de
   * entrega é única por atendimento/técnico/antecedência/horário snapshot;
   * SENT/SKIPPED nunca reenviam, FAILED tenta de novo na mesma linha até
   * MAX_ATTEMPTS. Cada desfecho é auditado.
   */
  async dispatchDueRemindersForTenant(tenantId: string, now = new Date()) {
    const due = await this.prisma.withTenant(tenantId, async (tx) => {
      const configs = await tx.fieldReminderConfig.findMany({
        where: { tenantId, enabled: true },
      });
      const items: {
        config: (typeof configs)[number];
        event: { id: string; title: string; startsAt: Date; address: string | null };
      }[] = [];
      for (const config of configs) {
        const horizon = new Date(now.getTime() + config.leadMinutes * 60_000);
        const events = await tx.calendarEvent.findMany({
          where: {
            tenantId,
            assignedToId: config.userId,
            status: CalendarEventStatus.CONFIRMED,
            startsAt: { gt: now, lte: horizon },
          },
          orderBy: { startsAt: 'asc' },
        });
        for (const event of events) {
          // Defesa em profundidade: a janela é regra do backend, não só do where.
          const scheduledFor = new Date(event.startsAt.getTime() - config.leadMinutes * 60_000);
          if (event.startsAt.getTime() <= now.getTime() || scheduledFor.getTime() > now.getTime()) {
            continue;
          }
          items.push({ config, event });
        }
      }
      return items;
    });

    const result = { sent: 0, skipped: 0, failed: 0 };
    for (const { config, event } of due) {
      const outcome = await this.dispatchOne(tenantId, config, event, now);
      if (outcome) result[outcome] += 1;
    }
    return result;
  }

  /** Verificação periódica em todos os tenants (mesmo padrão do SLA). */
  @Cron('*/5 * * * *')
  async dispatchDueRemindersCron(): Promise<void> {
    try {
      const tenants = await this.prisma.tenant.findMany({
        where: { status: { in: ['ACTIVE', 'TRIAL'] } },
        select: { id: true },
      });
      for (const tenant of tenants) {
        const result = await this.dispatchDueRemindersForTenant(tenant.id);
        if (result.sent || result.skipped || result.failed) {
          this.logger.log(
            `Field reminders tenant=${tenant.id} sent=${result.sent} skipped=${result.skipped} failed=${result.failed}`,
          );
        }
      }
    } catch (error) {
      this.logger.warn(
        `Field reminder cron failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private async dispatchOne(
    tenantId: string,
    config: { id: string; userId: string; leadMinutes: number; telegramChatId: string | null },
    event: { id: string; title: string; startsAt: Date; address: string | null },
    now: Date,
  ): Promise<'sent' | 'skipped' | 'failed' | null> {
    const scheduledFor = new Date(event.startsAt.getTime() - config.leadMinutes * 60_000);
    const delivery = await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.fieldReminderDelivery.findFirst({
        where: {
          tenantId,
          calendarEventId: event.id,
          userId: config.userId,
          leadMinutes: config.leadMinutes,
          eventStartsAt: event.startsAt,
        },
      });
      if (existing) return existing;
      try {
        return await tx.fieldReminderDelivery.create({
          data: {
            tenantId,
            calendarEventId: event.id,
            userId: config.userId,
            leadMinutes: config.leadMinutes,
            eventStartsAt: event.startsAt,
            scheduledFor,
            status: FieldReminderDeliveryStatus.PENDING,
          },
        });
      } catch {
        // Corrida entre instâncias: o índice único barrou a duplicata.
        return tx.fieldReminderDelivery.findFirst({
          where: {
            tenantId,
            calendarEventId: event.id,
            userId: config.userId,
            leadMinutes: config.leadMinutes,
            eventStartsAt: event.startsAt,
          },
        });
      }
    });
    if (!delivery) return null;
    if (
      delivery.status === FieldReminderDeliveryStatus.SENT ||
      delivery.status === FieldReminderDeliveryStatus.SKIPPED ||
      delivery.attempts >= MAX_ATTEMPTS
    ) {
      return null;
    }

    let status: FieldReminderDeliveryStatus;
    let lastError: string | null = null;
    if (!config.telegramChatId) {
      status = FieldReminderDeliveryStatus.SKIPPED;
      lastError = 'telegram_chat_id não configurado para o técnico';
      this.logger.warn(
        `Field reminder skipped: no telegram chat configured for technician ${config.userId}`,
      );
    } else {
      const sent = await this.notifier.sendReminder(
        config.telegramChatId,
        this.reminderText(config.leadMinutes, event),
      );
      if (sent.ok) {
        status = FieldReminderDeliveryStatus.SENT;
      } else if ('skipped' in sent) {
        status = FieldReminderDeliveryStatus.SKIPPED;
        lastError = 'TELEGRAM_BOT_TOKEN não configurado';
      } else {
        status = FieldReminderDeliveryStatus.FAILED;
        lastError = sent.error;
      }
    }

    await this.prisma.withTenant(tenantId, async (tx) => {
      await tx.fieldReminderDelivery.update({
        where: { id: delivery.id },
        data: {
          status,
          attempts: delivery.attempts + 1,
          sentAt: status === FieldReminderDeliveryStatus.SENT ? now : null,
          lastError,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: config.userId,
          action: AuditAction.UPDATE,
          entityType: 'field_reminder_delivery',
          entityId: delivery.id,
          metadata: {
            source: 'slatec',
            calendarEventId: event.id,
            technicianId: config.userId,
            leadMinutes: config.leadMinutes,
            status,
          },
        },
      });
    });
    return status === FieldReminderDeliveryStatus.SENT
      ? 'sent'
      : status === FieldReminderDeliveryStatus.SKIPPED
        ? 'skipped'
        : 'failed';
  }

  private reminderText(
    leadMinutes: number,
    event: { title: string; startsAt: Date; address: string | null },
  ): string {
    const when = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(event.startsAt);
    const appUrl = this.config?.get<string>('FIELD_APP_URL')?.trim() || DEFAULT_FIELD_APP_URL;
    return [
      `⏰ Lembrete de atendimento em ${leadMinutes} min`,
      '',
      `Atendimento: ${event.title}`,
      `Horário: ${when} (Brasília)`,
      event.address?.trim() ? `Endereço: ${event.address.trim()}` : null,
      event.address?.trim() ? `Como chegar: ${buildMapsUrl(event.address.trim())}` : null,
      '',
      `App do técnico: ${appUrl}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private assertFieldAccess(actor: Actor) {
    if (!MANAGER_ROLES.includes(actor.role) && actor.role !== UserRole.SUPPORT) {
      throw new ForbiddenException('Sem acesso aos lembretes de campo');
    }
  }

  private async resolveRouteTarget(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    technicianId?: string,
  ): Promise<string> {
    if (actor.role === UserRole.SUPPORT) {
      if (technicianId && technicianId !== actor.id) {
        throw new ForbiddenException('Técnico só vê a própria rota');
      }
      return actor.id;
    }
    if (!MANAGER_ROLES.includes(actor.role)) {
      throw new ForbiddenException('Sem acesso à rota de campo');
    }
    const targetId = technicianId?.trim() || actor.id;
    if (targetId === actor.id) return targetId;
    const target = await tx.user.findFirst({
      where: { id: targetId, tenantId },
      select: { id: true, isActive: true },
    });
    if (!target || !target.isActive) {
      throw new NotFoundException('Técnico não encontrado neste tenant');
    }
    return targetId;
  }

  /** Papel e existência vêm do banco: token de integração e usuário desativado não operam. */
  private async resolveActor(tx: Tx, tenantId: string, user: JwtPayload): Promise<Actor> {
    if (!user?.sub) throw new ForbiddenException('Autenticação necessária');
    const row = await tx.user.findFirst({
      where: { id: user.sub, tenantId },
      select: { id: true, role: true, name: true, isActive: true },
    });
    if (!row || !row.isActive) {
      throw new ForbiddenException('Usuário sem acesso de campo neste tenant');
    }
    return { id: row.id, role: row.role, name: row.name };
  }
}
