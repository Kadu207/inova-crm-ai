import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DocumentSequenceKind,
  Prisma,
  ProposalItemKind,
  ProposalStatus,
  ServiceOrderItemKind,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  acceptanceExpiry,
  generateAcceptanceToken,
  hashAcceptanceToken,
} from '../common/acceptance-token';
import { Actor, assertCommercial, assertDirector } from '../common/document-access';
import { normalizeClientAddress } from '../common/client-address';
import {
  assertTenantLink,
  auditDocumentEvent,
  nextDocumentNumber,
} from '../common/document-sequence';
import {
  presentServiceOrder,
  SERVICE_ORDER_INCLUDE,
} from '../service-orders/service-order-presenter';
import {
  ConvertProposalDto,
  CreateProposalDto,
  ProposalApprovalDto,
  ProposalItemDto,
  PublicProposalAcceptDto,
  PublicProposalRejectDto,
  UpdateProposalDto,
} from './dto/proposal.dto';
import { presentProposal, PROPOSAL_INCLUDE, ProposalWithItems } from './proposal-presenter';
import { buildProposalPdf } from '../common/document-pdf';
import { computeProposalTotals, computeServiceOrderTotals, money } from './proposal-totals';
import {
  assertCurrentActorRole,
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

const ITEMS_INCLUDE = PROPOSAL_INCLUDE;

/**
 * Propostas comerciais (docs/spec-propostas-os.md).
 * Regra só no backend: totais calculados dos itens, aprovação do diretor
 * antes do envio, aceite do cliente por token, conversão em OS com snapshot.
 */
@Injectable()
export class ProposalsService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(
    tenantId: string,
    actor: Actor,
    status?: ProposalStatus,
  ): Promise<Record<string, unknown>[]> {
    const proposals = await this.prisma.proposal.findMany({
      where: { tenantId, ...(status ? { status } : {}) },
      include: ITEMS_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return proposals.map((proposal) => presentProposal(proposal, actor));
  }

  async findOne(tenantId: string, actor: Actor, id: string): Promise<Record<string, unknown>> {
    return presentProposal(await this.getOrThrow(tenantId, id), actor);
  }

  async create(
    tenantId: string,
    actor: Actor,
    dto: CreateProposalDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<Record<string, unknown>> {
    return (await this.createIdempotent(tenantId, actor, dto, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe C): claim + proposta (número da sequência
   * incluído) na mesma transação; retry não consome número novo nem
   * duplica proposta. Replay relê e apresenta sob o papel atual.
   */
  async createIdempotent(
    tenantId: string,
    actor: Actor,
    dto: CreateProposalDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Record<string, unknown>>> {
    assertCommercial(actor);
    const items = dto.items ?? [];
    const totals = computeProposalTotals(items, dto.discountValue);
    const outcome = await this.idempotency.executeCreate<Record<string, unknown> & { id: string }>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actor.sub,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'proposal.create',
      resourceType: 'proposal',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: async (tx) => {
        await this.assertLinks(tx, tenantId, dto);
        await this.assertItemLinks(tx, tenantId, items);
        const number = await nextDocumentNumber(
          tx,
          tenantId,
          DocumentSequenceKind.PROPOSAL,
          'PROP',
        );
        const proposal = await tx.proposal.create({
          data: {
            tenantId,
            number,
            title: dto.title,
            leadId: dto.leadId,
            contactId: dto.contactId,
            companyId: dto.companyId,
            opportunityId: dto.opportunityId,
            ...normalizeClientAddress(dto),
            objective: dto.objective,
            scope: dto.scope,
            outOfScope: dto.outOfScope,
            validUntil: dto.validUntil ? new Date(dto.validUntil) : undefined,
            paymentTerms: dto.paymentTerms,
            executionDeadline: dto.executionDeadline,
            scheduleSummary: dto.scheduleSummary,
            warrantyTerms: dto.warrantyTerms,
            subtotalEquipment: totals.subtotalEquipment,
            subtotalServices: totals.subtotalServices,
            optionalsTotal: totals.optionalsTotal,
            discountValue: totals.discountValue,
            totalValue: totals.totalValue,
            totalCost: totals.totalCost,
            createdById: actor.sub,
            updatedById: actor.sub,
            items: {
              create: this.itemRows(tenantId, items, totals.lineTotals),
            },
          },
          include: ITEMS_INCLUDE,
        });
        await auditDocumentEvent(tx, tenantId, actor.sub, 'Proposal', proposal.id, 'created', {
          number,
          leadId: dto.leadId ?? null,
        });
        return { ...presentProposal(proposal, actor), id: proposal.id };
      },
      reload: async (tx, id) => {
        const proposal = await tx.proposal.findFirst({
          where: { id, tenantId },
          include: ITEMS_INCLUDE,
        });
        return proposal ? { ...presentProposal(proposal, actor), id: proposal.id } : null;
      },
    });
    return outcome;
  }

  async update(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: UpdateProposalDto,
  ): Promise<Record<string, unknown>> {
    assertCommercial(actor);
    if (dto.status !== undefined) {
      throw new BadRequestException(
        'Status da proposta muda pelos endpoints de ação (submit-approval, approve, send), não por PATCH',
      );
    }
    if (dto.totalValue !== undefined) {
      throw new BadRequestException('Total da proposta é calculado dos itens no backend');
    }
    const current = await this.getOrThrow(tenantId, id);
    if (current.status !== ProposalStatus.DRAFT) {
      throw new ConflictException(
        'Proposta só pode ser editada em rascunho; depois de aprovada/enviada, crie uma nova proposta',
      );
    }
    const items: ProposalItemDto[] =
      dto.items ??
      current.items.map((item) => ({
        kind: item.kind,
        description: item.description,
        quantity: Number(item.quantity),
        unitValue: Number(item.unitValue),
        unitCost: item.unitCost === null ? undefined : Number(item.unitCost),
        productId: item.productId ?? undefined,
        serviceId: item.serviceId ?? undefined,
      }));
    const totals = computeProposalTotals(items, dto.discountValue ?? current.discountValue);
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      await this.assertLinks(tx, tenantId, dto);
      if (dto.items) await this.assertItemLinks(tx, tenantId, items);
      if (dto.items) {
        await tx.proposalItem.deleteMany({
          where: { tenantId, proposalId: id },
        });
      }
      return tx.proposal.update({
        where: { id },
        data: {
          title: dto.title,
          leadId: dto.leadId,
          contactId: dto.contactId,
          companyId: dto.companyId,
          opportunityId: dto.opportunityId,
          ...normalizeClientAddress(dto),
          objective: dto.objective,
          scope: dto.scope,
          outOfScope: dto.outOfScope,
          validUntil: dto.validUntil ? new Date(dto.validUntil) : undefined,
          paymentTerms: dto.paymentTerms,
          executionDeadline: dto.executionDeadline,
          scheduleSummary: dto.scheduleSummary,
          warrantyTerms: dto.warrantyTerms,
          subtotalEquipment: totals.subtotalEquipment,
          subtotalServices: totals.subtotalServices,
          optionalsTotal: totals.optionalsTotal,
          discountValue: totals.discountValue,
          totalValue: totals.totalValue,
          totalCost: totals.totalCost,
          updatedById: actor.sub,
          ...(dto.items
            ? {
                items: {
                  create: this.itemRows(tenantId, items, totals.lineTotals),
                },
              }
            : {}),
        },
        include: ITEMS_INCLUDE,
      });
    });
    return presentProposal(updated, actor);
  }

  async submitForApproval(
    tenantId: string,
    actor: Actor,
    id: string,
  ): Promise<Record<string, unknown>> {
    assertCommercial(actor);
    const current = await this.getOrThrow(tenantId, id);
    if (current.status !== ProposalStatus.DRAFT) {
      throw new ConflictException('Só proposta em rascunho pode ir para aprovação');
    }
    const sellable = current.items.filter((item) => item.kind !== ProposalItemKind.OPTIONAL);
    if (sellable.length === 0) {
      throw new BadRequestException(
        'Proposta precisa de ao menos um item de equipamento ou serviço para aprovação',
      );
    }
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      // Spec 061 fatia 3 (classe B): transição reivindicada por update
      // condicional; corrida/repetição não duplica auditoria.
      const claimed = await tx.proposal.updateMany({
        where: { id, tenantId, status: ProposalStatus.DRAFT },
        data: {
          status: ProposalStatus.PENDING_APPROVAL,
          submittedAt: new Date(),
          updatedById: actor.sub,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Só proposta em rascunho pode ir para aprovação');
      }
      const proposal = await tx.proposal.findFirstOrThrow({
        where: { id, tenantId },
        include: ITEMS_INCLUDE,
      });
      await auditDocumentEvent(tx, tenantId, actor.sub, 'Proposal', id, 'submitted_for_approval');
      return proposal;
    });
    return presentProposal(updated, actor);
  }

  /** Diretor aprova proposta, desconto e margem. */
  async approve(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: ProposalApprovalDto,
  ): Promise<Record<string, unknown>> {
    assertDirector(actor);
    const current = await this.getOrThrow(tenantId, id);
    if (current.status !== ProposalStatus.PENDING_APPROVAL) {
      throw new ConflictException('Só proposta aguardando aprovação pode ser aprovada');
    }
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      const claimed = await tx.proposal.updateMany({
        where: { id, tenantId, status: ProposalStatus.PENDING_APPROVAL },
        data: {
          status: ProposalStatus.APPROVED,
          approvedById: actor.sub,
          approvedAt: new Date(),
          approvalNote: dto.note,
          updatedById: actor.sub,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Só proposta aguardando aprovação pode ser aprovada');
      }
      const proposal = await tx.proposal.findFirstOrThrow({
        where: { id, tenantId },
        include: ITEMS_INCLUDE,
      });
      await auditDocumentEvent(tx, tenantId, actor.sub, 'Proposal', id, 'approved', {
        totalValue: current.totalValue.toString(),
        discountValue: current.discountValue.toString(),
        marginValue: current.totalValue.sub(current.totalCost).toString(),
      });
      return proposal;
    });
    return presentProposal(updated, actor);
  }

  /** Diretor devolve para rascunho com observação. */
  async returnToDraft(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: ProposalApprovalDto,
  ): Promise<Record<string, unknown>> {
    assertDirector(actor);
    const current = await this.getOrThrow(tenantId, id);
    if (current.status !== ProposalStatus.PENDING_APPROVAL) {
      throw new ConflictException('Só proposta aguardando aprovação pode ser devolvida');
    }
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      const claimed = await tx.proposal.updateMany({
        where: { id, tenantId, status: ProposalStatus.PENDING_APPROVAL },
        data: {
          status: ProposalStatus.DRAFT,
          approvalNote: dto.note,
          updatedById: actor.sub,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Só proposta aguardando aprovação pode ser devolvida');
      }
      const proposal = await tx.proposal.findFirstOrThrow({
        where: { id, tenantId },
        include: ITEMS_INCLUDE,
      });
      await auditDocumentEvent(tx, tenantId, actor.sub, 'Proposal', id, 'returned_to_draft');
      return proposal;
    });
    return presentProposal(updated, actor);
  }

  /**
   * Envia ao cliente: gera o token de aceite e devolve o token cru uma única
   * vez. Só proposta aprovada pelo diretor pode ser enviada.
   */
  async send(
    tenantId: string,
    actor: Actor,
    id: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<Record<string, unknown>> {
    return (await this.sendIdempotent(tenantId, actor, id, attempt)).result;
  }

  /**
   * Spec 061 fatia 5 (classe D com chave da tentativa): reenvio intencional
   * (chave nova) gera link novo e invalida o anterior, mas retry/clique
   * duplo da MESMA tentativa não rotaciona o token — o link já entregue
   * continua válido e a auditoria não republica. O replay nunca devolve o
   * token cru (só hash fica no banco; snapshot guarda só a validade, sem
   * segredo): devolve a proposta atual com `acceptanceToken: null` e
   * `idempotencyReplayed: true`; quem perdeu a resposta gera link novo
   * com uma tentativa nova. Claim + rotação + auditoria na mesma transação.
   */
  async sendIdempotent(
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
      operationId: 'proposal.send',
      key: attempt.idempotencyKey,
      fingerprintPayload: { proposalId: id },
      execute: async (tx) => {
        const current = await tx.proposal.findFirst({
          where: { id, tenantId },
          include: ITEMS_INCLUDE,
        });
        if (!current) throw new NotFoundException('Proposta não encontrada');
        if (current.status !== ProposalStatus.APPROVED && current.status !== ProposalStatus.SENT) {
          throw new ConflictException(
            'Proposta só pode ser enviada ao cliente depois da aprovação do diretor',
          );
        }
        if (current.validUntil && current.validUntil.getTime() < Date.now()) {
          throw new BadRequestException('Proposta vencida; ajuste a validade antes de enviar');
        }
        const { token, tokenHash } = generateAcceptanceToken();
        const expiresAt = acceptanceExpiry(current.validUntil);
        // Fencing pelo hash lido na transação: corrida com outra tentativa
        // (chave diferente) não invalida em silêncio o token recém-gerado.
        const claimed = await tx.proposal.updateMany({
          where: {
            id,
            tenantId,
            status: current.status,
            acceptanceTokenHash: current.acceptanceTokenHash,
          },
          data: {
            status: ProposalStatus.SENT,
            sentAt: new Date(),
            acceptanceTokenHash: tokenHash,
            acceptanceTokenExpiresAt: expiresAt,
            updatedById: actor.sub,
          },
        });
        if (claimed.count === 0) {
          throw new ConflictException(
            'Proposta foi enviada por outra tentativa; confira o link atual',
          );
        }
        const proposal = await tx.proposal.findFirstOrThrow({
          where: { id, tenantId },
          include: ITEMS_INCLUDE,
        });
        await auditDocumentEvent(
          tx,
          tenantId,
          actor.sub,
          'Proposal',
          id,
          current.status === ProposalStatus.SENT ? 'resent_to_client' : 'sent_to_client',
          { acceptanceTokenExpiresAt: expiresAt.toISOString() },
        );
        return {
          result: {
            ...presentProposal(proposal, actor),
            acceptanceToken: token,
            acceptanceTokenExpiresAt: expiresAt,
            idempotencyReplayed: false,
          },
          status: 201,
          resourceType: 'proposal',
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
        const proposal = await tx.proposal.findFirst({
          where: { id, tenantId },
          include: ITEMS_INCLUDE,
        });
        if (!proposal) throw new GoneException('Proposta desta tentativa não existe mais');
        return {
          ...presentProposal(proposal, actor),
          acceptanceToken: null,
          acceptanceTokenExpiresAt: proposal.acceptanceTokenExpiresAt,
          idempotencyReplayed: true,
        };
      },
    });
  }

  /**
   * Converte proposta aceita em OS com snapshot dos valores aprovados.
   * Idempotente: converter de novo devolve a OS já criada.
   */
  async convertToServiceOrder(
    tenantId: string,
    actor: Actor,
    id: string,
    dto: ConvertProposalDto,
  ): Promise<Record<string, unknown>> {
    assertCommercial(actor);
    const current = await this.getOrThrow(tenantId, id);
    if (current.status !== ProposalStatus.ACCEPTED) {
      throw new ConflictException('Só proposta aceita pelo cliente pode virar OS');
    }
    const existing = await this.prisma.serviceOrder.findFirst({
      where: { tenantId, proposalId: id },
      include: SERVICE_ORDER_INCLUDE,
    });
    if (existing) return presentServiceOrder(existing, actor);

    const orderItems = current.items
      .filter((item) => item.kind !== ProposalItemKind.OPTIONAL || item.optionalAccepted)
      .map((item) => ({
        // Equipamento vendido vira material/peça fornecida na OS; o registro
        // de equipamento do cliente é linha EQUIPMENT criada na execução.
        kind:
          item.kind === ProposalItemKind.EQUIPMENT
            ? ServiceOrderItemKind.MATERIAL
            : ServiceOrderItemKind.SERVICE,
        description: item.description,
        quantity: item.quantity,
        unitValue: item.unitValue,
        unitCost: item.unitCost,
      }));
    const totals = computeServiceOrderTotals(orderItems, {
      discountValue: current.discountValue,
    });

    const created = await this.prisma.withTenant(tenantId, async (tx) => {
      await assertTenantLink(
        (args) => tx.user.findFirst(args),
        tenantId,
        'assignedToId',
        dto.assignedToId,
      );
      await assertTenantLink(
        (args) => tx.calendarEvent.findFirst(args),
        tenantId,
        'calendarEventId',
        dto.calendarEventId,
      );
      const number = await nextDocumentNumber(
        tx,
        tenantId,
        DocumentSequenceKind.SERVICE_ORDER,
        'OS',
      );
      const order = await tx.serviceOrder.create({
        data: {
          tenantId,
          number,
          proposalId: current.id,
          leadId: current.leadId,
          companyId: current.companyId,
          contactId: current.contactId,
          clientPostalCode: current.clientPostalCode,
          clientAddressLine: current.clientAddressLine,
          clientAddressNumber: current.clientAddressNumber,
          clientAddressComplement: current.clientAddressComplement,
          clientNeighborhood: current.clientNeighborhood,
          clientCity: current.clientCity,
          clientState: current.clientState,
          calendarEventId: dto.calendarEventId,
          assignedToId: dto.assignedToId,
          title: current.title,
          status: dto.scheduledFor ? 'SCHEDULED' : 'OPEN',
          problem: current.objective ?? current.scope,
          laborTotal: totals.laborTotal,
          materialsTotal: totals.materialsTotal,
          travelValue: totals.travelValue,
          subtotal: totals.subtotal,
          discountValue: totals.discountValue,
          totalValue: totals.totalValue,
          approvedTotalValue: current.totalValue,
          totalCost: totals.totalCost,
          warrantyTerms: current.warrantyTerms,
          scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : undefined,
          createdById: actor.sub,
          updatedById: actor.sub,
          items: {
            create: orderItems.map((item, index) => ({
              tenant: { connect: { id: tenantId } },
              kind: item.kind,
              description: item.description,
              quantity: item.quantity,
              unitValue: item.unitValue,
              unitCost: item.unitCost,
              totalValue: totals.lineTotals[index],
              sortOrder: index,
            })),
          },
        },
        include: SERVICE_ORDER_INCLUDE,
      });
      await auditDocumentEvent(tx, tenantId, actor.sub, 'ServiceOrder', order.id, 'created', {
        number,
        proposalId: current.id,
        approvedTotalValue: current.totalValue.toString(),
      });
      return order;
    });
    return presentServiceOrder(created, actor);
  }

  /** PDF do cliente (layout v2), sem custo/margem para qualquer papel. */
  async getPdf(
    tenantId: string,
    actor: Actor,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const proposal = await this.getOrThrow(tenantId, id);
    const presented = presentProposal(proposal, null);
    return {
      buffer: buildProposalPdf(presented),
      filename: `${proposal.number ?? 'proposta'}.pdf`,
    };
  }

  // ─── Cliente (link público com token) ─────────────────────────────────────

  async publicView(tenantSlug: string, token: string): Promise<Record<string, unknown>> {
    const tenant = await this.resolveTenant(tenantSlug);
    const proposal = await this.prisma.withTenant(tenant.id, (tx) =>
      this.findByToken(tx, tenant.id, token),
    );
    return { ...presentProposal(proposal, null), tenantName: tenant.name };
  }

  async publicPdf(
    tenantSlug: string,
    token: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const tenant = await this.resolveTenant(tenantSlug);
    const proposal = await this.prisma.withTenant(tenant.id, (tx) =>
      this.findByToken(tx, tenant.id, token),
    );
    return {
      buffer: buildProposalPdf(presentProposal(proposal, null)),
      filename: `${proposal.number ?? 'proposta'}.pdf`,
    };
  }

  async publicAccept(
    tenantSlug: string,
    dto: PublicProposalAcceptDto,
  ): Promise<Record<string, unknown>> {
    const tenant = await this.resolveTenant(tenantSlug);
    const updated = await this.prisma.withTenant(tenant.id, async (tx) => {
      const proposal = await this.findByToken(tx, tenant.id, dto.token);
      const optionalIds = new Set(dto.acceptedOptionalItemIds ?? []);
      const optionalItems = proposal.items.filter(
        (item) => item.kind === ProposalItemKind.OPTIONAL,
      );
      for (const optionalId of optionalIds) {
        if (!optionalItems.some((item) => item.id === optionalId)) {
          throw new BadRequestException('Item opcional não pertence a esta proposta');
        }
      }
      const totals = computeProposalTotals(
        proposal.items.map((item) => ({
          kind: item.kind,
          quantity: item.quantity,
          unitValue: item.unitValue,
          unitCost: item.unitCost,
          optionalAccepted:
            item.kind === ProposalItemKind.OPTIONAL ? optionalIds.has(item.id) : undefined,
        })),
        proposal.discountValue,
      );
      for (const item of optionalItems) {
        await tx.proposalItem.update({
          where: { id: item.id },
          data: { optionalAccepted: optionalIds.has(item.id) },
        });
      }
      // Aceite é reivindicado por update condicional (status+token):
      // clique duplo/corrida aceita uma vez só, com uma auditoria.
      const claimed = await tx.proposal.updateMany({
        where: {
          id: proposal.id,
          tenantId: tenant.id,
          status: ProposalStatus.SENT,
          acceptanceTokenHash: proposal.acceptanceTokenHash,
        },
        data: {
          status: ProposalStatus.ACCEPTED,
          acceptedAt: new Date(),
          acceptedByName: dto.acceptedByName,
          acceptedByDocument: dto.acceptedByDocument,
          optionalsTotal: totals.optionalsTotal,
          totalValue: totals.totalValue,
          totalCost: totals.totalCost,
          acceptanceTokenHash: null,
          acceptanceTokenExpiresAt: null,
        },
      });
      if (claimed.count === 0) {
        throw new NotFoundException('Link de aceite inválido ou já utilizado');
      }
      const accepted = await tx.proposal.findFirstOrThrow({
        where: { id: proposal.id, tenantId: tenant.id },
        include: ITEMS_INCLUDE,
      });
      await auditDocumentEvent(tx, tenant.id, null, 'Proposal', proposal.id, 'accepted_by_client', {
        acceptedByName: dto.acceptedByName,
        acceptedOptionalItemIds: [...optionalIds],
        totalValue: totals.totalValue.toString(),
      });
      return accepted;
    });
    return { ...presentProposal(updated, null), tenantName: tenant.name };
  }

  async publicReject(
    tenantSlug: string,
    dto: PublicProposalRejectDto,
  ): Promise<Record<string, unknown>> {
    const tenant = await this.resolveTenant(tenantSlug);
    const updated = await this.prisma.withTenant(tenant.id, async (tx) => {
      const proposal = await this.findByToken(tx, tenant.id, dto.token);
      const claimed = await tx.proposal.updateMany({
        where: {
          id: proposal.id,
          tenantId: tenant.id,
          status: ProposalStatus.SENT,
          acceptanceTokenHash: proposal.acceptanceTokenHash,
        },
        data: {
          status: ProposalStatus.REJECTED,
          rejectedAt: new Date(),
          rejectionReason: dto.reason,
          acceptanceTokenHash: null,
          acceptanceTokenExpiresAt: null,
        },
      });
      if (claimed.count === 0) {
        throw new NotFoundException('Link de aceite inválido ou já utilizado');
      }
      const rejected = await tx.proposal.findFirstOrThrow({
        where: { id: proposal.id, tenantId: tenant.id },
        include: ITEMS_INCLUDE,
      });
      await auditDocumentEvent(tx, tenant.id, null, 'Proposal', proposal.id, 'rejected_by_client', {
        reason: dto.reason ?? null,
      });
      return rejected;
    });
    return { ...presentProposal(updated, null), tenantName: tenant.name };
  }

  // ─── Internos ─────────────────────────────────────────────────────────────

  private async getOrThrow(tenantId: string, id: string): Promise<ProposalWithItems> {
    const proposal = await this.prisma.proposal.findFirst({
      where: { id, tenantId },
      include: ITEMS_INCLUDE,
    });
    if (!proposal) throw new NotFoundException('Proposta não encontrada');
    return proposal;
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
  ): Promise<ProposalWithItems> {
    const proposal = await tx.proposal.findFirst({
      where: { tenantId, acceptanceTokenHash: hashAcceptanceToken(token) },
      include: ITEMS_INCLUDE,
    });
    if (!proposal || proposal.status !== ProposalStatus.SENT) {
      throw new NotFoundException('Link de aceite inválido ou já utilizado');
    }
    if (
      proposal.acceptanceTokenExpiresAt &&
      proposal.acceptanceTokenExpiresAt.getTime() < Date.now()
    ) {
      throw new BadRequestException('Link de aceite expirado; peça um novo link à Inova TI');
    }
    if (proposal.validUntil && proposal.validUntil.getTime() < Date.now()) {
      throw new BadRequestException('Proposta vencida; peça uma nova proposta à Inova TI');
    }
    return proposal;
  }

  private async assertLinks(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dto: {
      leadId?: string;
      contactId?: string;
      companyId?: string;
      opportunityId?: string;
    },
  ): Promise<void> {
    await assertTenantLink((args) => tx.lead.findFirst(args), tenantId, 'leadId', dto.leadId);
    await assertTenantLink(
      (args) => tx.contact.findFirst(args),
      tenantId,
      'contactId',
      dto.contactId,
    );
    await assertTenantLink(
      (args) => tx.company.findFirst(args),
      tenantId,
      'companyId',
      dto.companyId,
    );
    await assertTenantLink(
      (args) => tx.opportunity.findFirst(args),
      tenantId,
      'opportunityId',
      dto.opportunityId,
    );
  }

  private async assertItemLinks(
    tx: Prisma.TransactionClient,
    tenantId: string,
    items: ProposalItemDto[],
  ): Promise<void> {
    for (const item of items) {
      await assertTenantLink(
        (args) => tx.product.findFirst(args),
        tenantId,
        'productId',
        item.productId,
      );
      await assertTenantLink(
        (args) => tx.service.findFirst(args),
        tenantId,
        'serviceId',
        item.serviceId,
      );
    }
  }

  private itemRows(
    tenantId: string,
    items: ProposalItemDto[],
    lineTotals: Prisma.Decimal[],
  ): Prisma.ProposalItemCreateWithoutProposalInput[] {
    return items.map((item, index) => ({
      tenant: { connect: { id: tenantId } },
      kind: item.kind,
      description: item.description,
      quantity: item.quantity ?? 1,
      unitValue: money(item.unitValue),
      unitCost: item.unitCost === undefined ? null : money(item.unitCost),
      totalValue: lineTotals[index],
      product: item.productId ? { connect: { id: item.productId } } : undefined,
      service: item.serviceId ? { connect: { id: item.serviceId } } : undefined,
      sortOrder: index,
    }));
  }
}
