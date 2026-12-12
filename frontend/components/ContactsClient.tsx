'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ContactCreateModal } from '@/components/ContactCreateModal';
import { EmptyState } from '@/components/EmptyState';
import { EntityCard } from '@/components/EntityCard';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { apiFetch, unwrapList, type ListEnvelope } from '@/lib/api';

export type ContactRow = {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  title?: string | null;
  companyId?: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: { id: string; name: string; email: string } | null;
  updatedBy?: { id: string; name: string; email: string } | null;
  customFields?: Record<string, unknown> | null;
};

type CompanyOption = { id: string; name: string };

function metaLine(c: ContactRow): string {
  return [c.email, c.phone, c.title].filter(Boolean).join(' · ');
}

export function ContactsClient() {
  const [items, setItems] = useState<ContactRow[] | null>(null);
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  async function load(search = query) {
    const params = new URLSearchParams({ pageSize: '100' });
    if (search.trim()) params.set('q', search.trim());
    const [contactsResult, companiesResult] = await Promise.all([
      apiFetch<ContactRow[] | ListEnvelope<ContactRow>>(`/contacts?${params.toString()}`),
      apiFetch<CompanyOption[] | ListEnvelope<CompanyOption>>('/companies?pageSize=100'),
    ]);
    if (!contactsResult.ok) {
      setError(contactsResult.error.message);
      setItems([]);
      return;
    }
    setError(null);
    setItems(unwrapList(contactsResult.data));
    setTotal(
      Array.isArray(contactsResult.data)
        ? contactsResult.data.length
        : (contactsResult.data.meta?.total ?? 0),
    );
    if (companiesResult.ok) {
      setCompanies(unwrapList(companiesResult.data).map((c) => ({ id: c.id, name: c.name })));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(input: {
    name: string;
    email?: string;
    phone?: string;
    title?: string;
    companyId?: string;
  }) {
    setCreating(true);
    const result = await apiFetch<ContactRow>('/contacts', {
      method: 'POST',
      body: input,
    });
    setCreating(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setCreateOpen(false);
    await load();
  }

  if (items === null && !error) {
    return (
      <>
        <PageHeader
          eyebrow="CRM"
          title="Contatos"
          description="Pessoas e decisores do pipeline comercial."
        />
        <LoadingState />
      </>
    );
  }

  const rows = items ?? [];

  return (
    <>
      <PageHeader
        eyebrow="CRM"
        title="Contatos"
        description="Pessoas e decisores do pipeline comercial."
        action={
          <button type="button" className="btn-primary" onClick={() => setCreateOpen(true)}>
            Novo contato
          </button>
        }
      />
      <form
        className="mb-4 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void load(query);
        }}
      >
        <input
          className="input-field"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar contato"
        />
        <button type="submit" className="btn-ghost">
          Buscar
        </button>
      </form>
      {total > 0 ? (
        <p className="mb-3 text-xs text-faint">
          {rows.length} de {total}
        </p>
      ) : null}
      {error ? (
        <div className="mb-3">
          <ErrorState message={error} />
        </div>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState
          title="Nenhum contato"
          description="Importe contatos ou crie manualmente para iniciar o relacionamento."
        />
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {rows.map((c) => (
              <EntityCard
                key={c.id}
                title={c.name}
                meta={metaLine(c) ? <p>{metaLine(c)}</p> : undefined}
                actions={
                  <Link href={`/contatos/${c.id}`} className="btn-ghost text-xs">
                    Detalhe
                  </Link>
                }
              />
            ))}
          </div>
          <div className="card-panel table-scroll hidden md:block">
            <table className="w-full min-w-[32rem] text-left text-sm text-bone">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
                <tr>
                  <th className="py-2 pr-4 font-medium">Nome</th>
                  <th className="py-2 pr-4 font-medium">Detalhes</th>
                  <th className="py-2 font-medium">{'A\u00e7\u00f5es'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className="py-3 pr-4">
                      <Link href={`/contatos/${c.id}`} className="text-bone hover:text-flame">
                        {c.name}
                      </Link>
                    </td>
                    <td className="py-3 pr-4 text-smoke">{metaLine(c) || '\u2014'}</td>
                    <td className="py-3">
                      <Link href={`/contatos/${c.id}`} className="btn-ghost text-xs">
                        Detalhe
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <ContactCreateModal
        open={createOpen}
        busy={creating}
        error={createOpen ? error : null}
        companies={companies}
        onClose={() => {
          setCreateOpen(false);
          setError(null);
        }}
        onSubmit={(input) => void handleCreate(input)}
      />
    </>
  );
}
