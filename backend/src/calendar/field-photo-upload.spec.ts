import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FieldExecutionService } from './field-execution.service';

/**
 * Spec 038 (foto-assinatura.md) — upload de foto de campo e assinatura
 * desenhada: validação real de bytes/tamanho/tipo, autorização por papel e
 * dono do atendimento, isolamento de tenant e storage sem expor caminho.
 * Regra só no backend; estes testes chamam o serviço que a API expõe.
 */

type Row = Record<string, unknown>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) return true;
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
    count: jest.fn(
      async ({ where }: { where?: Row } = {}) => rows.filter((r) => matches(r, where)).length,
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

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
]);
const NOT_IMAGE = Buffer.from('isto nao e uma imagem', 'utf8');

function file(buffer: Buffer, mimetype: string) {
  return { buffer, mimetype, size: buffer.length };
}

function setup() {
  const users: Row[] = [
    { id: 'admin-1', tenantId: TENANT, role: 'ADMIN', name: 'Carlos', isActive: true },
    { id: 'manager-1', tenantId: TENANT, role: 'MANAGER', name: 'Gestora', isActive: true },
    { id: 'tech-1', tenantId: TENANT, role: 'SUPPORT', name: 'Carlos', isActive: true },
    { id: 'tech-2', tenantId: TENANT, role: 'SUPPORT', name: 'Nicolas Henrique', isActive: true },
    { id: 'sales-1', tenantId: TENANT, role: 'SALES', name: 'Vendas', isActive: true },
    { id: 'viewer-1', tenantId: TENANT, role: 'VIEWER', name: 'Leitura', isActive: true },
    { id: 'tech-b', tenantId: OTHER_TENANT, role: 'SUPPORT', name: 'Outro tenant', isActive: true },
  ];
  const events: Row[] = [
    {
      id: 'ev-1',
      tenantId: TENANT,
      title: 'Instalação de câmeras',
      status: 'IN_PROGRESS',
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
  };
  const prisma = {
    withTenant: jest.fn((_tenantId: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    tenant: tx.tenant,
  };
  const objects = new Map<string, { buffer: Buffer; contentType: string }>();
  const storage = {
    putObject: jest.fn(async (key: string, buffer: Buffer, contentType: string) => {
      objects.set(key, { buffer, contentType });
    }),
    getObjectBuffer: jest.fn(async (key: string) => {
      const found = objects.get(key);
      if (!found) throw new Error('objeto não encontrado');
      return found.buffer;
    }),
  };
  const service = new FieldExecutionService(prisma as never, storage as never);
  const actor = (sub: string, role: string) => ({
    sub,
    email: `${sub}@exemplo.local`,
    tenantId: TENANT,
    role: role as never,
  });
  return { service, tx, storage, objects, actor };
}

describe('upload de foto de campo (spec 038 foto/assinatura)', () => {
  it('técnico dono sobe JPEG válido: grava no storage do tenant, registra, audita e não expõe a chave', async () => {
    const { service, actor, tx, objects } = setup();
    const photo = await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      {
        kind: 'BEFORE',
        caption: 'Antes',
      },
    );
    expect(photo.kind).toBe('BEFORE');
    expect(photo).not.toHaveProperty('storageKey');
    expect(photo.downloadPath).toBe(`/calendar/events/ev-1/field/photos/${photo.id}`);
    expect(tx.fieldPhoto.rows).toHaveLength(1);
    const [key] = [...objects.keys()];
    expect(key).toMatch(new RegExp(`^${TENANT}/field/ev-1/photos/[a-f0-9-]{36}\\.jpg$`));
    expect(tx.auditLog.rows).toHaveLength(1);
    expect(JSON.stringify(photo)).not.toContain(key);
  });

  it('aceita PNG e WebP pelos bytes reais', async () => {
    const { service, actor } = setup();
    const png = await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      {
        kind: 'DURING',
      },
    );
    const webp = await service.uploadPhoto(
      TENANT,
      actor('admin-1', 'ADMIN'),
      'ev-1',
      file(WEBP, 'image/webp'),
      {
        kind: 'AFTER',
      },
    );
    expect(png.kind).toBe('DURING');
    expect(webp.kind).toBe('AFTER');
  });

  it('recusa bytes que não são imagem, MIME divergente, kind inválido e foto maior que 8 MB sem gravar', async () => {
    const { service, actor, tx, objects } = setup();
    await expect(
      service.uploadPhoto(
        TENANT,
        actor('tech-1', 'SUPPORT'),
        'ev-1',
        file(NOT_IMAGE, 'image/jpeg'),
        {
          kind: 'BEFORE',
        },
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(PNG, 'image/jpeg'), {
        kind: 'BEFORE',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(JPEG, 'image/jpeg'), {
        kind: 'MEIO' as never,
      }),
    ).rejects.toThrow(BadRequestException);
    const big = Buffer.concat([JPEG, Buffer.alloc(8 * 1024 * 1024)]);
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(big, 'image/jpeg'), {
        kind: 'BEFORE',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', undefined, {
        kind: 'BEFORE',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.fieldPhoto.rows).toHaveLength(0);
    expect(objects.size).toBe(0);
  });

  it('limite de 50 fotos por atendimento', async () => {
    const { service, actor, tx } = setup();
    for (let i = 0; i < 50; i++) {
      tx.fieldPhoto.rows.push({
        id: `photo-x${i}`,
        tenantId: TENANT,
        executionId: 'exec-1',
        kind: 'BEFORE',
        storageKey: `${TENANT}/field/ev-1/photos/${i}.jpg`,
      });
    }
    tx.fieldExecution.rows.push({
      id: 'exec-1',
      tenantId: TENANT,
      calendarEventId: 'ev-1',
      technicianId: 'tech-1',
    });
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(JPEG, 'image/jpeg'), {
        kind: 'AFTER',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('MANAGER, SALES e VIEWER não fazem upload; SUPPORT de outro atendimento também não', async () => {
    const { service, actor, tx } = setup();
    for (const [sub, role] of [
      ['manager-1', 'MANAGER'],
      ['sales-1', 'SALES'],
      ['viewer-1', 'VIEWER'],
    ] as const) {
      await expect(
        service.uploadPhoto(TENANT, actor(sub, role), 'ev-1', file(JPEG, 'image/jpeg'), {
          kind: 'BEFORE',
        }),
      ).rejects.toThrow(ForbiddenException);
    }
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-2', file(JPEG, 'image/jpeg'), {
        kind: 'BEFORE',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(tx.fieldPhoto.rows).toHaveLength(0);
  });

  it('download: dono e gestor baixam; VIEWER/SALES/outro técnico negados; outro tenant e foto alheia 404', async () => {
    const { service, actor } = setup();
    const photo = await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      {
        kind: 'AFTER',
      },
    );
    const own = await service.getPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', photo.id);
    expect(own.contentType).toBe('image/jpeg');
    expect(own.buffer.equals(JPEG)).toBe(true);
    const manager = await service.getPhoto(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', photo.id);
    expect(manager.buffer.equals(JPEG)).toBe(true);
    for (const [sub, role] of [
      ['viewer-1', 'VIEWER'],
      ['sales-1', 'SALES'],
      ['tech-2', 'SUPPORT'],
    ] as const) {
      await expect(service.getPhoto(TENANT, actor(sub, role), 'ev-1', photo.id)).rejects.toThrow(
        ForbiddenException,
      );
    }
    await expect(
      service.getPhoto(OTHER_TENANT, actor('tech-b', 'SUPPORT'), 'ev-1', photo.id),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.getPhoto(TENANT, actor('admin-1', 'ADMIN'), 'ev-2', photo.id),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('assinatura desenhada (spec 038 foto/assinatura)', () => {
  it('técnico dono salva PNG + nome; detalhe mostra hasSignature sem chave; concluir libera', async () => {
    const { service, actor, objects } = setup();
    const saved = await service.uploadSignature(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      { signatureName: 'Cliente Exemplo' },
    );
    expect(saved.signatureName).toBe('Cliente Exemplo');
    expect(saved).not.toHaveProperty('signatureStorageKey');
    expect(saved.hasSignature).toBe(true);
    const [key] = [...objects.keys()];
    expect(key).toMatch(new RegExp(`^${TENANT}/field/ev-1/signature/[a-f0-9-]{36}\\.png$`));

    const detail = await service.getExecution(TENANT, actor('manager-1', 'MANAGER'), 'ev-1');
    expect(detail.execution?.hasSignature).toBe(true);
    expect(detail.execution).not.toHaveProperty('signatureStorageKey');

    const done = await service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
      to: 'COMPLETED',
    });
    expect(done.event.status).toBe('COMPLETED');
  });

  it('nome sem desenho não conclui; desenho sem nome, não-PNG e >2 MB são recusados', async () => {
    const { service, actor, objects } = setup();
    await expect(
      service.uploadSignature(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(PNG, 'image/png'), {
        signatureName: '  ',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uploadSignature(
        TENANT,
        actor('tech-1', 'SUPPORT'),
        'ev-1',
        file(JPEG, 'image/jpeg'),
        {
          signatureName: 'Cliente Exemplo',
        },
      ),
    ).rejects.toThrow(BadRequestException);
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    await expect(
      service.uploadSignature(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(big, 'image/png'), {
        signatureName: 'Cliente Exemplo',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(objects.size).toBe(0);
    // Só o nome (sem desenho) não basta para concluir.
    await expect(
      service.transition(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', {
        to: 'COMPLETED',
        signatureName: 'Cliente Exemplo',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('MANAGER/SALES/VIEWER não assinam nem veem a assinatura; outro técnico também não', async () => {
    const { service, actor } = setup();
    await service.uploadSignature(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      {
        signatureName: 'Cliente Exemplo',
      },
    );
    for (const [sub, role] of [
      ['manager-1', 'MANAGER'],
      ['sales-1', 'SALES'],
      ['viewer-1', 'VIEWER'],
      ['tech-2', 'SUPPORT'],
    ] as const) {
      await expect(
        service.uploadSignature(TENANT, actor(sub, role), 'ev-1', file(PNG, 'image/png'), {
          signatureName: 'Outro',
        }),
      ).rejects.toThrow(ForbiddenException);
    }
    const seen = await service.getSignature(TENANT, actor('manager-1', 'MANAGER'), 'ev-1');
    expect(seen.contentType).toBe('image/png');
    expect(seen.buffer.equals(PNG)).toBe(true);
    for (const [sub, role] of [
      ['viewer-1', 'VIEWER'],
      ['sales-1', 'SALES'],
      ['tech-2', 'SUPPORT'],
    ] as const) {
      await expect(service.getSignature(TENANT, actor(sub, role), 'ev-1')).rejects.toThrow(
        ForbiddenException,
      );
    }
    await expect(service.getSignature(TENANT, actor('admin-1', 'ADMIN'), 'ev-2')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('detalhe lista fotos sem chave de storage e link do cliente não vê foto/assinatura/notas', async () => {
    const { service, actor } = setup();
    await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      {
        kind: 'BEFORE',
        caption: 'Antes',
      },
    );
    await service.uploadSignature(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      {
        signatureName: 'Cliente Exemplo',
      },
    );
    const detail = await service.getExecution(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1');
    expect(detail.photos).toHaveLength(1);
    expect(detail.photos[0]).not.toHaveProperty('storageKey');
    expect(detail.photos[0].downloadPath).toContain('/field/photos/');
    expect(JSON.stringify(detail)).not.toContain(`${TENANT}/field/`);

    const viewer = await service.getExecution(TENANT, actor('viewer-1', 'VIEWER'), 'ev-1');
    expect(viewer.photos).toEqual([]);
    expect(viewer.execution?.hasSignature).toBeUndefined();

    const link = await service.createClientLink(TENANT, actor('manager-1', 'MANAGER'), 'ev-1', {});
    const token = link.token;
    if (!token) throw new Error('esperado token do link do cliente');
    const view = await service.publicClientView(token);
    expect(view).not.toHaveProperty('notes');
    expect(view).not.toHaveProperty('photos');
    expect(view).not.toHaveProperty('signatureName');
    expect(JSON.stringify(view)).not.toContain('Cliente Exemplo');
  });
});

describe('spec 061 fatia 4 — upload foto/assinatura com chave persistente', () => {
  it('foto repetida com a mesma chave (sync tardio) não duplica foto, storage nem auditoria', async () => {
    const { service, actor, tx, storage } = setup();
    const dto = { kind: 'BEFORE' as const, caption: 'Antes', idempotencyKey: 'upload-photo-key-1' };
    const first = await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      dto,
    );
    const again = await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      dto,
    );
    expect(again.id).toBe(first.id);
    expect(tx.fieldPhoto.rows).toHaveLength(1);
    expect(tx.auditLog.rows).toHaveLength(1);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    // Intenção nova (chave nova, mesmo arquivo) cria foto nova.
    const fresh = await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      { ...dto, idempotencyKey: 'upload-photo-key-2' },
    );
    expect(fresh.id).not.toBe(first.id);
    expect(tx.fieldPhoto.rows).toHaveLength(2);
  });

  it('mesma chave com outro conteúdo é 409 e não sobrescreve', async () => {
    const { service, actor, tx } = setup();
    await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      { kind: 'BEFORE', idempotencyKey: 'upload-photo-key-1' },
    );
    await expect(
      service.uploadPhoto(TENANT, actor('tech-1', 'SUPPORT'), 'ev-1', file(PNG, 'image/png'), {
        kind: 'BEFORE',
        idempotencyKey: 'upload-photo-key-1',
      }),
    ).rejects.toThrow('outro upload');
    expect(tx.fieldPhoto.rows).toHaveLength(1);
  });

  it('assinatura repetida com a mesma chave não regrava nem audita de novo; chave nova regrava', async () => {
    const { service, actor, tx, storage } = setup();
    const dto = { signatureName: 'Cliente Exemplo', idempotencyKey: 'upload-signature-key-1' };
    const first = await service.uploadSignature(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      dto,
    );
    const again = await service.uploadSignature(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      dto,
    );
    expect(again.id).toBe(first.id);
    expect(tx.auditLog.rows).toHaveLength(1);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    await service.uploadSignature(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(PNG, 'image/png'),
      { ...dto, idempotencyKey: 'upload-signature-key-2' },
    );
    expect(tx.auditLog.rows).toHaveLength(2);
  });

  it('chave de outro técnico/atendimento não replaya (403/409, sem vazar resultado)', async () => {
    const { service, actor } = setup();
    await service.uploadPhoto(
      TENANT,
      actor('tech-1', 'SUPPORT'),
      'ev-1',
      file(JPEG, 'image/jpeg'),
      { kind: 'BEFORE', idempotencyKey: 'upload-photo-key-1' },
    );
    await expect(
      service.uploadPhoto(TENANT, actor('tech-2', 'SUPPORT'), 'ev-1', file(JPEG, 'image/jpeg'), {
        kind: 'BEFORE',
        idempotencyKey: 'upload-photo-key-1',
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.uploadPhoto(TENANT, actor('admin-1', 'ADMIN'), 'ev-1', file(JPEG, 'image/jpeg'), {
        kind: 'BEFORE',
        idempotencyKey: 'upload-photo-key-1',
      }),
    ).rejects.toThrow('outro upload');
  });
});
