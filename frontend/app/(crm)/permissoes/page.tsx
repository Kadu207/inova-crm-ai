'use client';
import { useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { ASSIGNABLE_ROLES, ROLE_LABELS, ROLE_PERMISSIONS } from '@/lib/roles';

export default function PermissoesPage() {
  const [open, setOpen] = useState<string | null>('SUPPORT');
  return (
    <>
      <PageHeader
        eyebrow="Sistema"
        title="Permissões"
        description="Papéis fixos do sistema. Para mudar o acesso de uma pessoa, atribua outro papel em Usuários."
      />
      <div className="card-panel space-y-4">
        {ASSIGNABLE_ROLES.map((role) => (
          <div key={role} className="border-b border-line pb-4 last:border-0 last:pb-0">
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-bone">{ROLE_LABELS[role]}</p>
                <StatusBadge label={role} tone="neutral" />
              </div>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => setOpen(open === role ? null : role)}
              >
                {open === role ? 'Ocultar' : 'Ver permissões'}
              </button>
            </div>
            {open === role ? (
              <ul className="mt-3 space-y-1 text-sm text-smoke">
                {ROLE_PERMISSIONS[role].map((p) => (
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
