import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AuditAction,
  CalendarEvent,
  CalendarEventStatus,
  FieldExecution,
  FieldPhoto,
  FieldPhotoKind,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { JwtPayload } from '../common/constants';
import { detectPhotoKind, MAX_PHOTO_BYTES } from '../common/photo-validation';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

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

/** Arquivo recebido via multipart (multer em memória, como na foto da OS). */
export interface FieldUploadFile {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

/** Execução como sai da API: nunca expõe a chave de storage da assinatura. */
export type FieldExecutionView = Omit<FieldExecution, 'signatureStorageKey'> & {
  hasSignature?: boolean;
};

/** Foto como sai da API: download só pelo caminho autorizado, sem chave. */
export type FieldPhotoView = Omit<FieldPhoto, 'storageKey'> & { downloadPath: string };

export const MAX_FIELD_PHOTOS = 50;
export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

type UploadSyncContext = {
  operation: string;
  eventId: string;
  actorId: string;
  key: string;
  payloadHash: string;
};

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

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
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly storage?: StorageService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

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
      // Spec 050: técnico não varre a agenda de campo sem teto (tela: 7 dias).
      if (
        actor.role === UserRole.SUPPORT &&
        to.getTime() - from.getTime() > 31 * 24 * 60 * 60_000
      ) {
        throw new BadRequestException('Período máximo de 31 dias para este papel na agenda');
      }
      const events = await tx.calendarEvent.findMany({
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
      return events.map((event) => ({
        ...event,
        fieldExecution: event.fieldExecution ? presentExecution(event.fieldExecution) : null,
      }));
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
        // Spec 050: VIEWER sem endereço/notes de atendimento de outro.
        event:
          restricted && event.assignedToId !== actor.id
            ? { ...event, address: null, notes: null }
            : event,
        execution: execution ? presentExecution(execution, restricted) : null,
        checklist,
        photos: photos.map((photo) => presentPhoto(eventId, photo)),
      };
    });
  }

  async transition(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: FieldTransitionDto,
  ): Promise<{ event: CalendarEvent; execution: FieldExecutionView }> {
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
          return previous.result as unknown as {
            event: CalendarEvent;
            execution: FieldExecutionView;
          };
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
      const result = { event: updatedEvent, execution: presentExecution(execution) };
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: actor.id,
          action: AuditAction.UPDATE,
          entityType: 'field_execution',
          entityId: execution.id,
          metadata: { source: 'slatec', calendarEventId: eventId, from: event.status, to: dto.to },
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
      if (existing) return presentPhoto(eventId, existing); // reenvio não duplica
      const created = await tx.fieldPhoto.create({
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
      return presentPhoto(eventId, created);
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
      const updated = await tx.fieldExecution.update({
        where: { id: execution.id },
        data: {
          signatureName: dto.signatureName?.trim(),
          signatureStorageKey: dto.signatureStorageKey,
          signatureWaivedReason: dto.signatureWaivedReason?.trim(),
          updatedById: actor.id,
        },
      });
      return presentExecution(updated);
    });
  }

  /**
   * Upload de foto de campo (antes/durante/depois). Validação de tipo real
   * (bytes), tamanho, limite e permissão é do backend; o arquivo vai para o
   * storage do tenant e a API nunca expõe a chave — download é autorizado.
   */
  async uploadPhoto(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    file: FieldUploadFile | undefined,
    dto: { kind: FieldPhotoKind; caption?: string; takenAt?: string; idempotencyKey?: string },
  ): Promise<FieldPhotoView> {
    const actor = await this.authorizeWrite(tenantId, user, eventId);
    if (!Object.values(FieldPhotoKind).includes(dto.kind)) {
      throw new BadRequestException('Tipo de foto inválido: use BEFORE, DURING ou AFTER');
    }
    const kind = this.validateImage(
      file,
      MAX_PHOTO_BYTES,
      'Foto maior que 8 MB; reduza e tente de novo',
    );
    const takenAt = dto.takenAt ? new Date(dto.takenAt) : undefined;
    if (takenAt && Number.isNaN(takenAt.getTime())) {
      throw new BadRequestException('takenAt deve ser uma data válida');
    }
    if (!this.storage) {
      throw new BadRequestException('Armazenamento de fotos indisponível');
    }
    // Spec 061 fatia 4: chave da intenção (7 dias no aparelho) deduplica
    // retry/sync tardio. Fingerprint inclui o hash do conteúdo: mesma
    // chave com outro arquivo é 409, nunca sobrescreve em silêncio.
    const sync = this.uploadSyncContext('field-photo-upload', eventId, actor, dto.idempotencyKey, {
      kind: dto.kind,
      caption: dto.caption?.trim() || null,
      takenAt: takenAt?.toISOString() ?? null,
      contentHash: hashToken(file!.buffer.toString('base64')),
    });
    if (sync) {
      const replay = await this.findUploadReplay<FieldPhotoView>(tenantId, sync);
      if (replay) return replay;
    }
    // Limite conferido antes de gravar o arquivo (e de novo no registro).
    await this.prisma.withTenant(tenantId, async (tx) => {
      const execution = await tx.fieldExecution.findFirst({
        where: { tenantId, calendarEventId: eventId },
      });
      if (execution) await this.assertPhotoLimit(tx, tenantId, execution.id);
    });
    // Com chave, a chave de storage é determinística: corrida da mesma
    // intenção grava os mesmos bytes no mesmo objeto, sem órfãos novos.
    const storageKey = sync
      ? `${tenantId}/field/${eventId}/photos/${hashToken(sync.key)}.${kind.extension}`
      : `${tenantId}/field/${eventId}/photos/${randomUUID()}.${kind.extension}`;
    await this.storage.putObject(storageKey, file!.buffer, kind.mimetype);
    try {
      return await this.prisma.withTenant(tenantId, async (tx) => {
        if (sync) {
          const replay = await this.findUploadReplayInTx<FieldPhotoView>(tx, tenantId, sync);
          if (replay) return replay;
        }
        const event = await this.loadEvent(tx, tenantId, eventId);
        const execution = await this.ensureExecution(tx, tenantId, event, actor);
        const existingPhoto = sync
          ? await tx.fieldPhoto.findFirst({ where: { tenantId, storageKey } })
          : null;
        if (existingPhoto) {
          if (
            existingPhoto.kind !== dto.kind ||
            (existingPhoto.caption ?? null) !== (dto.caption?.trim().slice(0, 500) || null)
          ) {
            throw new ConflictException(
              'Chave de idempotência já usada com outro upload; reenvio recusado',
            );
          }
          const view = presentPhoto(eventId, existingPhoto);
          await this.recordUploadSync(tx, tenantId, sync!, view);
          return view;
        }
        await this.assertPhotoLimit(tx, tenantId, execution.id);
        const photo = await tx.fieldPhoto.create({
          data: {
            tenantId,
            executionId: execution.id,
            kind: dto.kind,
            storageKey,
            caption: dto.caption?.trim().slice(0, 500) || undefined,
            takenAt,
            uploadedById: actor.id,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId,
            userId: actor.id,
            action: AuditAction.CREATE,
            entityType: 'field_photo',
            entityId: photo.id,
            metadata: { source: 'slatec', calendarEventId: eventId, kind: dto.kind },
          },
        });
        const view = presentPhoto(eventId, photo);
        if (sync) await this.recordUploadSync(tx, tenantId, sync, view);
        return view;
      });
    } catch (err) {
      // Corrida: o vencedor gravou a operação; devolve o resultado dele.
      if (sync && isUniqueViolation(err)) {
        const replay = await this.findUploadReplay<FieldPhotoView>(tenantId, sync);
        if (replay) return replay;
      }
      throw err;
    }
  }

  /** Foto de campo: exige login e leitura do atendimento; VIEWER/SALES nunca. */
  async getPhoto(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    photoId: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const photo = await this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanReadPhoto(actor, event);
      const execution = await tx.fieldExecution.findFirst({
        where: { tenantId, calendarEventId: eventId },
      });
      const found = execution
        ? await tx.fieldPhoto.findFirst({
            where: { id: photoId, tenantId, executionId: execution.id },
          })
        : null;
      if (!found) throw new NotFoundException('Foto não encontrada');
      return found;
    });
    return {
      buffer: await this.readObject(photo.storageKey, 'Foto não encontrada'),
      contentType: contentTypeForKey(photo.storageKey),
    };
  }

  /**
   * Assinatura desenhada (canvas → PNG) + nome de quem assinou. Mesmos
   * papéis/dono do upload de foto; concluir segue exigindo nome + desenho
   * (ou justificativa) na transição, regra do backend.
   */
  async uploadSignature(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    file: FieldUploadFile | undefined,
    dto: { signatureName?: string; idempotencyKey?: string },
  ): Promise<FieldExecutionView> {
    const actor = await this.authorizeWrite(tenantId, user, eventId);
    const signatureName = dto.signatureName?.trim();
    if (!signatureName) {
      throw new BadRequestException('Informe o nome de quem assinou');
    }
    const kind = this.validateImage(
      file,
      MAX_SIGNATURE_BYTES,
      'Assinatura maior que 2 MB; limpe e assine de novo',
    );
    if (kind.mimetype !== 'image/png') {
      throw new BadRequestException('Assinatura deve ser uma imagem PNG válida');
    }
    if (!this.storage) {
      throw new BadRequestException('Armazenamento de assinatura indisponível');
    }
    // Spec 061 fatia 4: mesma chave + mesmo desenho/nome = replay sem
    // regravar nem auditar de novo; desenho novo pede chave nova (409).
    const sync = this.uploadSyncContext(
      'field-signature-upload',
      eventId,
      actor,
      dto.idempotencyKey,
      {
        signatureName: signatureName.slice(0, 200),
        contentHash: hashToken(file!.buffer.toString('base64')),
      },
    );
    if (sync) {
      const replay = await this.findUploadReplay<FieldExecutionView>(tenantId, sync);
      if (replay) return replay;
    }
    const storageKey = sync
      ? `${tenantId}/field/${eventId}/signature/${hashToken(sync.key)}.png`
      : `${tenantId}/field/${eventId}/signature/${randomUUID()}.png`;
    await this.storage.putObject(storageKey, file!.buffer, 'image/png');
    try {
      return await this.prisma.withTenant(tenantId, async (tx) => {
        if (sync) {
          const replay = await this.findUploadReplayInTx<FieldExecutionView>(tx, tenantId, sync);
          if (replay) return replay;
        }
        const event = await this.loadEvent(tx, tenantId, eventId);
        const execution = await this.ensureExecution(tx, tenantId, event, actor);
        const updated = await tx.fieldExecution.update({
          where: { id: execution.id },
          data: {
            signatureName: signatureName.slice(0, 200),
            signatureStorageKey: storageKey,
            signatureWaivedReason: null,
            updatedById: actor.id,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId,
            userId: actor.id,
            action: AuditAction.UPDATE,
            entityType: 'field_execution',
            entityId: execution.id,
            metadata: { source: 'slatec', calendarEventId: eventId, signature: 'drawn' },
          },
        });
        const view = presentExecution(updated);
        if (sync) await this.recordUploadSync(tx, tenantId, sync, view);
        return view;
      });
    } catch (err) {
      if (sync && isUniqueViolation(err)) {
        const replay = await this.findUploadReplay<FieldExecutionView>(tenantId, sync);
        if (replay) return replay;
      }
      throw err;
    }
  }

  /** Contexto de dedup do upload (fatia 4) ou null sem chave (legado). */
  private uploadSyncContext(
    operation: string,
    eventId: string,
    actor: Actor,
    key: string | undefined,
    payload: Record<string, unknown>,
  ): UploadSyncContext | null {
    const trimmed = key?.trim();
    if (!trimmed) return null;
    if (trimmed.length < 8 || trimmed.length > 200) {
      throw new BadRequestException('Chave de idempotência do upload inválida');
    }
    return {
      operation,
      eventId,
      actorId: actor.id,
      key: trimmed,
      payloadHash: hashPayload({ operation, eventId, actorId: actor.id, ...payload }),
    };
  }

  private async findUploadReplay<T>(tenantId: string, sync: UploadSyncContext): Promise<T | null> {
    return this.prisma.withTenant(tenantId, (tx) =>
      this.findUploadReplayInTx<T>(tx, tenantId, sync),
    );
  }

  private async findUploadReplayInTx<T>(
    tx: Tx,
    tenantId: string,
    sync: UploadSyncContext,
  ): Promise<T | null> {
    const previous = await tx.fieldSyncOperation.findFirst({
      where: { tenantId, idempotencyKey: sync.key },
    });
    if (!previous) return null;
    if (
      previous.payloadHash !== sync.payloadHash ||
      previous.calendarEventId !== sync.eventId ||
      previous.operation !== sync.operation ||
      previous.userId !== sync.actorId
    ) {
      throw new ConflictException(
        'Chave de idempotência já usada com outro upload; reenvio recusado',
      );
    }
    return previous.result as unknown as T;
  }

  private async recordUploadSync(
    tx: Tx,
    tenantId: string,
    sync: UploadSyncContext,
    result: unknown,
  ): Promise<void> {
    await tx.fieldSyncOperation.create({
      data: {
        tenantId,
        idempotencyKey: sync.key,
        userId: sync.actorId,
        calendarEventId: sync.eventId,
        operation: sync.operation,
        payloadHash: sync.payloadHash,
        result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
      },
    });
  }

  /** Imagem da assinatura: mesma leitura da foto; sem assinatura → 404. */
  async getSignature(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const execution = await this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanReadPhoto(actor, event);
      const found = await tx.fieldExecution.findFirst({
        where: { tenantId, calendarEventId: eventId },
      });
      if (!found?.signatureStorageKey) {
        throw new NotFoundException('Assinatura não encontrada');
      }
      return found;
    });
    return {
      buffer: await this.readObject(execution.signatureStorageKey!, 'Assinatura não encontrada'),
      contentType: 'image/png',
    };
  }

  async createClientLink(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: { expiresInHours?: number },
    attempt: IdempotencyAttempt = {},
  ): Promise<{ token: string | null; expiresAt: Date; idempotencyReplayed: boolean }> {
    return (await this.createClientLinkIdempotent(tenantId, user, eventId, dto, attempt)).result;
  }

  /**
   * Spec 061 fatia 5 (classe C/D com chave da tentativa): retry da mesma
   * tentativa não cria link novo nem revoga o já entregue (spec 049: um
   * token ativo por atendimento) e o replay nunca devolve o token cru
   * (`token: null`, `idempotencyReplayed: true`) — quem perdeu a resposta
   * gera link novo com tentativa nova. Replay após revogação não recria
   * o link. Claim + revogação dos anteriores + criação na mesma transação;
   * snapshot guarda só a validade, sem segredo.
   */
  async createClientLinkIdempotent(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
    dto: { expiresInHours?: number },
    attempt: IdempotencyAttempt = {},
  ): Promise<
    IdempotentResult<{ token: string | null; expiresAt: Date; idempotencyReplayed: boolean }>
  > {
    const hours = dto.expiresInHours ?? 72;
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
      throw new BadRequestException('expiresInHours deve estar entre 1 e 720');
    }
    return this.idempotency.execute<{
      token: string | null;
      expiresAt: Date;
      idempotencyReplayed: boolean;
    }>({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId ?? user.sub,
      operationId: 'field.client-link.create',
      key: attempt.idempotencyKey,
      fingerprintPayload: { eventId, expiresInHours: hours },
      execute: async (tx) => {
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
        const link = await tx.fieldClientLink.create({
          data: {
            tenantId,
            calendarEventId: eventId,
            tokenHash: hashToken(secret),
            expiresAt,
            revokedAt: null,
            createdById: actor.id,
          },
        });
        return {
          // Token em claro só nesta resposta; no banco fica apenas o hash.
          result: { token: `${tenant.slug}.${secret}`, expiresAt, idempotencyReplayed: false },
          status: 201,
          resourceType: 'field-client-link',
          resourceId: link.id,
          snapshot: { expiresAt: expiresAt.toISOString() },
        };
      },
      authorizeReplay: async (tx) => {
        // Papel atual lido do banco: rebaixamento nega o replay.
        const actor = await this.resolveActor(tx, tenantId, user);
        if (!MANAGER_ROLES.includes(actor.role)) {
          throw new ForbiddenException('Somente gestor/admin gera o link do cliente');
        }
      },
      replay: async (tx, record) => {
        const link = record.resource_id
          ? await tx.fieldClientLink.findFirst({
              where: { id: record.resource_id, tenantId, calendarEventId: eventId },
            })
          : null;
        if (!link) throw new GoneException('Link desta tentativa não existe mais');
        return { token: null, expiresAt: link.expiresAt, idempotencyReplayed: true };
      },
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

  /** Escrita de campo autorizada (papel do banco + dono do atendimento). */
  private async authorizeWrite(
    tenantId: string,
    user: JwtPayload,
    eventId: string,
  ): Promise<Actor> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const actor = await this.resolveActor(tx, tenantId, user);
      const event = await this.loadEvent(tx, tenantId, eventId);
      this.assertCanWriteField(actor, event);
      return actor;
    });
  }

  /** Foto/assinatura: gestor e técnico dono leem; VIEWER/SALES nunca. */
  private assertCanReadPhoto(actor: Actor, event: { assignedToId: string | null }) {
    this.assertCanRead(actor, event);
    if (actor.role === UserRole.VIEWER) {
      throw new ForbiddenException('Sem acesso a foto/assinatura deste atendimento');
    }
  }

  /** Bytes reais + MIME declarado conferindo + tamanho (padrão da foto da OS). */
  private validateImage(
    file: FieldUploadFile | undefined,
    maxBytes: number,
    tooBigMessage: string,
  ): { mimetype: string; extension: string } {
    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException('Envie uma imagem JPEG, PNG ou WebP');
    }
    if (file.size > maxBytes || file.buffer.length > maxBytes) {
      throw new BadRequestException(tooBigMessage);
    }
    const kind = detectPhotoKind(file.buffer);
    if (!kind || kind.mimetype !== file.mimetype) {
      throw new BadRequestException('Arquivo não é uma imagem JPEG, PNG ou WebP válida');
    }
    return kind;
  }

  private async assertPhotoLimit(tx: Tx, tenantId: string, executionId: string) {
    const count = await tx.fieldPhoto.count({ where: { tenantId, executionId } });
    if (count >= MAX_FIELD_PHOTOS) {
      throw new BadRequestException(`Limite de ${MAX_FIELD_PHOTOS} fotos por atendimento atingido`);
    }
  }

  /** Lê do storage sem vazar chave/caminho em erro. */
  private async readObject(storageKey: string, notFoundMessage: string): Promise<Buffer> {
    if (!this.storage) throw new NotFoundException(notFoundMessage);
    try {
      return await this.storage.getObjectBuffer(storageKey);
    } catch {
      throw new NotFoundException(notFoundMessage);
    }
  }

  /** Foto/assinatura só com chave do storage deste tenant e deste atendimento. */
  private assertStorageKey(tenantId: string, eventId: string, storageKey: string) {
    const prefix = `${tenantId}/field/${eventId}/`;
    if (!storageKey?.startsWith(prefix) || storageKey.includes('..')) {
      throw new BadRequestException('Chave de arquivo inválida para este atendimento');
    }
  }
}

/** Sem chave de storage; restrito (VIEWER) também sem nome/justificativa. */
function presentExecution(execution: FieldExecution, restricted = false): FieldExecutionView {
  const { signatureStorageKey, ...rest } = execution;
  if (restricted) {
    return { ...rest, signatureName: null, signatureWaivedReason: null };
  }
  return { ...rest, hasSignature: Boolean(signatureStorageKey) };
}

function presentPhoto(eventId: string, photo: FieldPhoto): FieldPhotoView {
  const { storageKey: _storageKey, ...rest } = photo;
  return { ...rest, downloadPath: `/calendar/events/${eventId}/field/photos/${photo.id}` };
}

function contentTypeForKey(storageKey: string): string {
  if (storageKey.endsWith('.png')) return 'image/png';
  if (storageKey.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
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
