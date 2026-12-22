'use client';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';
import type { RolePermissionItem } from '@/lib/roles';

export default function PermissoesPage() {
  const [roles, setRoles] = useState<RolePermissionItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>('SUPPORT');
  useEffect(() => {
    void (async () => {
      const result = await apiFetch<RolePermissionItem[]>('/users/permissions');
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setRoles(result.data);
    })();
  }, []);
  return (
    <>
      <PageHeader
        eyebrow="Sistema"
        title="Permissões"
        description="Matriz definida e aplicada pelo backend. Para mudar o acesso de uma pessoa, atribua outro papel em Usuários."
      />
      {error ? <p className="mb-3 text-sm text-flame">{error}</p> : null}
      <div className="card-panel space-y-4">
        {roles.map((item) => (
          <div key={item.role} className="border-b border-line pb-4 last:border-0 last:pb-0">
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-bone">{item.label}</p>
                <StatusBadge label={item.role} tone="neutral" />
              </div>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => setOpen(open === item.role ? null : item.role)}
              >
                {open === item.role ? 'Ocultar' : 'Ver permissões'}
              </button>
            </div>
            {open === item.role ? (
              <ul className="mt-3 space-y-1 text-sm text-smoke">
                {item.permissions.map((p) => (
                  <li key={p.label}>
                    {p.allowed ? '✓' : '—'} {p.label}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}
