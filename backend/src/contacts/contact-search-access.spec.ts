import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import {
  assertContextAccess,
  contextAllowsRole,
  supportNeedsVinculo,
  SEARCH_CONTEXTS,
} from './contact-search-access';

/**
 * Spec 076 Fatia 1 — matriz de permissão por contexto (§6.4),
 * critérios §6.7 9–11 e o gate de vínculo do item 13.
 */
const ROLES = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SALES,
  UserRole.SUPPORT,
  UserRole.VIEWER,
];

describe('contact-search-access — matriz de permissão', () => {
  const expected: Record<string, UserRole[]> = {
    finance: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
    proposals: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
    reports: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
    service_orders: [
      UserRole.SUPER_ADMIN,
      UserRole.ADMIN,
      UserRole.MANAGER,
      UserRole.SALES,
      UserRole.SUPPORT,
    ],
    support: [
      UserRole.SUPER_ADMIN,
      UserRole.ADMIN,
      UserRole.MANAGER,
      UserRole.SALES,
      UserRole.SUPPORT,
    ],
  };

  it.each(SEARCH_CONTEXTS)('contexto %s libera exatamente os papéis esperados', (context) => {
    for (const role of ROLES) {
      expect(contextAllowsRole(context, role)).toBe(expected[context].includes(role));
    }
  });

  it('VIEWER é negado em todos os contextos', () => {
    for (const context of SEARCH_CONTEXTS) {
      expect(contextAllowsRole(context, UserRole.VIEWER)).toBe(false);
    }
  });

  it('finance nega SALES/SUPPORT (critério 9) e permite em outros (critério 10)', () => {
    expect(contextAllowsRole('finance', UserRole.SALES)).toBe(false);
    expect(contextAllowsRole('finance', UserRole.SUPPORT)).toBe(false);
    expect(contextAllowsRole('proposals', UserRole.SALES)).toBe(true);
    expect(contextAllowsRole('service_orders', UserRole.SUPPORT)).toBe(true);
  });

  describe('assertContextAccess', () => {
    it('lança 403 genérico para papel negado e para ator ausente', () => {
      expect(() => assertContextAccess('finance', { sub: 's', role: UserRole.SALES })).toThrow(
        ForbiddenException,
      );
      expect(() => assertContextAccess('finance', null)).toThrow(ForbiddenException);
      // mensagem não revela contexto/indício além do genérico
      try {
        assertContextAccess('finance', { sub: 's', role: UserRole.VIEWER });
      } catch (e) {
        expect((e as ForbiddenException).message).toBe(
          'Sem permissão para buscar clientes neste contexto.',
        );
      }
    });

    it('não lança para papel permitido', () => {
      expect(() =>
        assertContextAccess('finance', { sub: 'a', role: UserRole.MANAGER }),
      ).not.toThrow();
      expect(() =>
        assertContextAccess('support', { sub: 't', role: UserRole.SUPPORT }),
      ).not.toThrow();
    });
  });

  describe('supportNeedsVinculo (item 13)', () => {
    it('só SUPPORT em service_orders/support', () => {
      expect(supportNeedsVinculo('service_orders', UserRole.SUPPORT)).toBe(true);
      expect(supportNeedsVinculo('support', UserRole.SUPPORT)).toBe(true);
      expect(supportNeedsVinculo('reports', UserRole.SUPPORT)).toBe(false);
      expect(supportNeedsVinculo('service_orders', UserRole.ADMIN)).toBe(false);
    });
  });
});
