import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import {
  AuditAction,
  CalendarEvent,
  CalendarEventStatus,
  FieldExecution,
  FieldPhotoKind,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { JwtPayload } from '../common/constants';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Spec 038 etapa 1 — execução em campo do app do técnico.
 *
 * Regra só no backend: papel efetivo vem do banco (não da claim do JWT),
 * técnico (SUPPORT) só opera o atendimento atribuído a si, gestor
 * (MANAGER) acompanha e define checklist/link do cliente mas não executa
 * em campo, SALES/VIEWER não escrevem e VIEWER não vê foto/assinatura.
 * Toda operação roda em transação com app.tenant_id (RLS) via withTenant.
 */

export interface FieldTransitionDto {
  to: CalendarEventStatus;
  reason?: string;
  notes?: string;
  materials?: string;
  signatureName?: string;
  signatureStorageKey?: string;
  signatureWaivedReason?: string;
  occurredAt?: string;
  idempotencyKey?: string;
}

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: UserRole; name: string };

const MANAGER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER];
/** Quem executa em campo: técnico atribuído, ou dono/admin atuando em campo. */
const FIELD_WRITER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT];

const FIELD_TRANSITIONS: Partial<Record<CalendarEventStatus, CalendarEventStatus[]>> = {
  CONFIRMED: [
    CalendarEventStatus.EN_ROUTE,
    CalendarEventStatus.IN_PROGRESS,
    CalendarEventStatus.NOT_DONE,
  ],
  EN_ROUTE: [CalendarEventStatus.IN_PROGRESS, CalendarEventStatus.NOT_DONE],
  IN_PROGRESS: [CalendarEventStatus.COMPLETED, CalendarEventStatus.NOT_DONE],
};

const STATUS_LABEL: Record<string, string> = {
  REQUESTED: 'Solicitado',
  CONFIRMED: 'Confirmado',
  EN_ROUTE: 'Técnico a caminho',
  IN_PROGRESS: 'Em atendimento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  NOT_DONE: 'Não realizado',
};

@Injectable()
export class FieldExecutionService {
  constructor(private readonly prisma: PrismaService) {}

