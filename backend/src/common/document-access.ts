import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { JwtPayload } from './constants';

/**
 * Hierarquia de propostas/OS (docs/spec-propostas-os.md), regra só no backend:
 * diretor = ADMIN (SUPER_ADMIN é plataforma e já furava @Roles no guard),
 * gestor = MANAGER, comercial = SALES, técnico = SUPPORT, leitura = VIEWER.
 */
export type Actor = Pick<JwtPayload, 'sub' | 'role'>;

export function isDirector(actor: Actor): boolean {
  return actor.role === UserRole.ADMIN || actor.role === UserRole.SUPER_ADMIN;
}

export function isCommercial(actor: Actor): boolean {
  return (
    actor.role === UserRole.ADMIN ||
    actor.role === UserRole.SUPER_ADMIN ||
    actor.role === UserRole.MANAGER ||
    actor.role === UserRole.SALES
  );
}

/** Custo e margem só para diretor/gestor/comercial — nunca técnico/leitura/cliente. */
export function canSeeMargin(actor: Actor | null): boolean {
  return actor !== null && isCommercial(actor);
}

export function assertCommercial(actor: Actor): void {
  if (!isCommercial(actor)) {
    throw new ForbiddenException('Apenas diretor, gestor ou comercial podem fazer isso');
  }
}

export function assertDirector(actor: Actor): void {
  if (!isDirector(actor)) {
    throw new ForbiddenException('Apenas o diretor pode aprovar proposta, desconto e margem');
  }
}
