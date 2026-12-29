import { GoneException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Payment, PaymentStatus, Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePaymentDto, UpdatePaymentDto } from './dto/payment.dto';
import {
  assertCurrentActorRole,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

export interface BillingAttempt {
  actorId?: string;
  idempotencyKey?: string;
}

@Injectable()
export class BillingService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  findAll(tenantId: string): Promise<Payment[]> {
    return this.prisma.payment.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } });
  }

  async findOne(tenantId: string, id: string): Promise<Payment> {
    const payment = await this.prisma.payment.findFirst({ where: { id, tenantId } });
    if (!payment) throw new NotFoundException(`Payment ${id} not found`);
    return payment;
  }

  async create(
    tenantId: string,
    dto: CreatePaymentDto,
    attempt: BillingAttempt = {},
  ): Promise<Payment> {
    return (await this.createIdempotent(tenantId, dto, attempt)).result;
  }

  /**
   * Pagamento avulso (spec 061 fatia 1, classe C): chave por tentativa;
   * fatura precisa pertencer ao tenant (antes só a FK segurava, e um
   * invoiceId de outro tenant anexava pagamento cruzado).
   */
  async createIdempotent(
    tenantId: string,
    dto: CreatePaymentDto,
    attempt: BillingAttempt = {},
  ): Promise<IdempotentResult<Payment>> {
    return this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'billing.payment.create',
      key: attempt.idempotencyKey,
      fingerprintPayload: { dto },
      execute: async (tx) => {
        const invoice = await tx.invoice.findFirst({
          where: { id: dto.invoiceId, tenantId },
          select: { id: true },
        });
        if (!invoice) throw new NotFoundException(`Invoice ${dto.invoiceId} not found`);
        const payment = await tx.payment.create({
          data: {
            tenantId,
            invoiceId: dto.invoiceId,
            amount: new Prisma.Decimal(dto.amount),
            method: dto.method,
            reference: dto.reference,
          },
        });
        return {
          result: payment,
          status: 201,
          resourceType: 'payment',
          resourceId: payment.id,
        };
      },
      authorizeReplay: async (tx) => {
        if (attempt.actorId) {
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [UserRole.ADMIN]);
        }
      },
      replay: async (tx, record) => {
        const payment = record.resource_id
          ? await tx.payment.findFirst({ where: { id: record.resource_id, tenantId } })
          : null;
        if (!payment) throw new GoneException('Pagamento não existe mais');
        return payment;
      },
    });
  }

  async update(tenantId: string, id: string, dto: UpdatePaymentDto): Promise<Payment> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.payment.updateMany({
      where: { id, tenantId },
      data: {
        status: dto.status,
        paidAt: dto.status === PaymentStatus.COMPLETED ? new Date() : undefined,
      },
    });
    if (result.count === 0) throw new NotFoundException(`Payment ${id} not found`);
    return this.findOne(tenantId, id);
  }
}
