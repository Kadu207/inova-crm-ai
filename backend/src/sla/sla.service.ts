import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  Prisma,
  SlaChannel,
  SlaCustomerKind,
  SlaEventType,
  SlaMilestone,
  SlaPause,
  SlaPauseReason,
  SlaPriority,
  SlaTicket,
  UserRole,
} from '../generated/prisma/client';
import { JwtPayload } from '../common/constants';
import { PrismaService } from '../prisma/prisma.service';
import {
  addBusinessMinutes,
  elapsedBusinessMinutes,
  protocolDayKey,
  TimeInterval,
} from './sla-clock';
import { DEFAULT_SLA_POLICIES, SLA_MILESTONE_LABEL, SLA_PRIORITY_LABEL } from './sla-policies';
import { SlaTelegramNotifier } from './sla-telegram-notifier';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Spec 040 — SLA com protocolo. Regra só no backend:
 * - protocolo INV-AAAAMMDD-NNNN gerado aqui, sequencial por tenant/dia,
 *   nunca reutilizado;
 * - relógio em horário comercial, pausado por bloqueio de empresa da
 *   agenda e por pausas auditadas;
 * - prazos vêm da política vigente na abertura e ficam em snapshot;
 * - papel efetivo vem do banco; SUPPORT só o próprio atendimento,
 *   SALES só o que abriu, VIEWER não escreve, política só gestor edita.
 */

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: UserRole; name: string };

const MANAGER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER];

export interface OpenSlaTicketDto {
  title?: string;
  description?: string;
  channel?: SlaChannel;
  customerKind?: SlaCustomerKind;
  priority?: SlaPriority;
  companyId?: string;
  contactId?: string;
  conversationId?: string;
  calendarEventId?: string;
  contractId?: string;
  assignedToId?: string;
}

export interface UpdateSlaPolicyDto {
  customerKind?: SlaCustomerKind;
  priority?: SlaPriority;
  firstResponseMinutes?: number;
  diagnosisMinutes?: number | null;
  resolutionMinutes?: number;
  afterHours?: boolean;
}

export type SlaMilestoneState =
  'OK' | 'ATENCAO' | 'EM_RISCO' | 'VENCIDO' | 'PAUSADO' | 'CUMPRIDO' | 'CUMPRIDO_COM_ATRASO';

export interface SlaMilestoneView {
  milestone: SlaMilestone;
  label: string;
  targetMinutes: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  percent: number;
  state: SlaMilestoneState;
  completedAt: Date | null;
  deadlineAt: Date | null;
}

const CHANNELS: SlaChannel[] = ['SITE', 'WHATSAPP', 'TELEGRAM', 'INSTAGRAM', 'MANUAL'];
const PRIORITIES: SlaPriority[] = ['CRITICAL', 'HIGH', 'NORMAL', 'LOW'];
const PAUSE_REASONS: SlaPauseReason[] = ['WAITING_CLIENT', 'WAITING_PART', 'WAITING_APPROVAL'];

