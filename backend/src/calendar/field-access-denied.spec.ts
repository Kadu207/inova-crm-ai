import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from '../auth/roles.guard';
import { FieldExecutionController } from './field-execution.controller';

/**
 * Spec 038 §11 — primeira barreira (guard de papéis) nas rotas de campo.
 * A regra fina (técnico só o próprio atendimento etc.) está em
 * field-execution.service.spec.ts; aqui prova-se o acesso negado direto
 * na API, sem passar pela tela.
 */
function contextFor(handler: unknown, role: UserRole): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as unknown as ExecutionContext;
}

describe('acesso negado nas rotas de campo (spec 038)', () => {
  const guard = new RolesGuard(new Reflector());
  const proto = FieldExecutionController.prototype;

  it.each([
    ['definir checklist', proto.defineChecklist],
    ['gerar link do cliente', proto.createClientLink],
    ['revogar link do cliente', proto.revokeClientLinks],
  ])('2/5. SUPPORT negado em %s (gestão é do gestor/admin)', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ['transição de campo', proto.transition],
    ['marcar checklist', proto.markChecklistItem],
    ['foto', proto.addPhoto],
    ['upload de foto', proto.uploadPhoto],
    ['download de foto', proto.photo],
    ['assinatura', proto.setSignature],
    ['upload de assinatura', proto.uploadSignature],
    ['download de assinatura', proto.signature],
    ['definir checklist', proto.defineChecklist],
    ['gerar link do cliente', proto.createClientLink],
  ])('3. VIEWER negado em escrita: %s', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.VIEWER))).toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ['agenda de campo', proto.list],
    ['execução', proto.get],
    ['transição de campo', proto.transition],
    ['foto', proto.addPhoto],
    ['upload de foto', proto.uploadPhoto],
    ['download de foto', proto.photo],
    ['assinatura', proto.setSignature],
    ['upload de assinatura', proto.uploadSignature],
    ['download de assinatura', proto.signature],
  ])('4. SALES negado em %s', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.SALES))).toThrow(
      ForbiddenException,
    );
  });

  it('gestor acompanha e define checklist, mas não executa em campo', () => {
    expect(guard.canActivate(contextFor(proto.list, UserRole.MANAGER))).toBe(true);
    expect(guard.canActivate(contextFor(proto.defineChecklist, UserRole.MANAGER))).toBe(true);
    expect(() => guard.canActivate(contextFor(proto.transition, UserRole.MANAGER))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(contextFor(proto.addPhoto, UserRole.MANAGER))).toThrow(
      ForbiddenException,
    );
    // Gestor acompanha foto/assinatura, mas não faz upload nem assina.
    expect(() => guard.canActivate(contextFor(proto.uploadPhoto, UserRole.MANAGER))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(contextFor(proto.uploadSignature, UserRole.MANAGER))).toThrow(
      ForbiddenException,
    );
    expect(guard.canActivate(contextFor(proto.photo, UserRole.MANAGER))).toBe(true);
    expect(guard.canActivate(contextFor(proto.signature, UserRole.MANAGER))).toBe(true);
  });

  it('matriz ADMIN/MANAGER/SUPPORT: os três acessam agenda e execução', () => {
    for (const role of [UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT]) {
      expect(guard.canActivate(contextFor(proto.list, role))).toBe(true);
      expect(guard.canActivate(contextFor(proto.get, role))).toBe(true);
    }
  });

  it('MANAGER não marca checklist, não assina e não revoga link de execução alheia', () => {
    for (const handler of [proto.markChecklistItem, proto.setSignature]) {
      expect(() => guard.canActivate(contextFor(handler, UserRole.MANAGER))).toThrow(
        ForbiddenException,
      );
    }
    expect(guard.canActivate(contextFor(proto.revokeClientLinks, UserRole.MANAGER))).toBe(true);
    expect(guard.canActivate(contextFor(proto.createClientLink, UserRole.MANAGER))).toBe(true);
  });

  it('SUPER_ADMIN acessa todas as rotas de campo (alinhado ao menu)', () => {
    for (const handler of [
      proto.list,
      proto.get,
      proto.transition,
      proto.defineChecklist,
      proto.markChecklistItem,
      proto.addPhoto,
      proto.uploadPhoto,
      proto.photo,
      proto.setSignature,
      proto.uploadSignature,
      proto.signature,
      proto.createClientLink,
      proto.revokeClientLinks,
    ]) {
      expect(guard.canActivate(contextFor(handler, UserRole.SUPER_ADMIN))).toBe(true);
    }
  });

  it('técnico opera o próprio campo; admin também', () => {
    for (const handler of [proto.list, proto.get, proto.transition, proto.addPhoto]) {
      expect(guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toBe(true);
      expect(guard.canActivate(contextFor(handler, UserRole.ADMIN))).toBe(true);
    }
  });
});

describe('migration de campo com RLS (spec 038 etapa 1)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261224010000_field_execution_rls/migration.sql'),
    'utf8',
  );
  const tables = [
    'field_executions',
    'field_checklist_items',
    'field_photos',
    'field_sync_operations',
    'field_client_links',
  ];

  it('toda tabela nova nasce com RLS forçada e política tenant_isolation', () => {
    for (const table of tables) {
      expect(sql).toContain(`'${table}'`);
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('tenant_isolation');
    expect(sql).toContain('app.tenant_id');
    expect(sql).toContain('crm_app');
  });

  it('migration é aditiva: não remove nem altera tabela existente', () => {
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|ALTER TABLE "(calendar_events|users|tenants)"/);
    expect(sql).toContain("ADD VALUE IF NOT EXISTS 'NOT_DONE'");
  });
});
