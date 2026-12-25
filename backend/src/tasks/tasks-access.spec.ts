import { NotFoundException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { TasksService } from './tasks.service';

/** Spec 048 — SUPPORT só visualiza as próprias tarefas. */
describe('TasksService escopo do técnico (spec 048)', () => {
  const rows = [
    { id: 't-1', tenantId: 'tenant-a', assignedToId: 'tech-1', title: 'Minha' },
    { id: 't-2', tenantId: 'tenant-a', assignedToId: 'tech-2', title: 'Do outro' },
  ];
  const prisma = {
    task: {
      findMany: jest.fn(async ({ where }: never) => {
        const w = where as { assignedToId?: string };
        return rows.filter((r) => !w.assignedToId || r.assignedToId === w.assignedToId);
      }),
      count: jest.fn(async ({ where }: never) => {
        const w = where as { assignedToId?: string };
        return rows.filter((r) => !w.assignedToId || r.assignedToId === w.assignedToId).length;
      }),
      findFirst: jest.fn(async ({ where }: never) => {
        const w = where as { id: string; assignedToId?: string };
        return (
          rows.find(
            (r) => r.id === w.id && (!w.assignedToId || r.assignedToId === w.assignedToId),
          ) ?? null
        );
      }),
    },
  };
  const service = new TasksService(prisma as never);
  const tech = { sub: 'tech-1', role: UserRole.SUPPORT };
  const manager = { sub: 'mgr-1', role: UserRole.MANAGER };

  it('lista do SUPPORT vem filtrada para as dele, mesmo pedindo outro na query', async () => {
    const result = await service.findAll('tenant-a', { assignedToId: 'tech-2' } as never, tech);
    expect(result.data.map((t) => t.id)).toEqual(['t-1']);
  });

  it('detalhe de tarefa de outro técnico responde 404 para SUPPORT', async () => {
    await expect(service.findOne('tenant-a', 't-2', tech)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.findOne('tenant-a', 't-1', tech)).resolves.toMatchObject({ id: 't-1' });
  });

  it('gestor continua vendo todas', async () => {
    const result = await service.findAll('tenant-a', {} as never, manager);
    expect(result.data.map((t) => t.id).sort()).toEqual(['t-1', 't-2']);
    await expect(service.findOne('tenant-a', 't-2', manager)).resolves.toMatchObject({
      id: 't-2',
    });
  });
});