@Injectable()
export class SlaService {
  private readonly logger = new Logger(SlaService.name);
  private readonly idempotency: IdempotencyService;
  private readonly notifications: NotificationsService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: SlaTelegramNotifier,
    @Optional() idempotency?: IdempotencyService,
    @Optional() notifications?: NotificationsService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
    this.notifications = notifications ?? new NotificationsService(prisma);
  }

  // ─── Políticas ────────────────────────────────────────────────────────────

  async listPolicies(tenantId: string, user: JwtPayload) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      await this.resolveActor(tx, tenantId, user);
      return this.ensurePolicies(tx, tenantId);
    });
  }

  async updatePolicy(tenantId: string, user: JwtPayload, dto: UpdateSlaPolicyDto) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      this.requireManager(actor, 'editar políticas de SLA');
      if (dto.customerKind !== 'AVULSO' && dto.customerKind !== 'CONTRATO') {
        throw new BadRequestException('Tipo de cliente inválido (AVULSO ou CONTRATO).');
      }
      if (!dto.priority || !PRIORITIES.includes(dto.priority)) {
        throw new BadRequestException('Prioridade inválida.');
      }
      const first = this.validMinutes(dto.firstResponseMinutes, 'Primeira resposta');
      const resolution = this.validMinutes(dto.resolutionMinutes, 'Resolução');
      const diagnosis =
        dto.diagnosisMinutes === null || dto.diagnosisMinutes === undefined
          ? null
          : this.validMinutes(dto.diagnosisMinutes, 'Diagnóstico');
      await this.ensurePolicies(tx, tenantId);
      return tx.slaPolicy.upsert({
        where: {
          tenantId_customerKind_priority: {
            tenantId,
            customerKind: dto.customerKind,
            priority: dto.priority,
          },
        },
        create: {
          tenantId,
          customerKind: dto.customerKind,
          priority: dto.priority,
          firstResponseMinutes: first,
          diagnosisMinutes: diagnosis,
          resolutionMinutes: resolution,
          afterHours: dto.afterHours === true,
        },
        update: {
          firstResponseMinutes: first,
          diagnosisMinutes: diagnosis,
          resolutionMinutes: resolution,
          afterHours: dto.afterHours === true,
        },
      });
    });
  }

  // ─── Abertura / protocolo ─────────────────────────────────────────────────

  async openTicket(
    tenantId: string,
    user: JwtPayload,
    dto: OpenSlaTicketDto,
    now = new Date(),
    attempt: IdempotencyAttempt = {},
  ) {
    return (await this.openTicketIdempotent(tenantId, user, dto, now, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe C): claim + ticket + protocolo na mesma
   * transação; retry não consome protocolo novo nem duplica atendimento.
   */
  async openTicketIdempotent(
    tenantId: string,
    user: JwtPayload,
    dto: OpenSlaTicketDto,
    now = new Date(),
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Awaited<ReturnType<SlaService['ticketView']>>>> {
    const outcome = await this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId ?? user.sub,
      operationId: 'sla.ticket.create',
      key: attempt.idempotencyKey,
      fingerprintPayload: { dto },
      execute: async (tx) => {
        const view = await this.openTicketInTx(tx, tenantId, user, dto, now);
        return {
          result: view,
          status: 201,
          resourceType: 'sla-ticket',
          resourceId: view.id,
        };
      },
      authorizeReplay: async (tx) => {
        const actor = await this.resolveActor(tx, tenantId, user);
        if (actor.role === UserRole.VIEWER) {
          throw new ForbiddenException('Perfil de leitura não abre atendimento.');
        }
      },
      replay: async (tx, record) => {
        const ticket = record.resource_id
          ? await tx.slaTicket.findFirst({
              where: { id: record.resource_id, tenantId },
            })
          : null;
        if (!ticket) throw new GoneException('Atendimento criado nesta tentativa não existe mais');
        const blocks = await this.companyBlocks(tx, tenantId, ticket.openedAt);
        return this.ticketView(ticket, [], blocks, now);
      },
    });
    return outcome;
  }

  private async openTicketInTx(
    tx: Tx,
    tenantId: string,
    user: JwtPayload,
    dto: OpenSlaTicketDto,
    now: Date,
  ) {
    const actor = await this.resolveActor(tx, tenantId, user);
    if (actor.role === UserRole.VIEWER) {
      throw new ForbiddenException('Perfil de leitura não abre atendimento.');
    }
    const title = dto.title?.trim();
    if (!title || title.length > 200) {
      throw new BadRequestException('Título obrigatório (até 200 caracteres).');
    }
    const channel = dto.channel ?? 'MANUAL';
    if (!CHANNELS.includes(channel)) throw new BadRequestException('Canal inválido.');
    const priority = dto.priority ?? 'NORMAL';
    if (!PRIORITIES.includes(priority)) throw new BadRequestException('Prioridade inválida.');

    let customerKind: SlaCustomerKind = dto.customerKind ?? 'AVULSO';
    if (customerKind !== 'AVULSO' && customerKind !== 'CONTRATO') {
      throw new BadRequestException('Tipo de cliente inválido (AVULSO ou CONTRATO).');
    }
    let companyId = dto.companyId ?? null;
    if (dto.contractId) {
      const contract = await tx.contract.findFirst({
        where: { id: dto.contractId, tenantId },
      });
      if (!contract) throw new BadRequestException('Contrato não encontrado neste tenant.');
      customerKind = 'CONTRATO';
      companyId = companyId ?? contract.companyId;
    }
    await this.requireRef(tx, tenantId, 'company', companyId, 'Empresa');
    await this.requireRef(tx, tenantId, 'contact', dto.contactId, 'Contato');
    await this.requireRef(tx, tenantId, 'conversation', dto.conversationId, 'Conversa');
    await this.requireRef(tx, tenantId, 'calendarEvent', dto.calendarEventId, 'Evento da agenda');
    if (dto.assignedToId) await this.requireTechnician(tx, tenantId, dto.assignedToId);

    const policies = await this.ensurePolicies(tx, tenantId);
    const policy = policies.find((p) => p.customerKind === customerKind && p.priority === priority);
    if (!policy) throw new ConflictException('Política de SLA não encontrada.');

    const dayKey = protocolDayKey(now);
    const sequence = await tx.slaProtocolSequence.upsert({
      where: { tenantId_dayKey: { tenantId, dayKey } },
      create: { tenantId, dayKey, lastValue: 1 },
      update: { lastValue: { increment: 1 } },
    });
    const protocol = `INV-${dayKey}-${String(sequence.lastValue).padStart(4, '0')}`;

    const ticket = await tx.slaTicket.create({
      data: {
        tenantId,
        protocol,
        title,
        description: dto.description?.trim() || null,
        channel,
        customerKind,
        priority,
        status: 'OPEN',
        companyId,
        contactId: dto.contactId ?? null,
        conversationId: dto.conversationId ?? null,
        calendarEventId: dto.calendarEventId ?? null,
        contractId: dto.contractId ?? null,
        assignedToId: dto.assignedToId ?? null,
        createdById: actor.id,
        openedAt: now,
        firstResponseMinutes: policy.firstResponseMinutes,
        diagnosisMinutes: policy.diagnosisMinutes,
        resolutionMinutes: policy.resolutionMinutes,
        afterHours: policy.afterHours,
        policySnapshot: {
          customerKind,
          priority,
          firstResponseMinutes: policy.firstResponseMinutes,
          diagnosisMinutes: policy.diagnosisMinutes,
          resolutionMinutes: policy.resolutionMinutes,
          afterHours: policy.afterHours,
          capturedAt: now.toISOString(),
        },
      },
    });
    await tx.slaEvent.create({
      data: {
        tenantId,
        ticketId: ticket.id,
        type: 'CREATED',
        actorId: actor.id,
      },
    });
    const blocks = await this.companyBlocks(tx, tenantId, ticket.openedAt);
    return this.ticketView(ticket, [], blocks, now);
  }

  // ─── Leitura: painel, meus prazos, detalhe, busca ─────────────────────────

  async panel(tenantId: string, user: JwtPayload, now = new Date()) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role) && actor.role !== UserRole.VIEWER) {
        throw new ForbiddenException('Painel de prazos é do gestor; técnico usa /sla/my.');
      }
      const tickets = await tx.slaTicket.findMany({
        where: { tenantId, status: { in: ['OPEN', 'PAUSED'] } },
        orderBy: { openedAt: 'asc' },
      });
      const views = await this.viewsFor(tx, tenantId, tickets, now);
      return { generatedAt: now, ...this.bucketize(views) };
    });
  }

  async myTickets(tenantId: string, user: JwtPayload, now = new Date()) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (actor.role === UserRole.SALES || actor.role === UserRole.VIEWER) {
        throw new ForbiddenException('Sem prazos de técnico para este perfil.');
      }
      const tickets = await tx.slaTicket.findMany({
        where: {
          tenantId,
          assignedToId: actor.id,
          status: { in: ['OPEN', 'PAUSED'] },
        },
        orderBy: { openedAt: 'asc' },
      });
      const views = await this.viewsFor(tx, tenantId, tickets, now);
      return { generatedAt: now, ...this.bucketize(views) };
    });
  }

  async getTicket(tenantId: string, user: JwtPayload, id: string, now = new Date()) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const ticket = await tx.slaTicket.findFirst({ where: { id, tenantId } });
      if (!ticket) throw new NotFoundException('Atendimento não encontrado.');
      this.requireCanView(actor, ticket);
      return this.detailView(tx, tenantId, ticket, now);
    });
  }

  async getByProtocol(tenantId: string, user: JwtPayload, protocol: string, now = new Date()) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const ticket = await tx.slaTicket.findFirst({
        where: { tenantId, protocol: protocol.trim().toUpperCase() },
      });
      if (!ticket) throw new NotFoundException('Protocolo não encontrado.');
      this.requireCanView(actor, ticket);
      return this.detailView(tx, tenantId, ticket, now);
    });
  }

  // ─── Marcos, pausa, prioridade, atribuição, cancelamento ─────────────────

  async recordMilestone(
    tenantId: string,
    user: JwtPayload,
    id: string,
    milestone: SlaMilestone,
    now = new Date(),
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const ticket = await this.loadTicket(tx, tenantId, id);
      this.requireCanOperate(actor, ticket);
      if (ticket.status === 'RESOLVED' || ticket.status === 'CANCELLED') {
        throw new ConflictException('Atendimento já encerrado.');
      }
      const field =
        milestone === 'FIRST_RESPONSE'
          ? 'firstResponseAt'
          : milestone === 'DIAGNOSIS'
            ? 'diagnosisAt'
            : 'resolvedAt';
      if (ticket[field]) throw new ConflictException('Marco já registrado.');
      const data: Prisma.SlaTicketUpdateInput = { [field]: now };
      if (milestone === 'DIAGNOSIS' && !ticket.firstResponseAt) data.firstResponseAt = now;
      if (milestone === 'RESOLUTION') {
        data.status = 'RESOLVED';
        await this.closeOpenPause(tx, tenantId, ticket.id, actor.id, now);
      }
      const updated = await tx.slaTicket.update({
        where: { id: ticket.id },
        data,
      });
      await tx.slaEvent.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          type: milestone as SlaEventType,
          milestone,
          actorId: actor.id,
        },
      });
      return this.detailView(tx, tenantId, updated, now);
    });
  }

  async pause(
    tenantId: string,
    user: JwtPayload,
    id: string,
    dto: { reason?: SlaPauseReason; note?: string },
    now = new Date(),
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const ticket = await this.loadTicket(tx, tenantId, id);
      this.requireCanOperate(actor, ticket);
      if (!dto.reason || !PAUSE_REASONS.includes(dto.reason)) {
        throw new BadRequestException(
          'Motivo da pausa obrigatório (WAITING_CLIENT, WAITING_PART ou WAITING_APPROVAL).',
        );
      }
      if (ticket.status !== 'OPEN') {
        throw new ConflictException('Só atendimento aberto pode pausar.');
      }
      await tx.slaPause.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          reason: dto.reason,
          note: dto.note?.trim() || null,
          startedAt: now,
          endedAt: null,
          startedById: actor.id,
        },
      });
      const updated = await tx.slaTicket.update({
        where: { id: ticket.id },
        data: { status: 'PAUSED' },
      });
      await tx.slaEvent.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          type: 'PAUSED',
          actorId: actor.id,
          detail: { reason: dto.reason },
        },
      });
      return this.detailView(tx, tenantId, updated, now);
    });
  }

  async resume(tenantId: string, user: JwtPayload, id: string, now = new Date()) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const ticket = await this.loadTicket(tx, tenantId, id);
      this.requireCanOperate(actor, ticket);
      if (ticket.status !== 'PAUSED') throw new ConflictException('Atendimento não está pausado.');
      await this.closeOpenPause(tx, tenantId, ticket.id, actor.id, now);
      const updated = await tx.slaTicket.update({
        where: { id: ticket.id },
        data: { status: 'OPEN' },
      });
      await tx.slaEvent.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          type: 'RESUMED',
          actorId: actor.id,
        },
      });
      return this.detailView(tx, tenantId, updated, now);
    });
  }

  async changePriority(
    tenantId: string,
    user: JwtPayload,
    id: string,
    dto: { priority?: SlaPriority; reason?: string },
    now = new Date(),
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const ticket = await this.loadTicket(tx, tenantId, id);
      this.requireCanOperate(actor, ticket);
      if (!dto.priority || !PRIORITIES.includes(dto.priority)) {
        throw new BadRequestException('Prioridade inválida.');
      }
      if (!dto.reason?.trim()) {
        throw new BadRequestException('Motivo da troca de prioridade é obrigatório.');
      }
      if (ticket.status === 'RESOLVED' || ticket.status === 'CANCELLED') {
        throw new ConflictException('Atendimento já encerrado.');
      }
      // Repetição com a mesma prioridade é no-op (sem evento duplicado).
      if (ticket.priority === dto.priority) {
        return this.detailView(tx, tenantId, ticket, now);
      }
      const policies = await this.ensurePolicies(tx, tenantId);
      const policy = policies.find(
        (p) => p.customerKind === ticket.customerKind && p.priority === dto.priority,
      );
      if (!policy) throw new ConflictException('Política de SLA não encontrada.');
      const updated = await tx.slaTicket.update({
        where: { id: ticket.id },
        data: {
          priority: dto.priority,
          firstResponseMinutes: policy.firstResponseMinutes,
          diagnosisMinutes: policy.diagnosisMinutes,
          resolutionMinutes: policy.resolutionMinutes,
          afterHours: policy.afterHours,
          policySnapshot: {
            customerKind: ticket.customerKind,
            priority: dto.priority,
            firstResponseMinutes: policy.firstResponseMinutes,
            diagnosisMinutes: policy.diagnosisMinutes,
            resolutionMinutes: policy.resolutionMinutes,
            afterHours: policy.afterHours,
            capturedAt: now.toISOString(),
            previousPriority: ticket.priority,
          },
        },
      });
      await tx.slaEvent.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          type: 'PRIORITY_CHANGED',
          actorId: actor.id,
          detail: {
            from: ticket.priority,
            to: dto.priority,
            reason: dto.reason.trim(),
          },
        },
      });
      return this.detailView(tx, tenantId, updated, now);
    });
  }

  async assign(
    tenantId: string,
    user: JwtPayload,
    id: string,
    dto: { assignedToId?: string | null },
    now = new Date(),
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      this.requireManager(actor, 'atribuir técnico');
      const ticket = await this.loadTicket(tx, tenantId, id);
      if (dto.assignedToId) await this.requireTechnician(tx, tenantId, dto.assignedToId);
      // Repetição com o mesmo responsável é no-op (sem evento duplicado).
      if (ticket.assignedToId === (dto.assignedToId ?? null)) {
        return this.detailView(tx, tenantId, ticket, now);
      }
      const updated = await tx.slaTicket.update({
        where: { id: ticket.id },
        data: { assignedToId: dto.assignedToId ?? null },
      });
      await tx.slaEvent.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          type: 'ASSIGNED',
          actorId: actor.id,
          detail: { from: ticket.assignedToId, to: dto.assignedToId ?? null },
        },
      });
      return this.detailView(tx, tenantId, updated, now);
    });
  }

  async cancel(
    tenantId: string,
    user: JwtPayload,
    id: string,
    dto: { reason?: string },
    now = new Date(),
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      this.requireManager(actor, 'cancelar atendimento');
      const ticket = await this.loadTicket(tx, tenantId, id);
      if (!dto.reason?.trim())
        throw new BadRequestException('Motivo do cancelamento é obrigatório.');
      if (ticket.status === 'RESOLVED' || ticket.status === 'CANCELLED') {
        throw new ConflictException('Atendimento já encerrado.');
      }
      await this.closeOpenPause(tx, tenantId, ticket.id, actor.id, now);
      const updated = await tx.slaTicket.update({
        where: { id: ticket.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelReason: dto.reason.trim(),
        },
      });
      await tx.slaEvent.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          type: 'CANCELLED',
          actorId: actor.id,
          detail: { reason: dto.reason.trim() },
        },
      });
      return this.detailView(tx, tenantId, updated, now);
    });
  }

  // ─── Alertas 50% / 80% / vencimento ───────────────────────────────────────

  async checkAlertsForUser(tenantId: string, user: JwtPayload, now = new Date()) {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      this.requireManager(actor, 'verificar alertas de SLA');
    });
    return this.checkAlerts(tenantId, now);
  }

  async checkAlerts(tenantId: string, now = new Date()) {
    const messages = await this.prisma.withTenant(tenantId, async (tx) => {
      const tickets = await tx.slaTicket.findMany({
        where: { tenantId, status: 'OPEN' },
        orderBy: { openedAt: 'asc' },
      });
      if (tickets.length === 0) return [] as { dedupKey: string; text: string }[];
      const pauses = await tx.slaPause.findMany({
        where: { tenantId, ticketId: { in: tickets.map((t) => t.id) } },
      });
      const existing = await tx.slaEvent.findMany({
        where: {
          tenantId,
          ticketId: { in: tickets.map((t) => t.id) },
          type: { in: ['ALERT_50', 'ALERT_80', 'BREACHED'] },
        },
      });
      const sent = new Set(existing.map((e) => `${e.ticketId}:${e.type}:${e.milestone}`));
      const blocks = await this.companyBlocks(
        tx,
        tenantId,
        new Date(Math.min(...tickets.map((t) => t.openedAt.getTime()))),
      );
      const companyNames = await this.companyNames(tx, tenantId, tickets);
      const out: { dedupKey: string; text: string }[] = [];
      for (const ticket of tickets) {
        const ticketPauses = pauses.filter((p) => p.ticketId === ticket.id);
        for (const view of this.milestoneViews(ticket, ticketPauses, blocks, now)) {
          if (view.completedAt) continue;
          const type: SlaEventType | null =
            view.percent > 100
              ? 'BREACHED'
              : view.percent >= 80
                ? 'ALERT_80'
                : view.percent >= 50
                  ? 'ALERT_50'
                  : null;
          if (!type) continue;
          const key = `${ticket.id}:${type}:${view.milestone}`;
          if (sent.has(key)) continue;
          try {
            await tx.slaEvent.create({
              data: {
                tenantId,
                ticketId: ticket.id,
                type,
                milestone: view.milestone,
                detail: {
                  percent: view.percent,
                  remainingMinutes: view.remainingMinutes,
                },
              },
            });
          } catch {
            continue; // índice único de dedup: outra verificação já registrou
          }
          const headline =
            type === 'BREACHED'
              ? '🔴 SLA vencido'
              : type === 'ALERT_80'
                ? '🟠 SLA em risco (80% do prazo)'
                : '🟡 SLA em atenção (50% do prazo)';
          out.push({
            dedupKey: `sla-alert:${ticket.id}:${type}:${view.milestone}`,
            text: [
              headline,
              `Protocolo: ${ticket.protocol}`,
              `Atendimento: ${ticket.title}`,
              companyNames.get(ticket.companyId ?? '')
                ? `Cliente: ${companyNames.get(ticket.companyId ?? '')}`
                : null,
              `Prioridade: ${SLA_PRIORITY_LABEL[ticket.priority]} (${ticket.customerKind === 'CONTRATO' ? 'contrato' : 'avulso'})`,
              `Marco: ${view.label} — ${view.percent}% do prazo (${view.elapsedMinutes}/${view.targetMinutes} min úteis)`,
              view.remainingMinutes >= 0
                ? `Restam ${view.remainingMinutes} min úteis`
                : `Vencido há ${Math.abs(view.remainingMinutes)} min úteis`,
            ]
              .filter(Boolean)
              .join('\n'),
          });
        }
      }
      return out;
    });
    // Spec 061 fatia 2b: cada alerta passa pelo ledger (dedup por
    // ticket+tipo+marco). O slaEvent já barrava realerta; o ledger soma
    // entrega provada: failed reenvia no sweep, unknown nunca reenvia.
    let delivered = 0;
    for (const message of messages) {
      const result = await this.notifications.deliverOnce({
        tenantId,
        kind: 'sla-alert',
        dedupKey: message.dedupKey,
        text: message.text,
        send: () => this.notifier.sendOutcome(message.text),
      });
      if (result.delivered) delivered += 1;
    }
    return { alerts: messages.length, delivered };
  }

  /** Verificação periódica em todos os tenants (alertas 50/80/vencimento). */
  @Cron('*/10 * * * *')
  async checkAlertsCron(): Promise<void> {
    try {
      const tenants = await this.prisma.tenant.findMany({
        where: { status: { in: ['ACTIVE', 'TRIAL'] } },
        select: { id: true },
      });
      for (const tenant of tenants) {
        await this.checkAlerts(tenant.id);
        await this.notifications.retryPending(tenant.id, (text) => this.notifier.sendOutcome(text));
      }
    } catch (error) {
      this.logger.warn(
        `SLA alert cron failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  // ─── Relatório mensal por contrato ────────────────────────────────────────

  async monthlyReport(
    tenantId: string,
    user: JwtPayload,
    month: string,
    companyId?: string,
    now = new Date(),
  ) {
    const match = /^(\d{4})-(\d{2})$/.exec(month ?? '');
    if (!match) throw new BadRequestException('Mês inválido (AAAA-MM).');
    const year = Number(match[1]);
    const mon = Number(match[2]);
    if (mon < 1 || mon > 12) throw new BadRequestException('Mês inválido (AAAA-MM).');
    // Mês em America/Sao_Paulo (UTC-3, sem horário de verão desde 2019).
    const from = new Date(Date.UTC(year, mon - 1, 1, 3));
    const to = new Date(Date.UTC(year, mon, 1, 3));
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role) && actor.role !== UserRole.VIEWER) {
        throw new ForbiddenException('Relatório mensal é do gestor.');
      }
      const tickets = await tx.slaTicket.findMany({
        where: {
          tenantId,
          customerKind: 'CONTRATO',
          openedAt: { gte: from, lt: to },
          ...(companyId ? { companyId } : {}),
        },
        orderBy: { openedAt: 'asc' },
      });
      const pauses =
        tickets.length === 0
          ? []
          : await tx.slaPause.findMany({
              where: { tenantId, ticketId: { in: tickets.map((t) => t.id) } },
            });
      const blocks = tickets.length === 0 ? [] : await this.companyBlocks(tx, tenantId, from);
      const names = await this.companyNames(tx, tenantId, tickets);
      const groups = new Map<string, SlaTicket[]>();
      for (const ticket of tickets) {
        const key = ticket.companyId ?? 'sem-empresa';
        groups.set(key, [...(groups.get(key) ?? []), ticket]);
      }
      const companies = [...groups.entries()].map(([key, group]) => {
        const milestones: Record<
          string,
          {
            met: number;
            late: number;
            breached: number;
            pending: number;
            avgMinutes: number | null;
          }
        > = {};
        const breaches: {
          protocol: string;
          milestone: string;
          percent: number;
        }[] = [];
        let pauseCount = 0;
        let pauseMinutes = 0;
        for (const ticket of group) {
          const ticketPauses = pauses.filter((p) => p.ticketId === ticket.id);
          pauseCount += ticketPauses.length;
          for (const pause of ticketPauses) {
            const end = pause.endedAt ?? now;
            pauseMinutes += Math.max(
              0,
              Math.round((end.getTime() - pause.startedAt.getTime()) / 60_000),
            );
          }
          for (const view of this.milestoneViews(ticket, ticketPauses, blocks, now)) {
            const bucket = (milestones[view.milestone] ??= {
              met: 0,
              late: 0,
              breached: 0,
              pending: 0,
              avgMinutes: null,
            });
            if (view.state === 'CUMPRIDO') bucket.met += 1;
            else if (view.state === 'CUMPRIDO_COM_ATRASO') bucket.late += 1;
            else if (view.state === 'VENCIDO') bucket.breached += 1;
            else bucket.pending += 1;
            if (view.completedAt) {
              const prev = bucket.avgMinutes;
              const done = bucket.met + bucket.late;
              bucket.avgMinutes =
                prev === null
                  ? view.elapsedMinutes
                  : Math.round(((prev * (done - 1) + view.elapsedMinutes) / done) * 10) / 10;
            }
            if (view.state === 'VENCIDO' || view.state === 'CUMPRIDO_COM_ATRASO') {
              breaches.push({
                protocol: ticket.protocol,
                milestone: view.milestone,
                percent: view.percent,
              });
            }
          }
        }
        return {
          companyId: key === 'sem-empresa' ? null : key,
          companyName: names.get(key) ?? null,
          tickets: group.length,
          resolved: group.filter((t) => t.status === 'RESOLVED').length,
          cancelled: group.filter((t) => t.status === 'CANCELLED').length,
          milestones,
          pauses: { count: pauseCount, minutes: pauseMinutes },
          breaches,
        };
      });
      return { month, generatedAt: now, companies };
    });
  }

  // ─── Internos ─────────────────────────────────────────────────────────────

  private async ensurePolicies(tx: Tx, tenantId: string) {
    const existing = await tx.slaPolicy.findMany({ where: { tenantId } });
    const missing = DEFAULT_SLA_POLICIES.filter(
      (d) => !existing.some((p) => p.customerKind === d.customerKind && p.priority === d.priority),
    );
    for (const policy of missing) {
      await tx.slaPolicy.upsert({
        where: {
          tenantId_customerKind_priority: {
            tenantId,
            customerKind: policy.customerKind,
            priority: policy.priority,
          },
        },
        create: { tenantId, ...policy },
        update: {},
      });
    }
    const all =
      missing.length === 0 ? existing : await tx.slaPolicy.findMany({ where: { tenantId } });
    const kindOrder = { CONTRATO: 0, AVULSO: 1 } as const;
    const priorityOrder = { CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 } as const;
    return all.sort(
      (a, b) =>
        kindOrder[a.customerKind] - kindOrder[b.customerKind] ||
        priorityOrder[a.priority] - priorityOrder[b.priority],
    );
  }

  private validMinutes(value: number | undefined, label: string): number {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > 60 * 24 * 30
    ) {
      throw new BadRequestException(
        `${label}: informe minutos inteiros entre 1 e ${60 * 24 * 30}.`,
      );
    }
    return value;
  }

  private async requireRef(
    tx: Tx,
    tenantId: string,
    model: 'company' | 'contact' | 'conversation' | 'calendarEvent',
    id: string | null | undefined,
    label: string,
  ): Promise<void> {
    if (!id) return;
    const found = await (tx[model] as { findFirst: (args: unknown) => Promise<unknown> }).findFirst(
      {
        where: { id, tenantId },
        select: { id: true },
      },
    );
    if (!found) throw new BadRequestException(`${label} não encontrado(a) neste tenant.`);
  }

  private async requireTechnician(tx: Tx, tenantId: string, userId: string): Promise<void> {
    const technician = await tx.user.findFirst({
      where: { id: userId, tenantId },
    });
    if (!technician || !technician.isActive) {
      throw new BadRequestException('Técnico não encontrado ou inativo neste tenant.');
    }
    const technicianRoles: UserRole[] = [
      UserRole.SUPPORT,
      UserRole.ADMIN,
      UserRole.SUPER_ADMIN,
      UserRole.MANAGER,
    ];
    if (!technicianRoles.includes(technician.role)) {
      throw new BadRequestException('Usuário informado não é técnico/gestor.');
    }
  }

  private async resolveActor(tx: Tx, tenantId: string, user: JwtPayload): Promise<Actor> {
    const found = await tx.user.findFirst({
      where: { id: user.sub, tenantId },
    });
    if (!found || !found.isActive)
      throw new ForbiddenException('Usuário sem acesso a este tenant.');
    return { id: found.id, role: found.role, name: found.name };
  }

  private requireManager(actor: Actor, action: string): void {
    if (!MANAGER_ROLES.includes(actor.role)) {
      throw new ForbiddenException(`Sem permissão para ${action}.`);
    }
  }

  private requireCanView(actor: Actor, ticket: SlaTicket): void {
    if (MANAGER_ROLES.includes(actor.role) || actor.role === UserRole.VIEWER) return;
    if (actor.role === UserRole.SUPPORT && ticket.assignedToId === actor.id) return;
    if (actor.role === UserRole.SALES && ticket.createdById === actor.id) return;
    throw new ForbiddenException('Sem acesso a este atendimento.');
  }

  private requireCanOperate(actor: Actor, ticket: SlaTicket): void {
    if (MANAGER_ROLES.includes(actor.role)) return;
    if (actor.role === UserRole.SUPPORT && ticket.assignedToId === actor.id) return;
    throw new ForbiddenException('Só o gestor ou o técnico atribuído opera este atendimento.');
  }

  private async loadTicket(tx: Tx, tenantId: string, id: string): Promise<SlaTicket> {
    // Spec 061 fatia 3 (classe B): lock de linha serializa transições
    // concorrentes do mesmo ticket (marco/pausa/cancelamento não duplicam
    // evento nem sobrescrevem um ao outro).
    await tx.$queryRaw`SELECT id FROM sla_tickets WHERE id = ${id} AND tenant_id = ${tenantId} FOR UPDATE`;
    const ticket = await tx.slaTicket.findFirst({ where: { id, tenantId } });
    if (!ticket) throw new NotFoundException('Atendimento não encontrado.');
    return ticket;
  }

  private async closeOpenPause(
    tx: Tx,
    tenantId: string,
    ticketId: string,
    actorId: string,
    now: Date,
  ): Promise<void> {
    const open = await tx.slaPause.findFirst({
      where: { tenantId, ticketId, endedAt: null },
      orderBy: { startedAt: 'desc' },
    });
    if (open) {
      await tx.slaPause.update({
        where: { id: open.id },
        data: { endedAt: now, endedById: actorId },
      });
    }
  }

  /** Bloqueios de empresa da agenda: BLOCK sem técnico fecha todos (mesma fonte do /agendar). */
  private async companyBlocks(tx: Tx, tenantId: string, since: Date): Promise<TimeInterval[]> {
    const horizon = new Date(Date.now() + 60 * 24 * 60 * 60_000);
    const events = await tx.calendarEvent.findMany({
      where: {
        tenantId,
        serviceType: 'BLOCK',
        assignedToId: null,
        status: { not: 'CANCELLED' },
        endsAt: { gt: since },
        startsAt: { lt: horizon },
      },
      select: { startsAt: true, endsAt: true },
    });
    return events.map((e) => ({ startsAt: e.startsAt, endsAt: e.endsAt }));
  }

  private async companyNames(
    tx: Tx,
    tenantId: string,
    tickets: SlaTicket[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(tickets.map((t) => t.companyId).filter(Boolean))] as string[];
    if (ids.length === 0) return new Map();
    const companies = await tx.company.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(companies.map((c) => [c.id, c.name]));
  }

  private async viewsFor(tx: Tx, tenantId: string, tickets: SlaTicket[], now: Date) {
    if (tickets.length === 0) return [];
    const pauses = await tx.slaPause.findMany({
      where: { tenantId, ticketId: { in: tickets.map((t) => t.id) } },
    });
    const blocks = await this.companyBlocks(
      tx,
      tenantId,
      new Date(Math.min(...tickets.map((t) => t.openedAt.getTime()))),
    );
    const names = await this.companyNames(tx, tenantId, tickets);
    const assigneeIds = [
      ...new Set(tickets.map((t) => t.assignedToId).filter(Boolean)),
    ] as string[];
    const assignees =
      assigneeIds.length === 0
        ? []
        : await tx.user.findMany({
            where: { tenantId, id: { in: assigneeIds } },
            select: { id: true, name: true },
          });
    const assigneeNames = new Map(assignees.map((u) => [u.id, u.name]));
    return tickets
      .map((ticket) => ({
        ...this.ticketView(
          ticket,
          pauses.filter((p) => p.ticketId === ticket.id),
          blocks,
          now,
        ),
        companyName: ticket.companyId ? (names.get(ticket.companyId) ?? null) : null,
        assignedToName: ticket.assignedToId
          ? (assigneeNames.get(ticket.assignedToId) ?? null)
          : null,
      }))
      .sort((a, b) => b.worstPercent - a.worstPercent);
  }

  private bucketize(views: ReturnType<SlaService['ticketView']>[]) {
    return {
      counts: {
        total: views.length,
        vencidos: views.filter((v) => v.state === 'VENCIDO').length,
        emRisco: views.filter((v) => v.state === 'EM_RISCO').length,
        atencao: views.filter((v) => v.state === 'ATENCAO').length,
        pausados: views.filter((v) => v.state === 'PAUSADO').length,
        emDia: views.filter((v) => v.state === 'OK').length,
      },
      tickets: views,
    };
  }

  private async detailView(tx: Tx, tenantId: string, ticket: SlaTicket, now: Date) {
    const pauses = await tx.slaPause.findMany({
      where: { tenantId, ticketId: ticket.id },
      orderBy: { startedAt: 'asc' },
    });
    const events = await tx.slaEvent.findMany({
      where: { tenantId, ticketId: ticket.id },
      orderBy: { createdAt: 'asc' },
    });
    const blocks = await this.companyBlocks(tx, tenantId, ticket.openedAt);
    return { ...this.ticketView(ticket, pauses, blocks, now), pauses, events };
  }

  private ticketView(ticket: SlaTicket, pauses: SlaPause[], blocks: TimeInterval[], now: Date) {
    const milestones = this.milestoneViews(ticket, pauses, blocks, now);
    const pending = milestones.filter((m) => !m.completedAt);
    const worstPercent =
      ticket.status === 'RESOLVED' || ticket.status === 'CANCELLED'
        ? Math.max(0, ...milestones.map((m) => m.percent))
        : Math.max(0, ...pending.map((m) => m.percent));
    const state: SlaMilestoneState =
      ticket.status === 'PAUSED'
        ? 'PAUSADO'
        : pending.some((m) => m.state === 'VENCIDO')
          ? 'VENCIDO'
          : pending.some((m) => m.state === 'EM_RISCO')
            ? 'EM_RISCO'
            : pending.some((m) => m.state === 'ATENCAO')
              ? 'ATENCAO'
              : 'OK';
    return { ...ticket, milestones, worstPercent, state };
  }

  private milestoneViews(
    ticket: SlaTicket,
    pauses: SlaPause[],
    blocks: TimeInterval[],
    now: Date,
  ): SlaMilestoneView[] {
    const pauseIntervals: TimeInterval[] = pauses.map((p) => ({
      startsAt: p.startedAt,
      endsAt: p.endedAt ?? now,
    }));
    const openPause = pauses.some((p) => !p.endedAt);
    const definitions: {
      milestone: SlaMilestone;
      target: number | null;
      completedAt: Date | null;
    }[] = [
      {
        milestone: 'FIRST_RESPONSE',
        target: ticket.firstResponseMinutes,
        completedAt: ticket.firstResponseAt,
      },
      {
        milestone: 'DIAGNOSIS',
        target: ticket.diagnosisMinutes,
        completedAt: ticket.diagnosisAt,
      },
      {
        milestone: 'RESOLUTION',
        target: ticket.resolutionMinutes,
        completedAt: ticket.resolvedAt,
      },
    ];
    return definitions
      .filter((d) => d.target !== null)
      .map((d) => {
        const target = d.target as number;
        const end = d.completedAt ?? now;
        const elapsed = elapsedBusinessMinutes(ticket.openedAt, end, {
          blocks,
          pauses: pauseIntervals,
          afterHours: ticket.afterHours,
        });
        const remaining = target - elapsed;
        const percent = Math.round((elapsed / target) * 1000) / 10;
        const state: SlaMilestoneState = d.completedAt
          ? elapsed <= target
            ? 'CUMPRIDO'
            : 'CUMPRIDO_COM_ATRASO'
          : ticket.status === 'PAUSED'
            ? 'PAUSADO'
            : percent > 100
              ? 'VENCIDO'
              : percent >= 80
                ? 'EM_RISCO'
                : percent >= 50
                  ? 'ATENCAO'
                  : 'OK';
        const deadlineAt = d.completedAt
          ? addBusinessMinutes(ticket.openedAt, target, {
              blocks,
              pauses: pauseIntervals,
              afterHours: ticket.afterHours,
            })
          : openPause
            ? null
            : remaining > 0
              ? addBusinessMinutes(now, remaining, {
                  blocks,
                  afterHours: ticket.afterHours,
                })
              : addBusinessMinutes(ticket.openedAt, target, {
                  blocks,
                  pauses: pauseIntervals,
                  afterHours: ticket.afterHours,
                });
        return {
          milestone: d.milestone,
          label: SLA_MILESTONE_LABEL[d.milestone],
          targetMinutes: target,
          elapsedMinutes: elapsed,
          remainingMinutes: remaining,
          percent,
          state,
          completedAt: d.completedAt,
          deadlineAt,
        };
      });
  }
}
