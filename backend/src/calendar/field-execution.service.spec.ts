import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { FieldExecutionService } from './field-execution.service';
import {
  FakeIdempotencyRecord,
  fakeIdempotencyRaw,
} from '../common/testing/fake-idempotency-records';

/**
 * Spec 038 etapa 1 — matriz de acesso negado (§11) e regras de campo,
 * chamando o serviço que a API expõe (regra só no backend).
 * Fake em memória dos delegates Prisma usados via withTenant.
 */

type Row = Record<string, unknown>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Row;
      if ('in' in c) return (c.in as unknown[]).includes(value);
      if ('not' in c) return value !== c.not;
      if ('lt' in c) return (value as Date) < (c.lt as Date);
      if ('gt' in c) return (value as Date) > (c.gt as Date);
      if ('gte' in c) return (value as Date) >= (c.gte as Date);
      if ('lte' in c) return (value as Date) <= (c.lte as Date);
      return true;
    }
    return value === cond;
  });
}

function delegate(rows: Row[], prefix: string) {
  let seq = 0;
  return {
    rows,
    findFirst: jest.fn(
      async ({ where }: { where?: Row } = {}) => rows.find((r) => matches(r, where)) ?? null,
    ),
    findMany: jest.fn(async ({ where }: { where?: Row } = {}) =>
      rows.filter((r) => matches(r, where)),
    ),
    create: jest.fn(async ({ data }: { data: Row }) => {
      const row = {
        id: `${prefix}-${++seq}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      rows.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = rows.find((r) => matches(r, where));
      if (!row) throw new Error('registro não encontrado no fake');
      Object.assign(row, data, { updatedAt: new Date() });
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }: { where?: Row; data: Row }) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  };
}

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';

function setup() {
  const users: Row[] = [
    { id: 'admin-1', tenantId: TENANT, role: 'ADMIN', name: 'Carlos', isActive: true },
    { id: 'manager-1', tenantId: TENANT, role: 'MANAGER', name: 'Gestora', isActive: true },
    { id: 'tech-1', tenantId: TENANT, role: 'SUPPORT', name: 'Carlos', isActive: true },
    { id: 'tech-2', tenantId: TENANT, role: 'SUPPORT', name: 'Nicolas Henrique', isActive: true },
    { id: 'sales-1', tenantId: TENANT, role: 'SALES', name: 'Vendas', isActive: true },
    { id: 'viewer-1', tenantId: TENANT, role: 'VIEWER', name: 'Leitura', isActive: true },
    { id: 'tech-off', tenantId: TENANT, role: 'SUPPORT', name: 'Desativado', isActive: false },
    { id: 'tech-b', tenantId: OTHER_TENANT, role: 'SUPPORT', name: 'Outro tenant', isActive: true },
  ];
  const events: Row[] = [
    {
      id: 'ev-1',
      tenantId: TENANT,
      title: 'Instalação de câmeras',
      status: 'CONFIRMED',
      serviceType: 'INSTALLATION',
      address: 'Rua Exemplo, 100',
      notes: 'nota interna',
      assignedToId: 'tech-1',
      startsAt: new Date('2026-12-28T12:00:00Z'),
      endsAt: new Date('2026-12-28T13:00:00Z'),
    },
    {
      id: 'ev-2',
      tenantId: TENANT,
      title: 'Visita do outro técnico',
      status: 'CONFIRMED',
      serviceType: 'TECHNICAL_VISIT',
      address: 'Rua Outra, 200',
      assignedToId: 'tech-2',
      startsAt: new Date('2026-12-28T14:00:00Z'),
      endsAt: new Date('2026-12-28T15:00:00Z'),
    },
    {
      id: 'ev-b',
      tenantId: OTHER_TENANT,
      title: 'Atendimento de outro tenant',
      status: 'CONFIRMED',
      assignedToId: 'tech-b',
      startsAt: new Date('2026-12-28T12:00:00Z'),
      endsAt: new Date('2026-12-28T13:00:00Z'),
    },
  ];
  const tx = {
    user: delegate(users, 'user'),
    calendarEvent: delegate(events, 'ev'),
    tenant: delegate(
      [
        { id: TENANT, slug: 'inova', name: 'Inova TI', status: 'ACTIVE' },
        { id: OTHER_TENANT, slug: 'outra', name: 'Outra', status: 'ACTIVE' },
      ],
      'tenant',
    ),
    fieldExecution: delegate([], 'exec'),
    fieldChecklistItem: delegate([], 'chk'),
    fieldPhoto: delegate([], 'photo'),
    fieldSyncOperation: delegate([], 'sync'),
    fieldClientLink: delegate([], 'link'),
    auditLog: delegate([], 'audit'),
    idempotencyRecords: [] as FakeIdempotencyRecord[],
    ...fakeIdempotencyRaw([]),
  };
  // O raw precisa enxergar o mesmo array exposto no tx.
  Object.assign(tx, fakeIdempotencyRaw(tx.idempotencyRecords));
  const prisma = {
    withTenant: jest.fn((_tenantId: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    tenant: tx.tenant,
  };
  const service = new FieldExecutionService(prisma as never);
  const actor = (sub: string, role: string) => ({
    sub,
    email: `${sub}@exemplo.local`,
    tenantId: TENANT,
    role: role as never,
  });
  return { service, tx, prisma, actor, events };
}

describe('FieldExecutionService — acesso negado (spec 038 §11)', () => {
  it('1. SUPPORT não lê nem opera atendimento de outro técnico; lista só os próprios', async () => {
    const { service, actor } = setup();
    await expect(service.getExecution(TENANT, actor('tech-1', 'SUPPORT'), 'ev-2')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-2', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
    const mine = await service.listFieldAppointments(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      '2026-12-28T00:00:00Z',
      '2026-12-29T00:00:00Z',
    );
    expect(mine.map((e) => e.id)).toEqual(['ev-1']);
  });

  it('3/4. VIEWER não escreve; SALES não conclui nem vê execução/foto/assinatura', async () => {
    const { service, actor } = setup();
    await expect(
      service.transition(TENANT, actor('viewer-1', 'VIEWER'), 'ev-1', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.addPhoto(TENANT, actor('viewer-1', 'VIEWER'), 'ev-1', {
        kind: 'BEFORE',
        storageKey: `${TENANT}/field/ev-1/antes.jpg`,
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.getExecution(TENANT, actor('sales-1', 'SALES'), 'ev-1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.transition(TENANT, actor('sales-1', 'SALES'), 'ev-1', { to: 'COMPLETED' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('VIEWER lê resumo sem foto/assinatura; MANAGER acompanha mas não executa em campo', async () => {
    const { service, actor } = setup();
    await service.setSignature(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      signatureName: 'Cliente Exemplo',
      signatureStorageKey: `${TENANT}/field/ev-1/assinatura.png`,
    });
    const seen = await service.getExecution(TENANT, actor('viewer-1', 'VIEWER'), 'ev-1');
    expect(seen.execution).not.toHaveProperty('signatureStorageKey');
    expect(seen.photos).toEqual([]);
    const managerSeen = await service.getExecution(TENANT, actor('manager-1', 'MANAGER'), 'ev-1');
    expect(managerSeen.execution?.signatureName).toBe('Cliente Exemplo');
    await expect(
      service.transition(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('6. outro tenant não lê nem escreve (evento invisível no tenant do ator)', async () => {
    const { service, actor } = setup();
    await expect(service.getExecution(TENANT, actor('admin-1', 'ADMIN'), 'ev-b')).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      service.transition(OTHER_TENANT, actor('tech-1', 'SUPPORT'), 'ev-b', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('8. ator sem usuário real do tenant (token de integração/desativado) é negado', async () => {
    const { service, actor } = setup();
    await expect(
      service.transition(TENANT, actor('api-token', 'SUPER_ADMIN'), 'ev-1', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.transition(TENANT, actor('tech-off', 'SUPPORT'), 'ev-1', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
    // papel do JWT não vale se o banco diz outro: sales-1 fingindo ADMIN
    await expect(
      service.transition(TENANT, actor('sales-1', 'ADMIN'), 'ev-1', { to: 'EN_ROUTE' }),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('FieldExecutionService — transições e conclusão', () => {
  it('fluxo a caminho → em atendimento grava marcos e status', async () => {
    const { service, actor, events } = setup();
    const enRoute = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      to: 'EN_ROUTE',
    });
    expect(enRoute.event.status).toBe('EN_ROUTE');
    expect(enRoute.execution.enRouteAt).toBeInstanceOf(Date);
    const started = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      to: 'IN_PROGRESS',
    });
    expect(started.execution.arrivedAt).toBeInstanceOf(Date);
    expect(events[0].status).toBe('IN_PROGRESS');
  });

  it('9. transição inválida é recusada sem gravar', async () => {
    const { service, actor, events } = setup();
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', { to: 'REQUESTED' }),
    ).rejects.toThrow(BadRequestException);
    expect(events[0].status).toBe('CONFIRMED');
  });

  it('concluir exige checklist obrigatório completo e assinatura ou justificativa', async () => {
    const { service, actor } = setup();
    await service.defineChecklist(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', {
      items: [
        { label: 'Testar imagem das câmeras', required: true },
        { label: 'Foto do rack', required: false },
      ],
    });
    await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', { to: 'IN_PROGRESS' });
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
        to: 'COMPLETED',
        signatureName: 'Cliente Exemplo',
        signatureStorageKey: `${TENANT}/field/ev-1/assinatura.png`,
      }),
    ).rejects.toThrow(BadRequestException);
    const detail = await service.getExecution(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1');
    const required = detail.checklist.find((i) => i.required)!;
    await service.markChecklistItem(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', required.id, {
      done: true,
    });
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', { to: 'COMPLETED' }),
    ).rejects.toThrow(BadRequestException);
    const done = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      to: 'COMPLETED',
      signatureWaivedReason: 'Cliente ausente; portaria acompanhou o serviço',
      notes: 'Serviço concluído',
      materials: '2 conectores RJ45',
    });
    expect(done.event.status).toBe('COMPLETED');
    expect(done.execution.completedAt).toBeInstanceOf(Date);
  });

  it('não realizado exige motivo e grava NOT_DONE', async () => {
    const { service, actor } = setup();
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', { to: 'NOT_DONE' }),
    ).rejects.toThrow(BadRequestException);
    const result = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      to: 'NOT_DONE',
      reason: 'Cliente não estava no local',
    });
    expect(result.event.status).toBe('NOT_DONE');
    expect(result.execution.notDoneReason).toContain('não estava');
  });

  it('10. reenvio idempotente não duplica; mesma chave com outro payload conflita', async () => {
    const { service, actor, tx } = setup();
    const dto = { to: 'EN_ROUTE' as const, idempotencyKey: 'acao-offline-1' };
    const first = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', dto);
    const replay = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', dto);
    expect(replay.event.status).toBe(first.event.status);
    expect(tx.fieldSyncOperation.rows).toHaveLength(1);
    expect(tx.auditLog.rows).toHaveLength(1);
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
        to: 'IN_PROGRESS',
        idempotencyKey: 'acao-offline-1',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('foto exige chave de storage do próprio tenant/atendimento', async () => {
    const { service, actor } = setup();
    await expect(
      service.addPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
        kind: 'BEFORE',
        storageKey: `${OTHER_TENANT}/field/ev-b/antes.jpg`,
      }),
    ).rejects.toThrow(BadRequestException);
    const photo = await service.addPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      kind: 'BEFORE',
      storageKey: `${TENANT}/field/ev-1/antes.jpg`,
      caption: 'Antes',
    });
    expect(photo.kind).toBe('BEFORE');
  });
});

describe('FieldExecutionService — link do cliente', () => {
  it('7. link válido vê só o próprio atendimento; expirado/revogado/inválido negado sem vazar', async () => {
    const { service, actor, tx } = setup();
    const created = await service.createClientLink(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', {
      expiresInHours: 48,
    });
    expect(created.token).toMatch(/^inova\./);
    // só o hash fica gravado
    expect(JSON.stringify(tx.fieldClientLink.rows)).not.toContain((created.token as string).split('.')[1]);
    const view = await service.publicClientView(created.token as string);
    expect(view.status).toBe('CONFIRMED');
    expect(view.technicianName).toBe('Carlos');
    expect(view).not.toHaveProperty('notes');

    await service.revokeClientLinks(TENANT, actor('manager-1', 'MANAGER'), 'ev-1');
    await expect(service.publicClientView(created.token as string)).rejects.toThrow(NotFoundException);
    await expect(service.publicClientView('inova.token-invalido')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.publicClientView('sem-formato')).rejects.toThrow(NotFoundException);

    const expiring = await service.createClientLink(TENANT, actor('admin-1', 'ADMIN'), 'ev-1', {});
    (tx.fieldClientLink.rows.at(-1) as Row).expiresAt = new Date(Date.now() - 1000);
    await expect(service.publicClientView(expiring.token as string)).rejects.toThrow(NotFoundException);
  });

  it('SUPPORT não cria link do cliente; gestor cria', async () => {
    const { service, actor } = setup();
    await expect(
      service.createClientLink(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {}),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('FieldExecutionService — um link de acompanhamento ativo (spec 049)', () => {
  it('gerar link novo revoga o anterior do mesmo atendimento', async () => {
    const { service, actor } = setup();
    const first = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      {},
    );
    expect((await service.publicClientView(first.token as string)).status).toBe('CONFIRMED');
    const second = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      {},
    );
    await expect(service.publicClientView(first.token as string)).rejects.toThrow(NotFoundException);
    expect((await service.publicClientView(second.token as string)).status).toBe('CONFIRMED');
  });
});

describe('FieldExecutionService — link do cliente idempotente (spec 061 fatia 5)', () => {
  const KEY = '11111111-2222-4333-8444-555555555555';
  const KEY2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('retry com a mesma chave não cria nem revoga link; replay sem token cru', async () => {
    const { service, actor, tx } = setup();
    const attempt = { actorId: 'manager-1', idempotencyKey: KEY };
    const first = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      { expiresInHours: 48 },
      attempt,
    );
    expect(first.token).toMatch(/^inova\./);
    expect(first.idempotencyReplayed).toBe(false);

    const replay = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      { expiresInHours: 48 },
      attempt,
    );
    expect(replay.idempotencyReplayed).toBe(true);
    expect(replay.token).toBeNull();
    expect(tx.fieldClientLink.rows).toHaveLength(1);
    // Link da primeira tentativa segue válido.
    expect((await service.publicClientView(first.token as string)).status).toBe('CONFIRMED');
    expect(JSON.stringify(tx.idempotencyRecords)).not.toContain(
      (first.token as string).split('.')[1],
    );
  });

  it('chave nova gera link novo e revoga o anterior; mesma chave com outra validade é 422', async () => {
    const { service, actor, tx } = setup();
    const first = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      { expiresInHours: 48 },
      { actorId: 'manager-1', idempotencyKey: KEY },
    );
    await expect(
      service.createClientLink(
        TENANT,
        actor('manager-1', 'MANAGER'),
        'ev-1',
        { expiresInHours: 24 },
        { actorId: 'manager-1', idempotencyKey: KEY },
      ),
    ).rejects.toMatchObject({ status: 422 });
    const second = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      { expiresInHours: 48 },
      { actorId: 'manager-1', idempotencyKey: KEY2 },
    );
    expect(second.token).toBeTruthy();
    expect(tx.fieldClientLink.rows).toHaveLength(2);
    await expect(service.publicClientView(first.token as string)).rejects.toThrow(
      NotFoundException,
    );
    expect((await service.publicClientView(second.token as string)).status).toBe('CONFIRMED');
  });

  it('replay após revogação não recria link; replay após rebaixamento é negado', async () => {
    const { service, actor, tx } = setup();
    const attempt = { actorId: 'manager-1', idempotencyKey: KEY };
    await service.createClientLink(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', {}, attempt);
    await service.revokeClientLinks(TENANT, actor('manager-1', 'MANAGER'), 'ev-1');
    const replay = await service.createClientLink(
      TENANT,
      actor('manager-1', 'MANAGER'),
      'ev-1',
      {},
      attempt,
    );
    expect(replay.token).toBeNull();
    expect(tx.fieldClientLink.rows).toHaveLength(1);
    expect(tx.fieldClientLink.rows[0].revokedAt).toBeTruthy();

    const manager = tx.user.rows.find((u) => u.id === 'manager-1') as Row;
    manager.role = 'SUPPORT';
    await expect(
      service.createClientLink(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', {}, attempt),
    ).rejects.toThrow(ForbiddenException);
  });
});