  /** Agenda de campo: SUPPORT só vê os próprios; gestor/admin vê a equipe. */
  async listFieldAppointments(
    tenantId: string,
    user: JwtPayload,
    fromIso?: string,
    toIso?: string,
  ) {
    const from = fromIso ? new Date(fromIso) : startOfDay(new Date());
    const to = toIso ? new Date(toIso) : new Date(from.getTime() + 7 * 24 * 60 * 60_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
      throw new BadRequestException('Período inválido: "to" deve ser depois de "from"');
    }
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (actor.role === UserRole.SALES || actor.role === UserRole.VIEWER) {
        throw new ForbiddenException('Sem acesso à agenda de campo');
      }
      return tx.calendarEvent.findMany({
        where: {
          tenantId,
          startsAt: { lt: to },
          endsAt: { gt: from },
          ...(actor.role === UserRole.SUPPORT ? { assignedToId: actor.id } : {}),
        },
        include: {
          assignedTo: { select: { id: true, name: true } },
          fieldExecution: true,
        },
        orderBy: { startsAt: 'asc' },
      });
    });
  }

  async getExecution(tenantId: string, user: JwtPayload, eventId: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanRead(actor, event);
      const execution = await tx.fieldExecution.findFirst({
        where: { tenantId, calendarEventId: eventId },
      });
      const checklist = execution
        ? await tx.fieldChecklistItem.findMany({
            where: { tenantId, executionId: execution.id },
            orderBy: { sortOrder: 'asc' },
          })
        : [];
      // VIEWER lê agenda/status, nunca foto nem assinatura (spec §5/§11).
      const restricted = actor.role === UserRole.VIEWER;
      const photos =
        execution && !restricted
          ? await tx.fieldPhoto.findMany({
              where: { tenantId, executionId: execution.id },
              orderBy: { createdAt: 'asc' },
            })
          : [];
      return {
        event,
        execution: execution
          ? restricted
            ? {
                ...execution,
                signatureName: undefined,
                signatureStorageKey: undefined,
                signatureWaivedReason: undefined,
              }
            : execution
          : null,
        checklist,
        photos,
      };
    });
  }

  async transition(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: FieldTransitionDto,
  ): Promise<{ event: CalendarEvent; execution: FieldExecution }> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanWriteField(actor, event);

      const payloadHash = dto.idempotencyKey
        ? hashPayload({ eventId, actorId: actor.id, ...dto, idempotencyKey: undefined })
        : undefined;
      if (dto.idempotencyKey && payloadHash) {
        const previous = await tx.fieldSyncOperation.findFirst({
          where: { tenantId, idempotencyKey: dto.idempotencyKey },
        });
        if (previous) {
          if (previous.payloadHash !== payloadHash || previous.calendarEventId !== eventId) {
            throw new ConflictException(
              'Chave de idempotência já usada com outra ação; reenvio recusado',
            );
          }
          // Reenvio offline: devolve o resultado gravado, sem duplicar nada.
          return previous.result as unknown as { event: CalendarEvent; execution: FieldExecution };
        }
      }

      const allowed = FIELD_TRANSITIONS[event.status] ?? [];
      if (!allowed.includes(dto.to)) {
        throw new BadRequestException(
          `Transição inválida em campo: ${STATUS_LABEL[event.status] ?? event.status} → ` +
            `${STATUS_LABEL[dto.to] ?? dto.to}`,
        );
      }
      const occurredAt = dto.occurredAt ? new Date(dto.occurredAt) : new Date();
      if (Number.isNaN(occurredAt.getTime())) {
        throw new BadRequestException('occurredAt deve ser uma data válida');
      }
      if (dto.signatureStorageKey) {
        this.assertStorageKey(tenantId, eventId, dto.signatureStorageKey);
      }

      let execution = await this.ensureExecution(tx, tenantId, event, actor);
      if (dto.to === CalendarEventStatus.NOT_DONE && !dto.reason?.trim()) {
        throw new BadRequestException('Informe o motivo do atendimento não realizado');
      }
      if (dto.to === CalendarEventStatus.COMPLETED) {
        const pendingRequired = await tx.fieldChecklistItem.findMany({
          where: { tenantId, executionId: execution.id, required: true, done: false },
        });
        if (pendingRequired.length > 0) {
          throw new BadRequestException(
            `Checklist obrigatório incompleto: ${pendingRequired.map((i) => i.label).join(', ')}`,
          );
        }
        const hasSignature =
          Boolean(dto.signatureName?.trim() && dto.signatureStorageKey) ||
          Boolean(execution.signatureName && execution.signatureStorageKey);
        const waived = dto.signatureWaivedReason?.trim() || execution.signatureWaivedReason;
        if (!hasSignature && !waived) {
          throw new BadRequestException(
            'Concluir exige assinatura do cliente ou justificativa de ausência',
          );
        }
      }

      const patch: Prisma.FieldExecutionUpdateInput = {
        updatedById: actor.id,
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.materials !== undefined ? { materials: dto.materials } : {}),
        ...(dto.signatureName ? { signatureName: dto.signatureName.trim() } : {}),
        ...(dto.signatureStorageKey ? { signatureStorageKey: dto.signatureStorageKey } : {}),
        ...(dto.signatureWaivedReason
          ? { signatureWaivedReason: dto.signatureWaivedReason.trim() }
          : {}),
      };
      if (dto.to === CalendarEventStatus.EN_ROUTE) patch.enRouteAt = occurredAt;
      if (dto.to === CalendarEventStatus.IN_PROGRESS) {
        patch.arrivedAt = execution.arrivedAt ?? occurredAt;
        patch.startedAt = execution.startedAt ?? occurredAt;
      }
      if (dto.to === CalendarEventStatus.COMPLETED) patch.completedAt = occurredAt;
      if (dto.to === CalendarEventStatus.NOT_DONE) {
        patch.notDoneAt = occurredAt;
        patch.notDoneReason = dto.reason?.trim();
      }
      execution = await tx.fieldExecution.update({ where: { id: execution.id }, data: patch });
      const updatedEvent = await tx.calendarEvent.update({
        where: { id: event.id },
        data: { status: dto.to, updatedById: actor.id },
      });
      const result = { event: updatedEvent, execution };
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: actor.id,
          action: AuditAction.UPDATE,
          entityType: 'field_execution',
          entityId: execution.id,
          metadata: { calendarEventId: eventId, from: event.status, to: dto.to },
        },
      });
      if (dto.idempotencyKey && payloadHash) {
        await tx.fieldSyncOperation.create({
          data: {
            tenantId,
            idempotencyKey: dto.idempotencyKey,
            userId: actor.id,
            calendarEventId: eventId,
            operation: `transition:${dto.to}`,
            payloadHash,
            result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
          },
        });
      }
      return result;
    });
  }

  /** Gestor define o checklist do atendimento (modelo por serviço é decisão §13). */
  async defineChecklist(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: { items: { label: string; required?: boolean }[] },
  ) {
    if (!dto.items?.length) {
      throw new BadRequestException('Informe ao menos um item de checklist');
    }
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role)) {
        throw new ForbiddenException('Somente gestor/admin define o checklist');
      }
      const event = await this.loadEvent(tx, tenantId, eventId);
      const execution = await this.ensureExecution(tx, tenantId, event, actor);
      const existing = await tx.fieldChecklistItem.findMany({
        where: { tenantId, executionId: execution.id },
      });
      const known = new Set(existing.map((i) => i.label));
      let order = existing.length;
      for (const item of dto.items) {
        const label = item.label?.trim();
        if (!label || known.has(label)) continue;
        await tx.fieldChecklistItem.create({
          data: {
            tenantId,
            executionId: execution.id,
            label,
            required: item.required ?? false,
            done: false,
            sortOrder: order++,
          },
        });
        known.add(label);
      }
      return tx.fieldChecklistItem.findMany({
        where: { tenantId, executionId: execution.id },
        orderBy: { sortOrder: 'asc' },
      });
    });
  }

  async markChecklistItem(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    itemId: string,
    dto: { done: boolean },
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanWriteField(actor, event);
      const execution = await this.ensureExecution(tx, tenantId, event, actor);
      const item = await tx.fieldChecklistItem.findFirst({
        where: { id: itemId, tenantId, executionId: execution.id },
      });
      if (!item) throw new NotFoundException('Item de checklist não encontrado');
      return tx.fieldChecklistItem.update({
        where: { id: item.id },
        data: {
          done: dto.done,
          doneAt: dto.done ? new Date() : null,
          doneById: dto.done ? actor.id : null,
        },
      });
    });
  }

  async addPhoto(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: { kind: FieldPhotoKind; storageKey: string; caption?: string; takenAt?: string },
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanWriteField(actor, event);
      this.assertStorageKey(tenantId, eventId, dto.storageKey);
      const execution = await this.ensureExecution(tx, tenantId, event, actor);
      const existing = await tx.fieldPhoto.findFirst({
        where: { tenantId, storageKey: dto.storageKey },
      });
      if (existing) return existing; // reenvio da mesma foto não duplica
      return tx.fieldPhoto.create({
        data: {
          tenantId,
          executionId: execution.id,
          kind: dto.kind,
          storageKey: dto.storageKey,
          caption: dto.caption?.trim() || undefined,
          takenAt: dto.takenAt ? new Date(dto.takenAt) : undefined,
          uploadedById: actor.id,
        },
      });
    });
  }

  async setSignature(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: { signatureName?: string; signatureStorageKey?: string; signatureWaivedReason?: string },
  ) {
    const hasSignature = Boolean(dto.signatureName?.trim() && dto.signatureStorageKey);
    if (!hasSignature && !dto.signatureWaivedReason?.trim()) {
      throw new BadRequestException(
        'Informe nome + assinatura do cliente, ou a justificativa de ausência',
      );
    }
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanWriteField(actor, event);
      if (dto.signatureStorageKey) {
        this.assertStorageKey(tenantId, eventId, dto.signatureStorageKey);
      }
      const execution = await this.ensureExecution(tx, tenantId, event, actor);
      return tx.fieldExecution.update({
        where: { id: execution.id },
        data: {
          signatureName: dto.signatureName?.trim(),
          signatureStorageKey: dto.signatureStorageKey,
          signatureWaivedReason: dto.signatureWaivedReason?.trim(),
          updatedById: actor.id,
        },
      });
    });
  }

  async createClientLink(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: { expiresInHours?: number },
  ) {
    const hours = dto.expiresInHours ?? 72;
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
      throw new BadRequestException('expiresInHours deve estar entre 1 e 720');
    }
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role)) {
        throw new ForbiddenException('Somente gestor/admin gera o link do cliente');
      }
      await this.loadEvent(tx, tenantId, eventId);
      const tenant = await tx.tenant.findFirst({ where: { id: tenantId } });
      if (!tenant) throw new NotFoundException('Tenant não encontrado');
      const secret = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + hours * 60 * 60_000);
      // Spec 049: um token ativo por atendimento — link novo revoga os
      // anteriores ainda vivos, em vez de acumular tokens válidos.
      await tx.fieldClientLink.updateMany({
        where: { tenantId, calendarEventId: eventId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.fieldClientLink.create({
        data: {
          tenantId,
          calendarEventId: eventId,
          tokenHash: hashToken(secret),
          expiresAt,
          revokedAt: null,
          createdById: actor.id,
        },
      });
      // Token em claro só nesta resposta; no banco fica apenas o hash.
      return { token: `${tenant.slug}.${secret}`, expiresAt };
    });
  }

  async revokeClientLinks(tenantId: string, user: JwtPayload, eventId: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      if (!MANAGER_ROLES.includes(actor.role)) {
        throw new ForbiddenException('Somente gestor/admin revoga o link do cliente');
      }
      await this.loadEvent(tx, tenantId, eventId);
      const result = await tx.fieldClientLink.updateMany({
        where: { tenantId, calendarEventId: eventId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return { revoked: result.count };
    });
  }

  /**
   * Acompanhamento do cliente sem login. Token = slug do tenant + segredo;
   * inválido, expirado ou revogado responde 404 genérico, sem vazar se o
   * atendimento existe. Nunca expõe notas internas, foto ou assinatura.
   */
  async publicClientView(token: string) {
    const [slug, secret, ...rest] = (token ?? '').split('.');
    if (!slug || !secret || rest.length > 0) {
      throw new NotFoundException('Link não encontrado ou expirado');
    }
    const tenant = await this.prisma.tenant.findFirst({ where: { slug } });
    if (!tenant) throw new NotFoundException('Link não encontrado ou expirado');
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const link = await tx.fieldClientLink.findFirst({
        where: { tenantId: tenant.id, tokenHash: hashToken(secret) },
      });
      if (!link || link.revokedAt || link.expiresAt.getTime() <= Date.now()) {
        throw new NotFoundException('Link não encontrado ou expirado');
      }
      const event = await tx.calendarEvent.findFirst({
        where: { id: link.calendarEventId, tenantId: tenant.id },
      });
      if (!event) throw new NotFoundException('Link não encontrado ou expirado');
      const technician = event.assignedToId
        ? await tx.user.findFirst({
            where: { id: event.assignedToId, tenantId: tenant.id },
            select: { name: true },
          })
        : null;
      return {
        status: event.status,
        statusLabel: STATUS_LABEL[event.status] ?? event.status,
        serviceType: event.serviceType,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        address: event.address,
        technicianName: technician?.name ?? null,
      };
    });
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

  private async loadEvent(tx: Tx, tenantId: string, eventId: string) {
    const event = await tx.calendarEvent.findFirst({ where: { id: eventId, tenantId } });
    if (!event) throw new NotFoundException('Atendimento não encontrado');
    return event;
  }

  private assertCanRead(actor: Actor, event: { assignedToId: string | null }) {
    if (MANAGER_ROLES.includes(actor.role) || actor.role === UserRole.VIEWER) return;
    if (actor.role === UserRole.SUPPORT && event.assignedToId === actor.id) return;
    throw new ForbiddenException('Sem acesso a este atendimento');
  }

  private assertCanWriteField(actor: Actor, event: { assignedToId: string | null }) {
    if (!FIELD_WRITER_ROLES.includes(actor.role)) {
      throw new ForbiddenException('Seu papel não executa atendimento em campo');
    }
    if (actor.role === UserRole.SUPPORT && event.assignedToId !== actor.id) {
      throw new ForbiddenException('Atendimento atribuído a outro técnico');
    }
  }

  private async ensureExecution(
    tx: Tx,
    tenantId: string,
    event: { id: string; assignedToId: string | null },
    actor: Actor,
  ) {
    const existing = await tx.fieldExecution.findFirst({
      where: { tenantId, calendarEventId: event.id },
    });
    if (existing) return existing;
    return tx.fieldExecution.create({
      data: {
        tenantId,
        calendarEventId: event.id,
        technicianId: event.assignedToId,
        createdById: actor.id,
        updatedById: actor.id,
      },
    });
  }

  /** Foto/assinatura só com chave do storage deste tenant e deste atendimento. */
  private assertStorageKey(tenantId: string, eventId: string, storageKey: string) {
    const prefix = `${tenantId}/field/${eventId}/`;
    if (!storageKey?.startsWith(prefix) || storageKey.includes('..')) {
      throw new BadRequestException('Chave de arquivo inválida para este atendimento');
    }
  }
}

function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function hashToken(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
