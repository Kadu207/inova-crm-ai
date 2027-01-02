import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { Actor } from '../common/document-access';

/**
 * Spec 076 Fatia 1 — matriz de permissão por `context` da Busca Global (§6.4).
 * A busca espelha o teto vigente de cada domínio; negação = 403 genérico,
 * idêntico exista ou não resultado (conferido ANTES da query).
 */

export type SearchContext = 'reports' | 'finance' | 'proposals' | 'service_orders' | 'support';

export const SEARCH_CONTEXTS: readonly SearchContext[] = [
  'reports',
  'finance',
  'proposals',
  'service_orders',
  'support',
];

/** Papéis permitidos por contexto. SUPER_ADMIN incluso; VIEWER nunca. */
const CONTEXT_ROLES: Record<SearchContext, readonly UserRole[]> = {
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

/** Papéis que podem em ALGUM contexto — gate (`@Roles`) da rota. SUPER_ADMIN fura o guard. */
export const SEARCH_ROUTE_ROLES: readonly UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SALES,
  UserRole.SUPPORT,
];

/** Mensagem única (sem indício de existência/contagem). */
const FORBIDDEN_MESSAGE = 'Sem permissão para buscar clientes neste contexto.';

export function isSearchContext(value: unknown): value is SearchContext {
  return typeof value === 'string' && (SEARCH_CONTEXTS as readonly string[]).includes(value);
}

export function contextAllowsRole(context: SearchContext, role: UserRole): boolean {
  return CONTEXT_ROLES[context].includes(role);
}

/** 403 genérico quando o papel não pode no contexto (conferir antes da query). */
export function assertContextAccess(context: SearchContext, actor: Actor | null | undefined): void {
  if (!actor || !contextAllowsRole(context, actor.role)) {
    throw new ForbiddenException(FORBIDDEN_MESSAGE);
  }
}

/** SUPPORT em service_orders/support só vê clientes vinculados às OS dele (§6.4.1). */
export function supportNeedsVinculo(context: SearchContext, role: UserRole): boolean {
  return role === UserRole.SUPPORT && (context === 'service_orders' || context === 'support');
}
