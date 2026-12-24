'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ClientAddressFields,
  emptyItem,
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
  clientLabel,
  emptyClientAddress,
  formatBrl,
  formatDate,
  LOCATION_LABEL,
  PAYMENT_METHOD_LABEL,
  PRIORITY_LABEL,
  SERVICE_ORDER_AREAS,
  SERVICE_ORDER_ITEM_KIND_LABEL,
  SERVICE_ORDER_STATUS_LABEL,
  SERVICE_ORDER_TYPE_LABEL,
  statusTone,
  type ServiceOrder,
} from '@/lib/documents';

type LeadOption = { id: string; title: string };
type Technician = { id: string; name: string; role: string };

const KINDS = Object.entries(SERVICE_ORDER_ITEM_KIND_LABEL).map(([value, label]) => ({
  value,
  label,
}));

export function ServiceOrdersClient() {
  const router = useRouter();
  const [items, setItems] = useState<ServiceOrder[] | null>(null);
  const [leads, setLeads] = useState<LeadOption[]>([]);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  const [title, setTitle] = useState('');
  const [leadId, setLeadId] = useState('');
  const [assignedToId, setAssignedToId] = useState('');
  const [type, setType] = useState('OTHER');
  const [priority, setPriority] = useState('MEDIUM');
  const [location, setLocation] = useState('CLIENT_SITE');
  const [areas, setAreas] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [travelValue, setTravelValue] = useState('0');
  const [discountValue, setDiscountValue] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [pixKey, setPixKey] = useState('');
  const [pixBeneficiary, setPixBeneficiary] = useState('');
  const [warrantyDays, setWarrantyDays] = useState('');
  const [clientAddress, setClientAddress] = useState(emptyClientAddress());
  const [draftItems, setDraftItems] = useState<ItemDraft[]>([emptyItem('SERVICE')]);

  const role = getSession()?.role ?? '';
  const isCommercial = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'].includes(role);
  const isTechnician = role === 'SUPPORT';

  const load = useCallback(async () => {
    const result = await apiFetch<ServiceOrder[]>('/service-orders');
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
    if (!isCommercial) return;
    void (async () => {
      const [leadResult, techResult] = await Promise.all([
        apiFetch<LeadOption[] | ListEnvelope<LeadOption>>('/leads?pageSize=100'),
        apiFetch<Technician[]>('/service-orders/technicians'),
      ]);
      if (leadResult.ok) setLeads(unwrapList(leadResult.data));
      if (techResult.ok) setTechnicians(techResult.data);
    })();
    const params = new URLSearchParams(window.location.search);
    const fromLead = params.get('leadId');
    if (fromLead) {
      setLeadId(fromLead);
      setTitle(params.get('title') ?? '');
      setCreating(true);
    }
  }, [load, isCommercial]);

  const visible = useMemo(() => {
    return (items ?? []).filter((order) => {
      if (statusFilter && order.status !== statusFilter) return false;
      if (!search.trim()) return true;
      const haystack =
        `${order.number ?? ''} ${order.title} ${clientLabel(order)} ${order.assignedTo?.name ?? ''}`.toLowerCase();
      return haystack.includes(search.trim().toLowerCase());
    });
  }, [items, statusFilter, search]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<ServiceOrder>('/service-orders', {
      method: 'POST',
      body: {
        title: title.trim(),
        leadId: leadId || undefined,
        assignedToId: assignedToId || undefined,
        type,
        priority,
        location,
        areas,
        problem: problem.trim() || undefined,
        ...clientAddressPayload(clientAddress),
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : undefined,
        travelValue: Number(travelValue.replace(',', '.')) || 0,
        discountValue: Number(discountValue.replace(',', '.')) || 0,
        paymentMethod: paymentMethod || undefined,
        pixKey: pixKey.trim() || undefined,
        pixBeneficiary: pixBeneficiary.trim() || undefined,
        warrantyDays: warrantyDays ? Number(warrantyDays) : undefined,
        items: itemDraftsToPayload(draftItems, true),
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.push(`/ordens-servico/${result.data.id}`);
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Ordens de serviço"
        description={
          isTechnician
            ? 'Suas OS atribuídas: execute, registre diagnóstico, checklist e fotos. Valores e margem não aparecem para o técnico.'
            : 'OS de proposta aceita ou avulsa: classificação, execução do técnico, valores e aceite do cliente por link.'
        }
        action={
          isCommercial ? (
            <button type="button" className="btn-primary" onClick={() => setCreating((v) => !v)}>
              {creating ? 'Cancelar' : 'Nova OS'}
            </button>
          ) : undefined
        }
      />
      {error ? (
        <div className="mb-3">
          <ErrorState message={error} />
        </div>
      ) : null}

      {creating && isCommercial ? (
        <form className="card-panel mb-4 space-y-4" onSubmit={(e) => void create(e)}>
          <h2 className="font-display text-lg text-bone">Nova ordem de serviço</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Título *">
              <input
                className="input-field"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Instalação CFTV loja"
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
            <Field label="Tipo de atendimento">
              <select
                className="input-field"
                value={type}
                onChange={(e) => setType(e.target.value)}
              >
                {Object.entries(SERVICE_ORDER_TYPE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Prioridade">
              <select
                className="input-field"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Local">
              <select
                className="input-field"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
              >
                {Object.entries(LOCATION_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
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
            <Field label="Problema relatado / solicitação">
              <textarea
                className="input-field min-h-[4rem]"
                value={problem}
                onChange={(e) => setProblem(e.target.value)}
              />
            </Field>
          </div>
          <ClientAddressFields value={clientAddress} onChange={setClientAddress} />
          <div>
            <p className="mb-2 text-sm text-smoke">Áreas de atendimento</p>
            <div className="flex flex-wrap gap-2">
              {SERVICE_ORDER_AREAS.map((area) => (
                <label
                  key={area}
                  className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1.5 text-xs text-bone"
                >
                  <input
                    type="checkbox"
                    checked={areas.includes(area)}
                    onChange={(e) =>
                      setAreas((current) =>
                        e.target.checked ? [...current, area] : current.filter((a) => a !== area),
                      )
                    }
                  />
                  {area}
                </label>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm text-smoke">Serviços, materiais e equipamentos</p>
            <ItemsEditor
              items={draftItems}
              onChange={setDraftItems}
              kinds={KINDS}
              showCost
              withEquipmentFields
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Deslocamento (R$)">
              <input
                className="input-field"
                inputMode="decimal"
                value={travelValue}
                onChange={(e) => setTravelValue(e.target.value)}
              />
            </Field>
            <Field label="Desconto (R$)">
              <input
                className="input-field"
                inputMode="decimal"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
              />
            </Field>
            <Field label="Forma de pagamento">
              <select
                className="input-field"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
              >
                <option value="">A definir</option>
                {Object.entries(PAYMENT_METHOD_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Garantia dos serviços (dias)">
              <input
                className="input-field"
                inputMode="numeric"
                value={warrantyDays}
                onChange={(e) => setWarrantyDays(e.target.value)}
                placeholder="Ex.: 90"
              />
            </Field>
            <Field label="Chave PIX (desta OS)">
              <input
                className="input-field"
                value={pixKey}
                onChange={(e) => setPixKey(e.target.value)}
                placeholder="Preencha por OS; sem padrão gravado"
              />
            </Field>
            <Field label="Favorecido PIX">
              <input
                className="input-field"
                value={pixBeneficiary}
                onChange={(e) => setPixBeneficiary(e.target.value)}
              />
            </Field>
          </div>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Criando…' : 'Criar OS'}
          </button>
        </form>
      ) : null}

      <div className="mb-3 flex flex-col gap-2 sm:flex-row">
        <input
          className="input-field sm:max-w-xs"
          placeholder="Buscar por número, título, cliente ou técnico"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="input-field sm:max-w-xs"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">Todas as situações</option>
          {Object.entries(SERVICE_ORDER_STATUS_LABEL).map(([value, label]) => (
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
          title="Nenhuma ordem de serviço"
          description={
            isTechnician
              ? 'Nenhuma OS atribuída a você no momento.'
              : 'Converta uma proposta aceita ou crie uma OS avulsa.'
          }
          actionLabel={isCommercial ? 'Nova OS' : undefined}
          onAction={isCommercial ? () => setCreating(true) : undefined}
        />
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {visible.map((order) => (
              <EntityCard
                key={order.id}
                title={`${order.number ?? 'OS'} · ${order.title}`}
                badge={
                  <StatusBadge
                    label={SERVICE_ORDER_STATUS_LABEL[order.status] ?? order.status}
                    tone={statusTone(order.status)}
                  />
                }
                meta={
                  <p>
                    {clientLabel(order)} · {order.assignedTo?.name ?? 'Sem técnico'} ·{' '}
                    {formatDate(order.scheduledFor)}
                    {!isTechnician ? ` · ${formatBrl(order.totalValue)}` : ''}
                  </p>
                }
                actions={
                  <Link href={`/ordens-servico/${order.id}`} className="btn-ghost text-xs">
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
                  <th className="py-2 pr-4 font-medium">Técnico</th>
                  <th className="py-2 pr-4 font-medium">Previsão</th>
                  {!isTechnician ? <th className="py-2 pr-4 font-medium">Total</th> : null}
                  <th className="py-2 pr-4 font-medium">Situação</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((order) => (
                  <tr key={order.id} className="align-top">
                    <td className="py-3 pr-4 font-medium">{order.number ?? '—'}</td>
                    <td className="max-w-md break-words py-3 pr-4">
                      {order.title}
                      <span className="block text-xs text-smoke">{clientLabel(order)}</span>
                    </td>
                    <td className="py-3 pr-4 text-smoke">{order.assignedTo?.name ?? '—'}</td>
                    <td className="py-3 pr-4 text-smoke">{formatDate(order.scheduledFor)}</td>
                    {!isTechnician ? (
                      <td className="py-3 pr-4">{formatBrl(order.totalValue)}</td>
                    ) : null}
                    <td className="py-3 pr-4">
                      <StatusBadge
                        label={SERVICE_ORDER_STATUS_LABEL[order.status] ?? order.status}
                        tone={statusTone(order.status)}
                      />
                    </td>
                    <td className="py-3">
                      <Link href={`/ordens-servico/${order.id}`} className="btn-ghost text-xs">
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
