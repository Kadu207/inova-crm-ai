import { describe, expect, it } from 'vitest';
import {
  canAccessFieldApp,
  canComplete,
  canExecuteField,
  isFieldManager,
  defaultLayoutForRole,
  enqueueOffline,
  nextActions,
  parseOfflineQueue,
  photoKindLabel,
  routeOrder,
  signatureReady,
  uploadBlockedReason,
  statusLabel,
  type FieldAppointment,
} from './field-app';

const appt = (id: string, startsAt: string, status = 'CONFIRMED'): FieldAppointment => ({
  id,
  title: id,
  startsAt,
  endsAt: startsAt,
  status,
});

describe('field app hybrid A/B (spec 038)', () => {
  it('layout A for technician, B for manager/admin', () => {
    expect(defaultLayoutForRole('SUPPORT')).toBe('A');
    expect(defaultLayoutForRole('MANAGER')).toBe('B');
    expect(defaultLayoutForRole('ADMIN')).toBe('B');
    expect(defaultLayoutForRole('SALES')).toBe('A');
  });

  it('permission matrix mirrors backend: ADMIN/MANAGER/SUPPORT access, hierarchy inside', () => {
    for (const role of ['ADMIN', 'MANAGER', 'SUPPORT', 'SUPER_ADMIN']) {
      expect(canAccessFieldApp(role)).toBe(true);
    }
    for (const role of ['SALES', 'VIEWER', null, undefined]) {
      expect(canAccessFieldApp(role)).toBe(false);
    }
    // Gestor acompanha e gere checklist/link, mas não executa em campo.
    expect(isFieldManager('MANAGER')).toBe(true);
    expect(isFieldManager('ADMIN')).toBe(true);
    expect(isFieldManager('SUPER_ADMIN')).toBe(true);
    expect(isFieldManager('SUPPORT')).toBe(false);
    expect(canExecuteField('MANAGER')).toBe(false);
    expect(canExecuteField('SUPPORT')).toBe(true);
    expect(canExecuteField('ADMIN')).toBe(true);
    expect(canExecuteField('SUPER_ADMIN')).toBe(true);
    expect(canExecuteField('SALES')).toBe(false);
    expect(canExecuteField('VIEWER')).toBe(false);
  });

  it('status labels in pt-BR', () => {
    expect(statusLabel('EN_ROUTE')).toBe('A caminho');
    expect(statusLabel('IN_PROGRESS')).toBe('Em atendimento');
    expect(statusLabel('NOT_DONE')).toBe('Não realizado');
    expect(statusLabel('X')).toBe('X');
  });

  it('next actions follow backend lifecycle', () => {
    expect(nextActions('CONFIRMED')).toEqual(['EN_ROUTE', 'NOT_DONE']);
    expect(nextActions('EN_ROUTE')).toEqual(['IN_PROGRESS', 'NOT_DONE']);
    expect(nextActions('IN_PROGRESS')).toEqual(['COMPLETED', 'NOT_DONE']);
    expect(nextActions('COMPLETED')).toEqual([]);
    expect(nextActions('REQUESTED')).toEqual([]);
  });

  it('route order is chronological, open first', () => {
    const list = [
      appt('c', '2026-12-28T13:00:00Z'),
      appt('a', '2026-12-28T11:00:00Z', 'COMPLETED'),
      appt('b', '2026-12-28T12:00:00Z'),
    ];
    expect(routeOrder(list).map((i) => i.id)).toEqual(['b', 'c', 'a']);
  });

  it('completion needs required checklist and signature or waiver', () => {
    const checklist = [{ id: '1', label: 'Testar', required: true, done: false }];
    expect(canComplete(checklist, {})).toBe(false);
    expect(canComplete([{ ...checklist[0], done: true }], {})).toBe(false);
    expect(
      canComplete([{ ...checklist[0], done: true }], { signatureWaivedReason: 'Cliente ausente' }),
    ).toBe(true);
    // Nome sozinho não conclui: precisa da assinatura desenhada salva.
    expect(canComplete([], { signatureName: 'Maria' })).toBe(false);
    expect(canComplete([], { signatureName: 'Maria', hasSignature: true })).toBe(true);
  });

  it('offline queue dedupes by idempotency key and parses safely', () => {
    const item = {
      eventId: 'e1',
      body: { to: 'EN_ROUTE', idempotencyKey: 'k1' },
      queuedAt: '2026-12-28T11:00:00Z',
    };
    expect(enqueueOffline([item], item)).toHaveLength(1);
    expect(parseOfflineQueue('not-json')).toEqual([]);
    expect(parseOfflineQueue(JSON.stringify([item]))).toEqual([item]);
    expect(parseOfflineQueue(JSON.stringify([{ bad: true }]))).toEqual([]);
  });

  it('assinatura pronta exige nome + desenho salvo, ou justificativa', () => {
    expect(signatureReady({ signatureName: 'Maria', hasSignature: true })).toBe(true);
    expect(signatureReady({ signatureName: 'Maria', hasSignature: false })).toBe(false);
    expect(signatureReady({ hasSignature: true })).toBe(false);
    expect(signatureReady({ signatureWaivedReason: 'Cliente ausente' })).toBe(true);
    expect(signatureReady({})).toBe(false);
  });

  it('upload offline é bloqueado com aviso honesto (arquivo não entra na fila)', () => {
    expect(uploadBlockedReason(true)).toBeNull();
    expect(uploadBlockedReason(false)).toContain('Sem conexão');
  });

  it('rótulos de foto antes/durante/depois', () => {
    expect(photoKindLabel('BEFORE')).toBe('Antes');
    expect(photoKindLabel('DURING')).toBe('Durante');
    expect(photoKindLabel('AFTER')).toBe('Depois');
    expect(photoKindLabel('OUTRO')).toBe('OUTRO');
  });
});

describe('seletor de técnico do slatec (spec 068)', () => {
  it('busca técnicos no backend e o mesmo painel aparece nos layouts A e B', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(process.cwd(), 'components/FieldAppClient.tsx'), 'utf8');
    // Fonte da lista é o backend, não os atendimentos da janela.
    expect(source).toContain("'/calendar/field/technicians'");
    expect(source).not.toContain('appointments\n        .filter((item) => item.assignedTo)');
    // Um único painel de lembrete, renderizado nos dois layouts.
    expect(source.match(/\{reminderPanel\}/g)).toHaveLength(2);
    expect(source).toContain("if (layout === 'A')");
  });

  it('financeiro vazio explica que lançamento nasce do formulário (spec 068)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(process.cwd(), 'components/FinanceClient.tsx'), 'utf8');
    expect(source).toContain('Nenhum lançamento ainda');
    expect(source).toContain('não geram lançamento automaticamente');
    // Erro de leitura não pode parecer "sem lançamentos".
    expect(source).toContain('(items ?? []).length === 0 && !loadError');
  });
});
