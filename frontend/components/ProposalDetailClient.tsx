'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AcceptanceLinkBox,
  ClientAddressFields,
  ClientDataFields,
  Field,
  PaymentFields,
  ItemsEditor,
  itemDraftsToPayload,
  type ItemDraft,
} from '@/components/DocumentShared';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiDownloadBlob, apiFetch, saveBlob } from '@/lib/api';
import { getSession } from '@/lib/auth';
import {
  acceptanceMessage,
  buildAcceptanceLink,
  CLIENT_FIELD_LABEL,
  clientAddressDraft,
  clientAddressPayload,
  clientDataDraft,
  clientDataPayload,
  clientLabel,
  emptyClientAddress,
  emptyClientData,
  emptyPayment,
  paymentDraft,
  paymentPayload,
  paymentSummary,
  formatClientAddress,
  formatBrl,
  formatDate,
  formatDateTime,
  money,
  PROPOSAL_ITEM_KIND_LABEL,
  PROPOSAL_STATUS_LABEL,
  statusTone,
  type Proposal,
  type ServiceOrder,
} from '@/lib/documents';

const KINDS = Object.entries(PROPOSAL_ITEM_KIND_LABEL).map(([value, label]) => ({ value, label }));

type Technician = { id: string; name: string; role: string };

export function ProposalDetailClient() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params.id;
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [acceptanceLink, setAcceptanceLink] = useState<string | null>(null);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [assignedToId, setAssignedToId] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');

  // Edição do rascunho
  const [title, setTitle] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('');
  const [executionDeadline, setExecutionDeadline] = useState('');
  const [objective, setObjective] = useState('');
  const [scope, setScope] = useState('');
  const [outOfScope, setOutOfScope] = useState('');
  const [scheduleSummary, setScheduleSummary] = useState('');
  const [warrantyTerms, setWarrantyTerms] = useState('');
  const [clientData, setClientData] = useState(emptyClientData());
  const [clientAddress, setClientAddress] = useState(emptyClientAddress());
  const [payment, setPayment] = useState(emptyPayment());
  const [editingClient, setEditingClient] = useState(false);
  const [discount, setDiscount] = useState('0');
  const [draftItems, setDraftItems] = useState<ItemDraft[]>([]);

  const session = getSession();
  const role = session?.role ?? '';
  const isDirector = role === 'ADMIN' || role === 'SUPER_ADMIN';
  const isCommercial = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'].includes(role);
  const canEditFee = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(role);

  const load = useCallback(async () => {
    const result = await apiFetch<Proposal>(`/proposals/${id}`);
    if (!result.ok) {
      setError(result.error.message);
      setProposal(null);
      return;
    }
    setError(null);
    setProposal(result.data);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (proposal?.status !== 'ACCEPTED' || !isCommercial) return;
    void (async () => {
      const result = await apiFetch<Technician[]>('/service-orders/technicians');
      if (result.ok) setTechnicians(result.data);
    })();
  }, [proposal?.status, isCommercial]);

  function startEditing() {
    if (!proposal) return;
    setTitle(proposal.title);
    setValidUntil(proposal.validUntil ? proposal.validUntil.slice(0, 10) : '');
    setPaymentTerms(proposal.paymentTerms ?? '');
    setExecutionDeadline(proposal.executionDeadline ?? '');
    setObjective(proposal.objective ?? '');
    setScope(proposal.scope ?? '');
    setOutOfScope(proposal.outOfScope ?? '');
    setScheduleSummary(proposal.scheduleSummary ?? '');
    setWarrantyTerms(proposal.warrantyTerms ?? '');
    setClientData(clientDataDraft(proposal));
    setClientAddress(clientAddressDraft(proposal));
    setPayment(paymentDraft(proposal));
    setDiscount(String(money(proposal.discountValue)));
    setDraftItems(
      proposal.items.map((item) => ({
        kind: item.kind,
        description: item.description,
        quantity: String(money(item.quantity)),
        unitValue: String(money(item.unitValue)),
        unitCost:
          item.unitCost === null || item.unitCost === undefined ? '' : String(money(item.unitCost)),
      })),
    );
    setEditing(true);
  }

  async function action(path: string, body?: unknown): Promise<Proposal | null> {
    setBusy(true);
    const result = await apiFetch<Proposal>(path, { method: 'POST', body: body ?? {} });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return null;
    }
    setError(null);
    setProposal(result.data);
    return result.data;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<Proposal>(`/proposals/${id}`, {
      method: 'PATCH',
      body: {
        title: title.trim(),
        validUntil: validUntil ? new Date(`${validUntil}T23:59:59`).toISOString() : undefined,
        paymentTerms: paymentTerms.trim() || undefined,
        executionDeadline: executionDeadline.trim() || undefined,
        objective: objective.trim() || undefined,
        scope: scope.trim() || undefined,
        outOfScope: outOfScope.trim() || undefined,
        scheduleSummary: scheduleSummary.trim() || undefined,
        warrantyTerms: warrantyTerms.trim() || undefined,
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
    setProposal(result.data);
    setEditing(false);
  }

  function startEditingClient() {
    if (!proposal) return;
    setClientData(clientDataDraft(proposal));
    setClientAddress(clientAddressDraft(proposal));
    setPayment(paymentDraft(proposal));
    setEditingClient(true);
  }

  /** APPROVED: diretor completa só o bloco do cliente (valores congelados). */
  async function saveClient(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<Proposal>(`/proposals/${id}`, {
      method: 'PATCH',
      body: {
        ...clientDataPayload(clientData),
        ...clientAddressPayload(clientAddress),
        ...(proposal && (proposal.paymentOptions?.length ?? 0) < 2
          ? paymentPayload(payment, canEditFee)
          : {}),
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setProposal(result.data);
    setEditingClient(false);
  }

  async function sendToClient() {
    const sent = await action(`/proposals/${id}/send`);
    if (sent?.idempotencyReplayed) {
      // Retry da mesma tentativa: o link já gerado segue válido e o token
      // cru não é devolvido de novo. Novo clique gera link novo.
      setError(
        'Esta tentativa já tinha gerado o link (ele continua válido). Se não copiou, clique em enviar novamente para gerar um link novo.',
      );
      return;
    }
    if (sent?.acceptanceToken && session) {
      setAcceptanceLink(
        buildAcceptanceLink(
          window.location.origin,
          'proposta',
          session.tenantSlug,
          sent.acceptanceToken,
        ),
      );
    }
  }

  async function convert() {
    setBusy(true);
    const result = await apiFetch<ServiceOrder>(`/proposals/${id}/convert-to-service-order`, {
      method: 'POST',
      body: {
        assignedToId: assignedToId || undefined,
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : undefined,
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.push(`/ordens-servico/${result.data.id}`);
  }

  async function downloadPdf() {
    if (!proposal) return;
    const result = await apiDownloadBlob(`/proposals/${id}/pdf`);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    saveBlob(result.data, `${proposal.number ?? 'proposta'}.pdf`);
  }

  if (!proposal && !error) {
    return (
      <>
        <PageHeader eyebrow="Comercial" title="Proposta" description="Carregando…" />
        <LoadingState />
      </>
    );
  }
  if (!proposal) {
    return (
      <>
        <PageHeader
          eyebrow="Comercial"
          title="Proposta"
          description="Detalhe da proposta"
          action={
            <Link href="/propostas" className="btn-ghost">
              Voltar
            </Link>
          }
        />
        <ErrorState message={error ?? 'Proposta não encontrada'} />
      </>
    );
  }

  const sellable = proposal.items.filter((item) => item.kind !== 'OPTIONAL');
  const optionals = proposal.items.filter((item) => item.kind === 'OPTIONAL');

  return (
    <>
      <PageHeader
        eyebrow={`Comercial · ${proposal.number ?? ''}`}
        title={proposal.title}
        description={`${clientLabel(proposal)} · criada em ${formatDate(proposal.createdAt)}${proposal.createdBy ? ` por ${proposal.createdBy.name}` : ''}`}
        action={
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Link href="/propostas" className="btn-ghost">
              Voltar
            </Link>
            <button type="button" className="btn-ghost" onClick={() => void downloadPdf()}>
              Baixar PDF
            </button>
            {proposal.serviceOrder ? (
              <Link href={`/ordens-servico/${proposal.serviceOrder.id}`} className="btn-primary">
                Abrir {proposal.serviceOrder.number ?? 'OS'}
              </Link>
            ) : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-3">
          <ErrorState message={error} />
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge
          label={PROPOSAL_STATUS_LABEL[proposal.status] ?? proposal.status}
          tone={statusTone(proposal.status)}
        />
        {proposal.status === 'SENT' ? (
          <span className="text-xs text-smoke">
            Enviada em {formatDateTime(proposal.sentAt)} · link válido até{' '}
            {formatDateTime(proposal.acceptanceTokenExpiresAt)}
          </span>
        ) : null}
        {proposal.status === 'ACCEPTED' ? (
          <span className="text-xs text-smoke">
            Aceita por {proposal.acceptedByName ?? 'cliente'} em{' '}
            {formatDateTime(proposal.acceptedAt)}
          </span>
        ) : null}
        {proposal.status === 'REJECTED' ? (
          <span className="text-xs text-smoke">
            Recusada em {formatDateTime(proposal.rejectedAt)}
            {proposal.rejectionReason ? ` — ${proposal.rejectionReason}` : ''}
          </span>
        ) : null}
      </div>

      {proposal.missingClientFields && proposal.missingClientFields.length > 0 ? (
        <p className="mb-4 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-bone">
          Dados do cliente incompletos — falta informar:{' '}
          {proposal.missingClientFields
            .map((field) => CLIENT_FIELD_LABEL[field] ?? field)
            .join(', ')}
          . Sem completar, a proposta não vai para aprovação nem para o cliente.
        </p>
      ) : null}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card-panel">
          <p className="text-xs uppercase tracking-wide text-faint">Investimento total</p>
          <p className="mt-1 font-display text-2xl text-flame">{formatBrl(proposal.totalValue)}</p>
          <p className="mt-1 text-xs text-smoke">
            Equip. {formatBrl(proposal.subtotalEquipment)} · Serviços{' '}
            {formatBrl(proposal.subtotalServices)}
            {money(proposal.optionalsTotal) > 0
              ? ` · Opcionais aceitos ${formatBrl(proposal.optionalsTotal)}`
              : ''}
            {money(proposal.discountValue) > 0
              ? ` · Desconto -${formatBrl(proposal.discountValue)}`
              : ''}
          </p>
        </div>
        {proposal.marginValue !== undefined ? (
          <div className="card-panel">
            <p className="text-xs uppercase tracking-wide text-faint">Margem (interna)</p>
            <p className="mt-1 font-display text-2xl text-bone">
              {formatBrl(proposal.marginValue)}
            </p>
            <p className="mt-1 text-xs text-smoke">
              Custo {formatBrl(proposal.totalCost)}
              {proposal.marginPercent !== null && proposal.marginPercent !== undefined
                ? ` · ${money(proposal.marginPercent).toLocaleString('pt-BR')}%`
                : ''}
              {' · só diretor/gestor/comercial veem'}
            </p>
          </div>
        ) : null}
        <div className="card-panel">
          <p className="text-xs uppercase tracking-wide text-faint">Validade</p>
          <p className="mt-1 font-display text-2xl text-bone">{formatDate(proposal.validUntil)}</p>
          <p className="mt-1 text-xs text-smoke">
            {proposal.paymentTerms ?? 'Pagamento a combinar'}
          </p>
        </div>
        <div className="card-panel">
          <p className="text-xs uppercase tracking-wide text-faint">Cliente</p>
          <p className="mt-1 text-base font-medium text-bone">{clientLabel(proposal)}</p>
          <p className="mt-1 text-xs text-smoke">
            {[
              proposal.clientDocument,
              proposal.clientContactName ?? proposal.contact?.name,
              proposal.clientPhone ?? proposal.contact?.phone,
              proposal.clientWhatsapp,
              proposal.clientEmail ?? proposal.contact?.email,
            ]
              .filter(Boolean)
              .join(' · ') || 'Dados do cliente não informados'}
          </p>
          {paymentSummary(proposal) ? (
            <p className="mt-1 text-xs text-smoke">{paymentSummary(proposal)}</p>
          ) : null}
          {formatClientAddress(proposal) ? (
            <p className="mt-1 text-xs text-smoke">{formatClientAddress(proposal)}</p>
          ) : null}
          {proposal.lead ? (
            <Link
              href={`/leads/${proposal.lead.id}`}
              className="mt-1 inline-block text-xs text-flame underline"
            >
              Lead de origem
            </Link>
          ) : null}
        </div>
      </div>

      {acceptanceLink ? (
        <div className="mb-4">
          <AcceptanceLinkBox
            link={acceptanceLink}
            message={acceptanceMessage('proposta', proposal.number, acceptanceLink)}
            phone={proposal.clientWhatsapp ?? proposal.clientPhone ?? proposal.contact?.phone}
            email={proposal.clientEmail ?? proposal.contact?.email}
            subject={`Proposta ${proposal.number ?? ''} — Inova TI`}
            expiresAt={proposal.acceptanceTokenExpiresAt}
          />
        </div>
      ) : null}

      {/* Ações do fluxo — quem pode é o backend; aqui só apresentação */}
      <div className="card-panel mb-4 space-y-3">
        <h2 className="font-display text-lg text-bone">Próximo passo</h2>
        {proposal.status === 'DRAFT' && isCommercial ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={editing ? () => setEditing(false) : startEditing}
            >
              {editing ? 'Cancelar edição' : 'Editar rascunho'}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void action(`/proposals/${id}/submit-approval`)}
            >
              Enviar para aprovação do diretor
            </button>
          </div>
        ) : null}
        {proposal.status === 'PENDING_APPROVAL' ? (
          isDirector ? (
            <div className="space-y-2">
              <p className="text-sm text-smoke">
                Diretor: confira itens, desconto ({formatBrl(proposal.discountValue)}) e margem
                {proposal.marginValue !== undefined
                  ? ` (${formatBrl(proposal.marginValue)})`
                  : ''}{' '}
                antes de aprovar.
              </p>
              <input
                className="input-field"
                placeholder="Observação da aprovação/devolução (interna)"
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void action(`/proposals/${id}/approve`, { note: approvalNote || undefined })
                  }
                >
                  Aprovar proposta, desconto e margem
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy}
                  onClick={() =>
                    void action(`/proposals/${id}/return`, { note: approvalNote || undefined })
                  }
                >
                  Devolver para ajuste
                </button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-smoke">
              Aguardando o diretor aprovar proposta, desconto e margem. O cliente ainda não recebeu
              nada.
            </p>
          )
        ) : null}
        {proposal.approvalNote ? (
          <p className="text-xs text-smoke">
            Observação interna da aprovação: {proposal.approvalNote}
          </p>
        ) : null}
        {proposal.status === 'APPROVED' && isCommercial ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void sendToClient()}
            >
              Gerar link e enviar ao cliente
            </button>
            {isDirector ? (
              <>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy}
                  onClick={editingClient ? () => setEditingClient(false) : startEditingClient}
                >
                  {editingClient ? 'Cancelar' : 'Editar dados do cliente'}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy}
                  onClick={() => void action(`/proposals/${id}/return`, {})}
                >
                  Devolver para rascunho (editar valores)
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {proposal.status === 'APPROVED' && isDirector ? (
          <p className="text-xs text-smoke">
            Diretor: em proposta aprovada só os dados do cliente podem ser completados; valores e
            condições estão congelados. Para mudar valores, devolva para rascunho e reaprove.
          </p>
        ) : null}
        {proposal.status === 'SENT' && isCommercial ? (
          <div className="space-y-2">
            <p className="text-sm text-smoke">
              Aguardando o cliente aceitar ou recusar pelo link. Perdeu o link? Gere outro — o
              anterior deixa de funcionar.
            </p>
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => void sendToClient()}
            >
              Reenviar link (gera novo)
            </button>
          </div>
        ) : null}
        {proposal.status === 'ACCEPTED' && isCommercial && !proposal.serviceOrder ? (
          <div className="space-y-3">
            <p className="text-sm text-smoke">
              Cliente aceitou por {formatBrl(proposal.totalValue)}. Converter cria a OS com esse
              valor aprovado travado (só o diretor altera depois).
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Técnico responsável">
                <select
                  className="input-field"
                  value={assignedToId}
                  onChange={(e) => setAssignedToId(e.target.value)}
                >
                  <option value="">Definir depois</option>
                  {technicians.map((tech) => (
                    <option key={tech.id} value={tech.id}>
                      {tech.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Data prevista">
                <input
                  className="input-field"
                  type="datetime-local"
                  value={scheduledFor}
                  onChange={(e) => setScheduledFor(e.target.value)}
                />
              </Field>
            </div>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void convert()}
            >
              Converter em ordem de serviço
            </button>
          </div>
        ) : null}
        {(proposal.status === 'REJECTED' ||
          proposal.status === 'EXPIRED' ||
          proposal.status === 'CANCELLED') && (
          <p className="text-sm text-smoke">
            Proposta encerrada. Para retomar, crie uma nova proposta a partir do lead.
          </p>
        )}
      </div>

      {editingClient ? (
        <form className="card-panel mb-4 space-y-4" onSubmit={(e) => void saveClient(e)}>
          <h2 className="font-display text-lg text-bone">Dados do cliente (proposta aprovada)</h2>
          <ClientDataFields value={clientData} onChange={setClientData} />
          <ClientAddressFields value={clientAddress} onChange={setClientAddress} />
          {!proposal.paymentMethod ? (
            <PaymentFields value={payment} onChange={setPayment} canEditFee={canEditFee} />
          ) : (
            <p className="text-xs text-smoke">
              Pagamento já definido: {paymentSummary(proposal) ?? '—'}
            </p>
          )}
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Salvando…' : 'Salvar dados do cliente'}
          </button>
        </form>
      ) : null}

      {editing ? (
        <form className="card-panel mb-4 space-y-4" onSubmit={(e) => void save(e)}>
          <h2 className="font-display text-lg text-bone">Editar rascunho</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Título *">
              <input
                className="input-field"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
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
              />
            </Field>
            <Field label="Prazo de execução">
              <input
                className="input-field"
                value={executionDeadline}
                onChange={(e) => setExecutionDeadline(e.target.value)}
                placeholder="Ex.: 5 dias úteis após o aceite"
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
            <Field label="Fora do escopo">
              <textarea
                className="input-field min-h-[4rem]"
                value={outOfScope}
                onChange={(e) => setOutOfScope(e.target.value)}
              />
            </Field>
            <Field label="Cronograma resumido">
              <textarea
                className="input-field min-h-[4rem]"
                value={scheduleSummary}
                onChange={(e) => setScheduleSummary(e.target.value)}
              />
            </Field>
            <Field label="Garantia (texto)">
              <textarea
                className="input-field min-h-[4rem]"
                value={warrantyTerms}
                onChange={(e) => setWarrantyTerms(e.target.value)}
              />
            </Field>
            <Field label="Desconto (R$)">
              <input
                className="input-field"
                inputMode="decimal"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </Field>
          </div>
          <ClientDataFields value={clientData} onChange={setClientData} />
          <ClientAddressFields value={clientAddress} onChange={setClientAddress} />
          <PaymentFields value={payment} onChange={setPayment} canEditFee={canEditFee} />
          {proposal.paymentSimulation?.companyNet ? (
            <p className="text-xs text-smoke">
              Simulação do backend: total do cliente{' '}
              {formatBrl(proposal.paymentSimulation.customerTotal)} · líquido da empresa{' '}
              {formatBrl(proposal.paymentSimulation.companyNet)}
              {proposal.paymentSimulation.feeValue
                ? ` · taxa ${formatBrl(proposal.paymentSimulation.feeValue)}`
                : ''}
            </p>
          ) : null}
          <ItemsEditor items={draftItems} onChange={setDraftItems} kinds={KINDS} showCost />
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Salvando…' : 'Salvar rascunho'}
          </button>
        </form>
      ) : (
        <>
          {(proposal.objective || proposal.scope || proposal.outOfScope) && (
            <div className="card-panel mb-4 space-y-2 text-sm text-bone">
              <h2 className="font-display text-lg">Objetivo e escopo</h2>
              {proposal.objective ? (
                <p>
                  <span className="text-smoke">Objetivo:</span> {proposal.objective}
                </p>
              ) : null}
              {proposal.scope ? (
                <p>
                  <span className="text-smoke">Escopo:</span> {proposal.scope}
                </p>
              ) : null}
              {proposal.outOfScope ? (
                <p>
                  <span className="text-smoke">Fora do escopo:</span> {proposal.outOfScope}
                </p>
              ) : null}
              {proposal.scheduleSummary ? (
                <p>
                  <span className="text-smoke">Cronograma:</span> {proposal.scheduleSummary}
                </p>
              ) : null}
              {proposal.executionDeadline ? (
                <p>
                  <span className="text-smoke">Prazo:</span> {proposal.executionDeadline}
                </p>
              ) : null}
            </div>
          )}
          <div className="card-panel table-scroll mb-4">
            <h2 className="mb-3 font-display text-lg text-bone">Investimento</h2>
            <table className="w-full min-w-[36rem] text-left text-sm text-bone">
              <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
                <tr>
                  <th className="py-2 pr-4 font-medium">Item</th>
                  <th className="py-2 pr-4 font-medium">Qtd</th>
                  <th className="py-2 pr-4 font-medium">Valor unit.</th>
                  {proposal.marginValue !== undefined ? (
                    <th className="py-2 pr-4 font-medium">Custo (interno)</th>
                  ) : null}
                  <th className="py-2 font-medium">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sellable.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2 pr-4">
                      {item.description}
                      <span className="block text-xs text-smoke">
                        {PROPOSAL_ITEM_KIND_LABEL[item.kind]}
                      </span>
                    </td>
                    <td className="py-2 pr-4">{money(item.quantity).toLocaleString('pt-BR')}</td>
                    <td className="py-2 pr-4">{formatBrl(item.unitValue)}</td>
                    {proposal.marginValue !== undefined ? (
                      <td className="py-2 pr-4 text-smoke">
                        {item.unitCost != null ? formatBrl(item.unitCost) : '—'}
                      </td>
                    ) : null}
                    <td className="py-2">{formatBrl(item.totalValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {optionals.length > 0 ? (
              <>
                <h3 className="mb-2 mt-4 text-sm font-medium text-bone">
                  Itens opcionais (fora do total até o aceite)
                </h3>
                <ul className="space-y-1 text-sm text-smoke">
                  {optionals.map((item) => (
                    <li key={item.id}>
                      {item.optionalAccepted ? '✓ Aceito — ' : ''}
                      {money(item.quantity).toLocaleString('pt-BR')} x {item.description} ·{' '}
                      {formatBrl(item.totalValue)}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
