import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DocumentSequenceKind,
  Prisma,
  ServiceOrderStatus,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  acceptanceExpiry,
  generateAcceptanceToken,
  hashAcceptanceToken,
} from '../common/acceptance-token';
import { Actor, assertCommercial, isCommercial, isDirector } from '../common/document-access';
import { normalizeClientAddress } from '../common/client-address';
import {
  effectivePaymentOptions,
  legacyFromOptions,
  normalizePaymentOptions,
} from '../common/client-data';
import {
  assertTenantLink,
  auditDocumentEvent,
  nextDocumentNumber,
} from '../common/document-sequence';
import { computeServiceOrderTotals, money } from '../proposals/proposal-totals';
import {
  CreateServiceOrderDto,
  CreateServiceOrderEntryDto,
  PublicServiceOrderAcceptDto,
  ServiceOrderItemDto,
  UpdateServiceOrderDto,
  UpdateServiceOrderExecutionDto,
} from './dto/service-order.dto';
import { assertValidAreas, EMPTY_CHECKLIST } from './service-order-constants';
import {
  presentServiceOrder,
  SERVICE_ORDER_INCLUDE,
  ServiceOrderWithItems,
} from './service-order-presenter';
import { buildServiceOrderPdf } from '../common/document-pdf';
import { StorageService } from '../storage/storage.service';
import {
  assertCurrentActorRole,
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { detectPhotoKind, MAX_PHOTO_BYTES } from '../common/photo-validation';
import { createHash, randomUUID } from 'node:crypto';

export { detectPhotoKind, MAX_PHOTO_BYTES };

const ORDER_INCLUDE = SERVICE_ORDER_INCLUDE;

/** Transições de execução permitidas ao técnico (regra no backend). */
const EXECUTION_TRANSITIONS: Record<string, ServiceOrderStatus[]> = {
  OPEN: [
    ServiceOrderStatus.SCHEDULED,
    ServiceOrderStatus.IN_PROGRESS,
    ServiceOrderStatus.CANCELLED,
  ],
  SCHEDULED: [ServiceOrderStatus.IN_PROGRESS, ServiceOrderStatus.CANCELLED],
  IN_PROGRESS: [
    ServiceOrderStatus.WAITING_PART,
    ServiceOrderStatus.WAITING_APPROVAL,
    ServiceOrderStatus.COMPLETED,
  ],
  WAITING_PART: [ServiceOrderStatus.IN_PROGRESS, ServiceOrderStatus.CANCELLED],
  WAITING_APPROVAL: [ServiceOrderStatus.IN_PROGRESS, ServiceOrderStatus.CANCELLED],
  COMPLETED: [],
  DELIVERED: [],
  CANCELLED: [],
};

/**
 * Ordens de Serviço (docs/spec-propostas-os.md).
 * Técnico executa a OS dele sem ver margem e sem alterar valor aprovado;
 * gestor/comercial não alteram total de OS vinda de proposta — só o diretor.
 */
@Injectable()
export class ServiceOrdersService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly storage?: StorageService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(
    tenantId: string,
    actor: Actor,
    filters: { status?: ServiceOrderStatus; assignedToId?: string } = {},
  ): Promise<Record<string, unknown>[]> {
    const orders = await this.prisma.serviceOrder.findMany({
      where: {
        tenantId,
        ...(filters.status ? { status: filters.status } : {}),
        // Técnico só enxerga a própria fila, mesmo pedindo outra na query.
        ...(actor.role === UserRole.SUPPORT
          ? { assignedToId: actor.sub }
          : filters.assignedToId
            ? { assignedToId: filters.assignedToId }
            : {}),
      },
      include: ORDER_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return orders.map((order) => presentServiceOrder(order, actor));
  }

  async findOne(tenantId: string, actor: Actor, id: string): Promise<Record<string, unknown>> {
    return presentServiceOrder(await this.getVisibleOrThrow(tenantId, actor, id), actor);
  }

  async create(
    tenantId: string,
    actor: Actor,
    dto: CreateServiceOrderDto,
    idempotencyKey?: string,
  ): Promise<Record<string, unknown>> {
    return (await this.createIdempotent(tenantId, actor, dto, idempotencyKey)).result;
  }

  /**
   * Criar OS (spec 061 fatia 1, classe C): chave por tentativa; retry
   * replaya a OS criada (relida e reapresentada p/ o ator atual), sem
   * consumir número novo nem duplicar itens/auditoria.
   */
  async createIdempotent(
    tenantId: string,
    actor: Actor,
    dto: CreateServiceOrderDto,
    idempotencyKey?: string,
  ): Promise<IdempotentResult<Record<string, unknown>>> {
    assertCommercial(actor);
    return this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: actor.sub,
      operationId: 'service-order.create',
      key: idempotencyKey,
      fingerprintPayload: { dto },
      execute: async (tx) => {
        const created = await this.createInTx(tx, tenantId, actor, dto);
        return {
          result: presentServiceOrder(created, actor),
          status: 201,
          resourceType: 'service-order',
          resourceId: created.id,
        };
      },
      authorizeReplay: async (tx) => {
        assertCommercial(actor);
        await assertCurrentActorRole(tx, tenantId, actor.sub, [
          UserRole.ADMIN,
          UserRole.MANAGER,
          UserRole.SALES,
        ]);
      },
      replay: async (tx, record) => {
        const order = record.resource_id
          ? await tx.serviceOrder.findFirst({
              where: { id: record.resource_id, tenantId },
              include: ORDER_INCLUDE,
            })
          : null;
        if (!order) throw new GoneException('Ordem de serviço não existe mais');
        return presentServiceOrder(order, actor);
      },
    });
  }

  private paymentData(
    actor: Actor,
    dto: CreateServiceOrderDto | UpdateServiceOrderDto,
    current?: {
      paymentOptions?: unknown;
      paymentMethod?: unknown;
      paymentInstallments?: unknown;
      paymentCardFeePercent?: unknown;
      paymentFeeBearer?: unknown;
    } | null,
  ) {
    const explicitOptions = dto.paymentOptions !== undefined;
    let options = explicitOptions
      ? (normalizePaymentOptions(dto.paymentOptions) ?? [])
      : effectivePaymentOptions((current ?? {}) as never);
    if (!explicitOptions && dto.paymentMethod !== undefined) {
      const first = dto.paymentMethod
        ? (normalizePaymentOptions([
            {
              method: dto.paymentMethod,
              installments: options[0]?.installments,
              cardFeePercent: options[0]?.cardFeePercent,
              feeBearer: options[0]?.feeBearer,
            },
          ]) ?? [])
        : [];
      options = [...first, ...options.slice(1).filter((o) => o.method !== dto.paymentMethod)];
    }
    const isManager =
      actor.role === UserRole.ADMIN ||
      actor.role === UserRole.SUPER_ADMIN ||
      actor.role === UserRole.MANAGER;
    if (!isManager && explicitOptions) {
      const cur = new Map(
        effectivePaymentOptions((current ?? {}) as never).map((o) => [o.method, o]),
      );
      const changed = (dto.paymentOptions ?? []).some(
        (o) =>
          (o.cardFeePercent != null &&
            Number(o.cardFeePercent) !== Number(cur.get(o.method)?.cardFeePercent ?? NaN)) ||
          (o.feeBearer != null && o.feeBearer !== (cur.get(o.method)?.feeBearer ?? null)),
      );
      if (changed)
        throw new ForbiddenException(
          'Taxa da máquina e quem absorve só podem ser alterados por diretor ou gestor',
        );
    }
    return legacyFromOptions(options && options.length ? options : null);
  }

  private async createInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    actor: Actor,
    dto: CreateServiceOrderDto,
  ) {
    const areas = assertValidAreas(dto.areas);
    const items = dto.items ?? [];
    const totals = computeServiceOrderTotals(items, dto);
    await this.assertLinks(tx, tenantId, dto);
    const number = await nextDocumentNumber(tx, tenantId, DocumentSequenceKind.SERVICE_ORDER, 'OS');
    const order = await tx.serviceOrder.create({
      data: {
        tenantId,
        number,
        title: dto.title,
        leadId: dto.leadId,
        companyId: dto.companyId,
        contactId: dto.contactId,
        calendarEventId: dto.calendarEventId,
        assignedToId: dto.assignedToId,
        ...normalizeClientAddress(dto),
        status: dto.scheduledFor ? ServiceOrderStatus.SCHEDULED : ServiceOrderStatus.OPEN,
        type: dto.type,
        priority: dto.priority,
        location: dto.location,
        areas,
        problem: dto.problem,
        diagnosis: dto.diagnosis,
        observations: dto.observations,
        checklist: EMPTY_CHECKLIST,
        scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : undefined,
        laborTotal: totals.laborTotal,
        materialsTotal: totals.materialsTotal,
        travelValue: totals.travelValue,
        subtotal: totals.subtotal,
        discountPercent: totals.discountPercent,
        discountValue: totals.discountValue,
        totalValue: totals.totalValue,
        totalCost: totals.totalCost,
        ...this.paymentData(actor, dto),
        pixKey: dto.pixKey,
        pixBeneficiary: dto.pixBeneficiary,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        warrantyDays: dto.warrantyDays,
        warrantyTerms: dto.warrantyTerms,
        createdById: actor.sub,
        updatedById: actor.sub,
        items: { create: this.itemRows(tenantId, items, totals.lineTotals) },
      },
      include: ORDER_INCLUDE,
    });
    await auditDocumentEvent(tx, tenantId, actor.sub, 'ServiceOrder', order.id, 'created', {
      number,
    });
    return order;
  }

  /** Edição comercial (gestor/comercial/diretor), com trava de valor aprovado. */
  async update(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: UpdateServiceOrderDto,
  ): Promise<Record<string, unknown>> {
    assertCommercial(actor);
    const current = await this.getOrThrow(tenantId, id);
    if (
      current.status === ServiceOrderStatus.DELIVERED ||
      current.status === ServiceOrderStatus.CANCELLED
    ) {
      throw new ConflictException('OS entregue ou cancelada não pode ser editada');
    }
    const areas = dto.areas === undefined ? undefined : assertValidAreas(dto.areas);
    const items: ServiceOrderItemDto[] =
      dto.items ??
      current.items.map((item) => ({
        kind: item.kind,
        description: item.description,
        quantity: Number(item.quantity),
        unitValue: Number(item.unitValue),
        unitCost: item.unitCost === null ? undefined : Number(item.unitCost),
        brandModel: item.brandModel ?? undefined,
        serialNumber: item.serialNumber ?? undefined,
        accessories: item.accessories ?? undefined,
      }));
    const totals = computeServiceOrderTotals(items, {
      travelValue: dto.travelValue ?? current.travelValue,
      discountValue:
        dto.discountPercent !== undefined
          ? undefined
          : (dto.discountValue ?? (current.discountPercent ? undefined : current.discountValue)),
      discountPercent:
        dto.discountPercent ??
        (dto.discountValue !== undefined ? undefined : (current.discountPercent ?? undefined)),
    });
    // Valor aprovado pelo cliente só muda com o diretor.
    if (
      current.proposalId &&
      current.approvedTotalValue &&
      !totals.totalValue.equals(current.approvedTotalValue) &&
      !isDirector(actor)
    ) {
      throw new ForbiddenException(
        'Total de OS vinda de proposta aprovada só pode ser alterado pelo diretor',
      );
    }
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      await this.assertLinks(tx, tenantId, dto);
      if (dto.items) {
        await tx.serviceOrderItem.deleteMany({
          where: { tenantId, serviceOrderId: id },
        });
      }
      const order = await tx.serviceOrder.update({
        where: { id },
        data: {
          title: dto.title,
          leadId: dto.leadId,
          companyId: dto.companyId,
          contactId: dto.contactId,
          calendarEventId: dto.calendarEventId,
          assignedToId: dto.assignedToId,
          ...normalizeClientAddress(dto),
          type: dto.type,
          priority: dto.priority,
          location: dto.location,
          areas,
          problem: dto.problem,
          diagnosis: dto.diagnosis,
          observations: dto.observations,
          scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : undefined,
          laborTotal: totals.laborTotal,
          materialsTotal: totals.materialsTotal,
          travelValue: totals.travelValue,
          subtotal: totals.subtotal,
          discountPercent: totals.discountPercent,
          discountValue: totals.discountValue,
          totalValue: totals.totalValue,
          totalCost: totals.totalCost,
          ...(dto.paymentOptions !== undefined || dto.paymentMethod !== undefined
            ? this.paymentData(actor, dto, current)
            : {}),
          pixKey: dto.pixKey,
          pixBeneficiary: dto.pixBeneficiary,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
          warrantyDays: dto.warrantyDays,
          warrantyTerms: dto.warrantyTerms,
          updatedById: actor.sub,
          ...(dto.items
            ? {
                items: {
                  create: this.itemRows(tenantId, items, totals.lineTotals),
                },
              }
            : {}),
        },
        include: ORDER_INCLUDE,
      });
      if (
        current.proposalId &&
        current.approvedTotalValue &&
        !totals.totalValue.equals(current.approvedTotalValue)
      ) {
        await auditDocumentEvent(
          tx,
          tenantId,
          actor.sub,
          'ServiceOrder',
          id,
          'approved_total_changed_by_director',
          {
            approvedTotalValue: current.approvedTotalValue.toString(),
            newTotalValue: totals.totalValue.toString(),
          },
        );
      }
      return order;
    });
    return presentServiceOrder(updated, actor);
  }

  /**
   * Execução pelo técnico responsável (ou gestor/diretor): diagnóstico,
   * checklist, fotos e status. Nenhum campo de valor entra por aqui.
   */
  async updateExecution(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: UpdateServiceOrderExecutionDto,
  ): Promise<Record<string, unknown>> {
    const current = await this.getVisibleOrThrow(tenantId, actor, id);
    this.assertCanExecute(actor, current);
    if (dto.status && dto.status !== current.status) {
      const allowed = EXECUTION_TRANSITIONS[current.status] ?? [];
      // Cancelar OS é decisão comercial, não do técnico.
      const technicianCancelling =
        actor.role === UserRole.SUPPORT && dto.status === ServiceOrderStatus.CANCELLED;
      if (!allowed.includes(dto.status) || technicianCancelling) {
        throw new ConflictException(
          `Transição de status inválida: ${current.status} → ${dto.status}`,
        );
      }
    }
    const now = new Date();
    const updated = await this.prisma.withTenant(tenantId, (tx) =>
      tx.serviceOrder.update({
        where: { id },
        data: {
          diagnosis: dto.diagnosis,
          observations: dto.observations,
          checklist: dto.checklist
            ? {
                ...EMPTY_CHECKLIST,
                ...((current.checklist as Record<string, boolean> | null) ?? {}),
                ...dto.checklist,
              }
            : undefined,
          photoUrls: dto.photoUrls,
          status: dto.status,
          startedAt:
            dto.status === ServiceOrderStatus.IN_PROGRESS && !current.startedAt ? now : undefined,
          completedAt: dto.status === ServiceOrderStatus.COMPLETED ? now : undefined,
          updatedById: actor.sub,
        },
        include: ORDER_INCLUDE,
      }),
    );
    return presentServiceOrder(updated, actor);
  }

  async addEntry(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: CreateServiceOrderEntryDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<Record<string, unknown>> {
    return (await this.addEntryIdempotent(tenantId, actor, id, dto, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe E/C): apontamento é append-only; a chave por
   * tentativa impede o mesmo lançamento duplicado em retry/fila offline,
   * sem bloquear apontamento novo intencional (chave nova).
   */
  async addEntryIdempotent(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: CreateServiceOrderEntryDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Record<string, unknown>>> {
    const current = await this.getVisibleOrThrow(tenantId, actor, id);
    this.assertCanExecute(actor, current);
    if (dto.arrivedAt && dto.leftAt && new Date(dto.leftAt) < new Date(dto.arrivedAt)) {
      throw new BadRequestException('Horário de saída não pode ser antes da chegada');
    }
    // Spec 050: SUPPORT lança apontamento só em nome próprio; gestor/diretor
    // podem registrar em nome do técnico (com validação de tenant).
    const technicianId =
      actor.role === UserRole.SUPPORT ? actor.sub : (dto.technicianId ?? actor.sub);
    return this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId ?? actor.sub,
      operationId: 'service-order.entry.create',
      key: attempt.idempotencyKey,
      fingerprintPayload: { serviceOrderId: id, dto },
      execute: async (tx) => {
        await assertTenantLink(
          (args) => tx.user.findFirst(args),
          tenantId,
          'technicianId',
          technicianId,
        );
        const entry = await tx.serviceOrderEntry.create({
          data: {
            tenantId,
            serviceOrderId: id,
            technicianId,
            entryDate: dto.entryDate ? new Date(dto.entryDate) : new Date(),
            arrivedAt: dto.arrivedAt ? new Date(dto.arrivedAt) : undefined,
            leftAt: dto.leftAt ? new Date(dto.leftAt) : undefined,
            status: dto.status,
            notes: dto.notes,
          },
        });
        const updated = await tx.serviceOrder.findFirstOrThrow({
          where: { id, tenantId },
          include: ORDER_INCLUDE,
        });
        return {
          result: presentServiceOrder(updated, actor),
          status: 201,
          resourceType: 'service-order-entry',
          resourceId: entry.id,
        };
      },
      authorizeReplay: async (tx) => {
        await assertCurrentActorRole(tx, tenantId, actor.sub, [
          UserRole.ADMIN,
          UserRole.MANAGER,
          UserRole.SUPPORT,
        ]);
      },
      replay: async (tx, record) => {
        const entry = record.resource_id
          ? await tx.serviceOrderEntry.findFirst({
              where: { id: record.resource_id, tenantId, serviceOrderId: id },
            })
          : null;
        if (!entry) throw new GoneException('Apontamento desta tentativa não existe mais');
        const order = await tx.serviceOrder.findFirst({
          where: { id, tenantId },
          include: ORDER_INCLUDE,
        });
        if (!order) throw new GoneException('Ordem de serviço não existe mais');
        return presentServiceOrder(order, actor);
      },
    });
  }

  /** Gera o link de aceite do cliente para OS concluída (token cru uma vez). */
  async sendAcceptance(
    tenantId: string,
    actor: Actor,
    id: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<Record<string, unknown>> {
    return (await this.sendAcceptanceIdempotent(tenantId, actor, id, attempt)).result;
  }

  /**
   * Spec 061 fatia 5 (classe D com chave da tentativa): mesma regra do
   * envio de proposta — retry da mesma tentativa não rotaciona o token
   * (link já entregue segue válido, sem nova auditoria) e o replay nunca
   * devolve o token cru (`acceptanceToken: null`,
   * `idempotencyReplayed: true`); chave nova é reenvio intencional e
   * rotaciona. Fencing pelo hash lido na transação fecha a corrida entre
   * tentativas diferentes, que antes sobrescrevia o token em silêncio.
   */
  async sendAcceptanceIdempotent(
    tenantId: string,
    actor: Actor,
    id: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Record<string, unknown>>> {
    assertCommercial(actor);
    return this.idempotency.execute<Record<string, unknown>>({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId ?? actor.sub,
      operationId: 'service-order.send-acceptance',
      key: attempt.idempotencyKey,
      fingerprintPayload: { serviceOrderId: id },
      execute: async (tx) => {
        const current = await tx.serviceOrder.findFirst({
          where: { id, tenantId },
          include: ORDER_INCLUDE,
        });
        if (!current) throw new NotFoundException('Ordem de serviço não encontrada');
        if (current.status !== ServiceOrderStatus.COMPLETED) {
          throw new ConflictException('Aceite do cliente só pode ser enviado com a OS concluída');
        }
        const { token, tokenHash } = generateAcceptanceToken();
        const expiresAt = acceptanceExpiry(null);
        const claimed = await tx.serviceOrder.updateMany({
          where: {
            id,
            tenantId,
            status: ServiceOrderStatus.COMPLETED,
            acceptanceTokenHash: current.acceptanceTokenHash,
          },
          data: {
            acceptanceTokenHash: tokenHash,
            acceptanceTokenExpiresAt: expiresAt,
            updatedById: actor.sub,
          },
        });
        if (claimed.count === 0) {
          throw new ConflictException(
            'Aceite foi enviado por outra tentativa; confira o link atual',
          );
        }
        const order = await tx.serviceOrder.findFirstOrThrow({
          where: { id, tenantId },
          include: ORDER_INCLUDE,
        });
        await auditDocumentEvent(tx, tenantId, actor.sub, 'ServiceOrder', id, 'acceptance_sent', {
          acceptanceTokenExpiresAt: expiresAt.toISOString(),
        });
        return {
          result: {
            ...presentServiceOrder(order, actor),
            acceptanceToken: token,
            acceptanceTokenExpiresAt: expiresAt,
            idempotencyReplayed: false,
          },
          status: 201,
          resourceType: 'service-order',
          resourceId: id,
          snapshot: { acceptanceTokenExpiresAt: expiresAt.toISOString() },
        };
      },
      authorizeReplay: async (tx) => {
        await assertCurrentActorRole(tx, tenantId, actor.sub, [
          UserRole.ADMIN,
          UserRole.MANAGER,
          UserRole.SALES,
        ]);
      },
      replay: async (tx) => {
        const order = await tx.serviceOrder.findFirst({
          where: { id, tenantId },
          include: ORDER_INCLUDE,
        });
        if (!order) throw new GoneException('Ordem de serviço desta tentativa não existe mais');
        return {
          ...presentServiceOrder(order, actor),
          acceptanceToken: null,
          acceptanceTokenExpiresAt: order.acceptanceTokenExpiresAt,
          idempotencyReplayed: true,
        };
      },
    });
  }

  /** Técnicos que podem receber OS (para o seletor da tela; regra no backend). */
  async listTechnicians(
    tenantId: string,
    actor: Actor,
  ): Promise<{ id: string; name: string; role: string }[]> {
    assertCommercial(actor);
    const users = await this.prisma.user.findMany({
      where: {
        tenantId,
        isActive: true,
        role: { in: [UserRole.SUPPORT, UserRole.MANAGER, UserRole.ADMIN] },
      },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
    return users.map((user) => ({
      id: user.id,
      name: user.name,
      role: user.role,
    }));
  }

  /** PDF do cliente (layout v2), sem custo/margem para qualquer papel. */
  async getPdf(
    tenantId: string,
    actor: Actor,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const order = await this.getVisibleOrThrow(tenantId, actor, id);
    return {
      buffer: buildServiceOrderPdf(presentServiceOrder(order, null)),
      filename: `${order.number ?? 'ordem-de-servico'}.pdf`,
    };
  }

  /**
   * Upload de foto da OS (antes/depois). Validação de tipo real (bytes),
   * tamanho e permissão é do backend; o arquivo vai para o storage do tenant
   * e a OS guarda só o caminho da API (download exige login e visibilidade).
   */
  async uploadPhoto(
    tenantId: string,
    actor: Actor,
    id: string,
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
    attempt: IdempotencyAttempt = {},
  ): Promise<Record<string, unknown>> {
    const current = await this.getVisibleOrThrow(tenantId, actor, id);
    this.assertCanExecute(actor, current);
    if (!this.storage) {
      throw new BadRequestException('Armazenamento de fotos indisponível');
    }
    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException('Envie uma foto (JPEG, PNG ou WebP)');
    }
    if (file.size > MAX_PHOTO_BYTES) {
      throw new BadRequestException('Foto maior que 8 MB; reduza e tente de novo');
    }
    const kind = detectPhotoKind(file.buffer);
    if (!kind || kind.mimetype !== file.mimetype) {
      throw new BadRequestException('Arquivo não é uma foto JPEG, PNG ou WebP válida');
    }
    if ((current.photoUrls?.length ?? 0) >= 50) {
      throw new BadRequestException('Limite de 50 fotos por OS atingido');
    }
    // Spec 061 fatia 3: com chave, o filename é determinístico da
    // tentativa — retry sobrescreve o mesmo objeto e não anexa a foto
    // duas vezes. Sem chave, comportamento anterior (UUID novo).
    const filename = attempt.idempotencyKey
      ? `${createHash('sha256').update(`${tenantId}:${id}:${attempt.idempotencyKey}`).digest('hex').slice(0, 32)}.${kind.extension}`
      : `${randomUUID()}.${kind.extension}`;
    await this.storage.putObject(
      `${tenantId}/service-orders/${id}/${filename}`,
      file.buffer,
      kind.mimetype,
    );
    const photoPath = `/service-orders/${id}/photos/${filename}`;
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM service_orders WHERE id = ${id} AND tenant_id = ${tenantId} FOR UPDATE`;
      const fresh = await tx.serviceOrder.findFirstOrThrow({
        where: { id, tenantId },
        include: ORDER_INCLUDE,
      });
      if ((fresh.photoUrls ?? []).includes(photoPath)) return fresh;
      const order = await tx.serviceOrder.update({
        where: { id },
        data: {
          photoUrls: [...(fresh.photoUrls ?? []), photoPath],
          updatedById: actor.sub,
        },
        include: ORDER_INCLUDE,
      });
      await auditDocumentEvent(tx, tenantId, actor.sub, 'ServiceOrder', id, 'photo_uploaded', {
        filename,
      });
      return order;
    });
    return presentServiceOrder(updated, actor);
  }

  async getPhoto(
    tenantId: string,
    actor: Actor,
    id: string,
    filename: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const current = await this.getVisibleOrThrow(tenantId, actor, id);
    if (!/^([a-f0-9-]{36}|[a-f0-9]{32})\.(jpg|png|webp)$/.test(filename)) {
      throw new NotFoundException('Foto não encontrada');
    }
    const photoPath = `/service-orders/${id}/photos/${filename}`;
    if (!(current.photoUrls ?? []).includes(photoPath) || !this.storage) {
      throw new NotFoundException('Foto não encontrada');
    }
    const buffer = await this.storage.getObjectBuffer(
      `${tenantId}/service-orders/${id}/${filename}`,
    );
    const contentType = filename.endsWith('.png')
      ? 'image/png'
      : filename.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    return { buffer, contentType };
  }

  // ─── Cliente (link público com token) ─────────────────────────────────────

  async publicView(tenantSlug: string, token: string): Promise<Record<string, unknown>> {
    const tenant = await this.resolveTenant(tenantSlug);
    const order = await this.prisma.withTenant(tenant.id, (tx) =>
      this.findByToken(tx, tenant.id, token),
    );
    return { ...presentServiceOrder(order, null), tenantName: tenant.name };
  }

  async publicPdf(
    tenantSlug: string,
    token: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const tenant = await this.resolveTenant(tenantSlug);
    const order = await this.prisma.withTenant(tenant.id, (tx) =>
      this.findByToken(tx, tenant.id, token),
    );
    return {
      buffer: buildServiceOrderPdf(presentServiceOrder(order, null)),
      filename: `${order.number ?? 'ordem-de-servico'}.pdf`,
    };
  }

  async publicAccept(
    tenantSlug: string,
    dto: PublicServiceOrderAcceptDto,
  ): Promise<Record<string, unknown>> {
    const tenant = await this.resolveTenant(tenantSlug);
    const updated = await this.prisma.withTenant(tenant.id, async (tx) => {
      const order = await this.findByToken(tx, tenant.id, dto.token);
      const accepted = await tx.serviceOrder.update({
        where: { id: order.id },
        data: {
          status: ServiceOrderStatus.DELIVERED,
          acceptedAt: new Date(),
          acceptedByName: dto.acceptedByName,
          acceptedByDocument: dto.acceptedByDocument,
          acceptanceTokenHash: null,
          acceptanceTokenExpiresAt: null,
        },
        include: ORDER_INCLUDE,
      });
      await auditDocumentEvent(
        tx,
        tenant.id,
        null,
        'ServiceOrder',
        order.id,
        'accepted_by_client',
        {
          acceptedByName: dto.acceptedByName,
          totalValue: order.totalValue.toString(),
        },
      );
      return accepted;
    });
    return { ...presentServiceOrder(updated, null), tenantName: tenant.name };
  }

  // ─── Internos ─────────────────────────────────────────────────────────────

  private async getOrThrow(tenantId: string, id: string): Promise<ServiceOrderWithItems> {
    const order = await this.prisma.serviceOrder.findFirst({
      where: { id, tenantId },
      include: ORDER_INCLUDE,
    });
    if (!order) throw new NotFoundException('Ordem de serviço não encontrada');
    return order;
  }

  /** Técnico só enxerga a OS dele; a de outro técnico responde 404. */
  private async getVisibleOrThrow(
    tenantId: string,
    actor: Actor,
    id: string,
  ): Promise<ServiceOrderWithItems> {
    const order = await this.getOrThrow(tenantId, id);
    if (actor.role === UserRole.SUPPORT && order.assignedToId !== actor.sub) {
      throw new NotFoundException('Ordem de serviço não encontrada');
    }
    return order;
  }

  private assertCanExecute(actor: Actor, order: ServiceOrderWithItems): void {
    if (isCommercial(actor) && actor.role !== UserRole.SALES) return;
    if (actor.role === UserRole.SUPPORT && order.assignedToId === actor.sub) return;
    throw new ForbiddenException(
      'Apenas o técnico responsável, gestor ou diretor executam esta OS',
    );
  }

  private async resolveTenant(slug: string): Promise<{ id: string; name: string }> {
    const tenant = await this.prisma.tenant.findFirst({
      where: { OR: [{ slug }, { id: slug }] },
      select: { id: true, name: true },
    });
    if (!tenant) throw new NotFoundException('Link inválido');
    return tenant;
  }

  private async findByToken(
    tx: Prisma.TransactionClient,
    tenantId: string,
    token: string,
  ): Promise<ServiceOrderWithItems> {
    const order = await tx.serviceOrder.findFirst({
      where: { tenantId, acceptanceTokenHash: hashAcceptanceToken(token) },
      include: ORDER_INCLUDE,
    });
    if (!order || order.status !== ServiceOrderStatus.COMPLETED) {
      throw new NotFoundException('Link de aceite inválido ou já utilizado');
    }
    if (order.acceptanceTokenExpiresAt && order.acceptanceTokenExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Link de aceite expirado; peça um novo link à Inova TI');
    }
    return order;
  }

  private async assertLinks(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dto: {
      leadId?: string;
      companyId?: string;
      contactId?: string;
      calendarEventId?: string;
      assignedToId?: string;
    },
  ): Promise<void> {
    await assertTenantLink((args) => tx.lead.findFirst(args), tenantId, 'leadId', dto.leadId);
    await assertTenantLink(
      (args) => tx.company.findFirst(args),
      tenantId,
      'companyId',
      dto.companyId,
    );
    await assertTenantLink(
      (args) => tx.contact.findFirst(args),
      tenantId,
      'contactId',
      dto.contactId,
    );
    await assertTenantLink(
      (args) => tx.calendarEvent.findFirst(args),
      tenantId,
      'calendarEventId',
      dto.calendarEventId,
    );
    await assertTenantLink(
      (args) => tx.user.findFirst(args),
      tenantId,
      'assignedToId',
      dto.assignedToId,
    );
  }

  private itemRows(
    tenantId: string,
    items: ServiceOrderItemDto[],
    lineTotals: Prisma.Decimal[],
  ): Prisma.ServiceOrderItemCreateWithoutServiceOrderInput[] {
    return items.map((item, index) => ({
      tenant: { connect: { id: tenantId } },
      kind: item.kind,
      description: item.description,
      quantity: item.quantity ?? 1,
      unitValue: money(item.unitValue ?? 0),
      unitCost: item.unitCost === undefined ? null : money(item.unitCost),
      totalValue: lineTotals[index],
      brandModel: item.brandModel,
      serialNumber: item.serialNumber,
      accessories: item.accessories,
      sortOrder: index,
    }));
  }
}
