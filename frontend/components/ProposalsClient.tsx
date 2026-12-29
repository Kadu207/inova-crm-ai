'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ClientAddressFields,
  ClientDataFields,
  emptyItem,
  PaymentFields,
  Field,
  ItemsEditor,
  itemDraftsToPayload,
  type ItemDraft,
} from '@/components/DocumentShared';
import { EmptyState } from '@/components/EmptyState';
import { EntityCard } from '@/components/EntityCard';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, unwrapList, type ListEnvelope } from '@/lib/api';
import { getSession } from '@/lib/auth';
import {
  clientAddressPayload,
  clientDataPayload,
  clientLabel,
  emptyClientAddress,
  emptyClientData,
  emptyPayment,
  paymentPayload,
  formatBrl,
  formatDate,
  PROPOSAL_ITEM_KIND_LABEL,
  PROPOSAL_STATUS_LABEL,
  statusTone,
  type Proposal,
} from '@/lib/documents';

type LeadOption = { id: string; title: string };

const KINDS = Object.entries(PROPOSAL_ITEM_KIND_LABEL).map(([value, label]) => ({ value, label }));

export function ProposalsClient() {
  const router = useRouter();
  const [items, setItems] = useState<Proposal[] | null>(null);
  const [leads, setLeads] = useState<LeadOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  // Formulário de criação (a partir do lead)
  const [title, setTitle] = useState('');
  const [leadId, setLeadId] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('');
  const [objective, setObjective] = useState('');
  const [scope, setScope] = useState('');
  const [discount, setDiscount] = useState('0');
  const [clientData, setClientData] = useState(emptyClientData());
  const [clientAddress, setClientAddress] = useState(emptyClientAddress());
  const [payment, setPayment] = useState(emptyPayment());
  const [draftItems, setDraftItems] = useState<ItemDraft[]>([emptyItem('SERVICE')]);

  const role = getSession()?.role ?? '';
  const canCreate = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'].includes(role);
  const canEditFee = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(role);

  const load = useCallback(async () => {
    const result = await apiFetch<Proposal[]>('/proposals');
    if (!result.ok) {
      setError(result.error.message);
      setItems([]);
      return;
    }
    setError(null);
    setItems(result.data);
  }, []);

  useEffect(() => {
    void load();
    void (async () => {
      const result = await apiFetch<LeadOption[] | ListEnvelope<LeadOption>>('/leads?pageSize=100');
      if (result.ok) setLeads(unwrapList(result.data));
    })();
    // Criar a partir do lead: /propostas?leadId=...&title=...
    const params = new URLSearchParams(window.location.search);
    const fromLead = params.get('leadId');
    if (fromLead) {
      setLeadId(fromLead);
      setTitle(params.get('title') ?? '');
      setCreating(true);
    }
  }, [load]);

  const visible = useMemo(() => {
    return (items ?? []).filter((proposal) => {
      if (statusFilter && proposal.status !== statusFilter) return false;
      if (!search.trim()) return true;
      const haystack =
        `${proposal.number ?? ''} ${proposal.title} ${clientLabel(proposal)}`.toLowerCase();
      return haystack.includes(search.trim().toLowerCase());
    });
  }, [items, statusFilter, search]);

  const pendingApproval = (items ?? []).filter((p) => p.status === 'PENDING_APPROVAL').length;

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<Proposal>('/proposals', {
      method: 'POST',
      body: {
        title: title.trim(),
        leadId: leadId || undefined,
        validUntil: validUntil ? new Date(`${validUntil}T23:59:59`).toISOString() : undefined,
        paymentTerms: paymentTerms.trim() || undefined,
        objective: objective.trim() || undefined,
        scope: scope.trim() || undefined,
        ...clientDataPayload(clientData),
        ...clientAddressPayload(clientAddress),
        ...paymentPayload(payment, canEditFee),
        discountValue: Number(discount.replace(',', '.')) || 0,
        items: itemDraftsToPayload(draftItems),
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.push(`/propostas/${result.data.id}`);
  }

  return (
    <>
      <PageHeader
        eyebrow="Comercial"
        title="Propostas"
        description="Proposta nasce do lead, passa pela aprovação do diretor (desconto e margem) e só então vai ao cliente por link de aceite."
        action={
          canCreate ? (
            <button type="button" className="btn-primary" onClick={() => setCreating((v) => !v)}>
              {creating ? 'Cancelar' : 'Nova proposta'}
            </button>
          ) : undefined
        }
      />
      {error ? (
        <div className="mb-3">
          <ErrorState message={error} />
        </div>
      ) : null}
      {pendingApproval > 0 ? (
        <p className="mb-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-bone">
          {pendingApproval} proposta(s) aguardando aprovação do diretor.
        </p>
      ) : null}

      {creating && canCreate ? (
        <form className="card-panel mb-4 space-y-4" onSubmit={(e) => void create(e)}>
          <h2 className="font-display text-lg text-bone">Nova proposta</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Título *">
              <input
                className="input-field"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: CFTV loja — 4 câmeras"
              />
            </Field>
            <Field label="Lead de origem">
              <select
                className="input-field"
                value={leadId}
                onChange={(e) => setLeadId(e.target.value)}
              >
                <option value="">Sem lead vinculado</option>
                {leads.map((lead) => (
                  <option key={lead.id} value={lead.id}>
                    {lead.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Validade">
              <input
                className="input-field"
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
              />
            </Field>
            <Field label="Forma / condições de pagamento">
              <input
                className="input-field"
                value={paymentTerms}
                onChange={(e) => setPaymentTerms(e.target.value)}
                placeholder="Ex.: 50% na aprovação e 50% na entrega (PIX)"
              />
            </Field>
            <Field label="Objetivo">
              <textarea
                className="input-field min-h-[4rem]"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
              />
            </Field>
            <Field label="Escopo — o que está incluso">
              <textarea
                className="input-field min-h-[4rem]"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              />
            </Field>
          </div>
          <ClientDataFields value={clientData} onChange={setClientData} />
          <ClientAddressFields value={clientAddress} onChange={setClientAddress} />
          <PaymentFields value={payment} onChange={setPayment} canEditFee={canEditFee} />
          <div>
            <p className="mb-2 text-sm text-smoke">Itens (equipamentos, serviços e opcionais)</p>
            <ItemsEditor items={draftItems} onChange={setDraftItems} kinds={KINDS} showCost />
          </div>
          <div className="grid gap-3 sm:grid-cols-[12rem_auto] sm:items-end">
            <Field label="Desconto (R$)">
              <input
                className="input-field"
                inputMode="decimal"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </Field>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Criando…' : 'Criar rascunho'}
            </button>
          </div>
          <p className="text-xs text-faint">
            Rascunho pode ser editado. Depois de enviar para aprovação, o diretor aprova ou devolve;
            o cliente só recebe após a aprovação.
          </p>
        </form>
      ) : null}

      <div className="mb-3 flex flex-col gap-2 sm:flex-row">
        <input
          className="input-field sm:max-w-xs"
          placeholder="Buscar por número, título ou cliente"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="input-field sm:max-w-xs"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">Todas as situações</option>
          {Object.entries(PROPOSAL_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>

      {items === null ? (
        <LoadingState />
      ) : visible.length === 0 ? (
        <EmptyState
          title="Nenhuma proposta"
          description="Crie a primeira proposta a partir de um lead qualificado."
          actionLabel={canCreate ? 'Nova proposta' : undefined}
          onAction={canCreate ? () => setCreating(true) : undefined}
        />
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {visible.map((proposal) => (
              <EntityCard
                key={proposal.id}
                title={`${proposal.number ?? 'Proposta'} · ${proposal.title}`}
                badge={
                  <StatusBadge
                    label={PROPOSAL_STATUS_LABEL[proposal.status] ?? proposal.status}
                    tone={statusTone(proposal.status)}
                  />
                }
                meta={
                  <p>
                    {clientLabel(proposal)} · {formatBrl(proposal.totalValue)} · validade{' '}
                    {formatDate(proposal.validUntil)}
                  </p>
                }
                actions={
                  <Link href={`/propostas/${proposal.id}`} className="btn-ghost text-xs">
                    Abrir
                  </Link>
                }
              />
            ))}
          </div>
          <div className="card-panel table-scroll hidden md:block">
            <table className="w-full min-w-[44rem] text-left text-sm text-bone">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
                <tr>
                  <th className="py-2 pr-4 font-medium">Número</th>
                  <th className="py-2 pr-4 font-medium">Título / cliente</th>
                  <th className="py-2 pr-4 font-medium">Total</th>
                  <th className="py-2 pr-4 font-medium">Validade</th>
                  <th className="py-2 pr-4 font-medium">Situação</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((proposal) => (
                  <tr key={proposal.id} className="align-top">
                    <td className="py-3 pr-4 font-medium">{proposal.number ?? '—'}</td>
                    <td className="max-w-md break-words py-3 pr-4">
                      {proposal.title}
                      <span className="block text-xs text-smoke">{clientLabel(proposal)}</span>
                    </td>
                    <td className="py-3 pr-4">{formatBrl(proposal.totalValue)}</td>
                    <td className="py-3 pr-4 text-smoke">{formatDate(proposal.validUntil)}</td>
                    <td className="py-3 pr-4">
                      <StatusBadge
                        label={PROPOSAL_STATUS_LABEL[proposal.status] ?? proposal.status}
                        tone={statusTone(proposal.status)}
                      />
                    </td>
                    <td className="py-3">
                      <Link href={`/propostas/${proposal.id}`} className="btn-ghost text-xs">
                        Abrir
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
