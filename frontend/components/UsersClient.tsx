'use client';

import { FormEvent, useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, fetchListStub } from '@/lib/api';
import { ROLE_LABELS, type AssignableRole, type RolePermissionItem } from '@/lib/roles';
import type { UserRole } from '@/lib/navigation';

type User = {
  id: string;
  name?: string | null;
  email?: string | null;
  role?: UserRole | null;
  isActive?: boolean;
};

export function UsersClient() {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AssignableRole>('SUPPORT');
  const [roleOptions, setRoleOptions] = useState<RolePermissionItem[]>([]);

  async function load() {
    const result = await fetchListStub<User>('users');
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    setUsers(result.data);
  }
  useEffect(() => {
    void load();
    void (async () => {
      const result = await apiFetch<RolePermissionItem[]>('/users/permissions');
      if (result.ok) setRoleOptions(result.data);
    })();
  }, []);

  async function invite(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    const result = await apiFetch<User>('/users', {
      method: 'POST',
      body: { name: name.trim(), email: email.trim(), password, role },
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setName('');
    setEmail('');
    setPassword('');
    setRole('SUPPORT');
    setShowForm(false);
    setNotice('Usuário criado. Passe a senha temporária para ele por um canal seguro.');
    await load();
  }

  return (
    <>
      <PageHeader
        eyebrow="Sistema"
        title="Usuários"
        description="Membros do tenant e papéis de acesso."
        action={
          <button type="button" className="btn-primary" onClick={() => setShowForm((v) => !v)}>
            Convidar usuário
          </button>
        }
      />
      {error ? <p className="mb-3 text-sm text-flame">{error}</p> : null}
      {notice ? <p className="mb-3 text-sm text-bone">{notice}</p> : null}
      {showForm ? (
        <form onSubmit={invite} className="card-panel mb-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-bone">
            Nome
            <input
              required
              className="input-field mt-1 w-full"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-sm text-bone">
            E-mail
            <input
              required
              type="email"
              className="input-field mt-1 w-full"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="text-sm text-bone">
            Senha temporária
            <input
              required
              type="password"
              minLength={8}
              className="input-field mt-1 w-full"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label className="text-sm text-bone">
            Papel
            <select
              className="input-field mt-1 w-full"
              value={role}
              onChange={(e) => setRole(e.target.value as AssignableRole)}
            >
              {roleOptions.map((item) => (
                <option key={item.role} value={item.role}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs text-faint sm:col-span-2">
            Para o técnico (ex.: Nicolas), use Técnico (app do técnico): ele acessa só o app do
            técnico, visualiza a agenda, visualiza e conclui as ordens de serviço dele e visualiza
            as tarefas dele. Leads, funil, conversas, financeiro e o restante ficam bloqueados.
          </p>
          <div className="flex gap-2 sm:col-span-2">
            <button disabled={saving} className="btn-primary" type="submit">
              {saving ? 'Criando…' : 'Criar usuário'}
            </button>
            <button className="btn-ghost" type="button" onClick={() => setShowForm(false)}>
              Cancelar
            </button>
          </div>
        </form>
      ) : null}
      <div className="card-panel space-y-4">
        {users.length === 0 ? (
          <p className="text-sm text-smoke">Nenhum usuário encontrado.</p>
        ) : (
          users.map((user) => (
            <div
              key={user.id}
              className="flex items-center justify-between border-b border-line pb-4 last:border-0 last:pb-0"
            >
              <div>
                <p className="font-medium text-bone">{user.name || user.email || user.id}</p>
                <p className="mt-1 text-sm text-smoke">{user.email}</p>
              </div>
              <StatusBadge
                label={user.role ? ROLE_LABELS[user.role] : 'Sem papel'}
                tone="neutral"
              />
            </div>
          ))
        )}
      </div>
    </>
  );
}
