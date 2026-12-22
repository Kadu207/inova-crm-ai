import { describe, expect, it } from 'vitest';
import { ASSIGNABLE_ROLES, ROLE_PERMISSIONS } from './roles';

describe('roles', () => {
  it('does not offer SUPER_ADMIN for assignment', () => {
    expect(ASSIGNABLE_ROLES).not.toContain('SUPER_ADMIN');
  });
  it('SUPPORT can operate the agenda without admin or finance', () => {
    const permissions = ROLE_PERMISSIONS.SUPPORT;
    expect(permissions.find((p) => p.label.startsWith('Agenda: ver'))?.allowed).toBe(true);
    expect(permissions.find((p) => p.label.startsWith('Usuários'))?.allowed).toBe(false);
    expect(permissions.find((p) => p.label.startsWith('Financeiro'))?.allowed).toBe(false);
  });
});
