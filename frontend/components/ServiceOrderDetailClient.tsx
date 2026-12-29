'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AcceptanceLinkBox,
  ClientAddressFields,
  Field,
  ItemsEditor,
  itemDraftsToPayload,
  type ItemDraft,
} from '@/components/DocumentShared';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { apiDownloadBlob, apiFetch, apiUploadForm, saveBlob } from '@/lib/api';
import { getSession } from '@/lib/auth';
import {
  acceptanceMessage,
  buildAcceptanceLink,
  CHECKLIST_FIELDS,
  clientAddressDraft,
  clientAddressPayload,
  clientLabel,
  emptyClientAddress,
  formatClientAddress,
  ENTRY_STATUS_LABEL,
  formatBrl,
  formatDate,
  formatDateTime,
  LOCATION_LABEL,
  money,
  PAYMENT_METHOD_LABEL,
  PRIORITY_LABEL,
  SERVICE_ORDER_AREAS,
  SERVICE_ORDER_ITEM_KIND_LABEL,
  SERVICE_ORDER_STATUS_LABEL,
  SERVICE_ORDER_TYPE_LABEL,
  statusTone,
  type ServiceOrder,
  type ServiceOrderChecklist,
} from '@/lib/documents';

const KINDS = Object.entries(SERVICE_ORDER_ITEM_KIND_LABEL).map(([value, label]) => ({
  value,
  label,
}));

type Technician = { id: string; name: string; role: string };

export function ServiceOrderDetailClient() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const [order, setOrder] = useState<ServiceOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acceptanceLink, setAcceptanceLink] = useState<string | null>(null);
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const photoInput = useRef<HTMLInputElement>(null);

  // Execução (técnico/gestor/diretor)
  const [diagnosis, setDiagnosis] = useState('');
  const [observations, setObservations] = useState('');
  const [checklist, setChecklist] = useState<ServiceOrderChecklist>({});
  const [executionStatus, setExecutionStatus] = useState('');

  // Registro de atendimento
  const [entryStatus, setEntryStatus] = useState('COMPLETED');
  const [entryNotes, setEntryNotes] = useState('');
  const [arrivedAt, setArrivedAt] = useState('');
  const [leftAt, setLeftAt] = useState('');

  // Edição comercial
  const [editing, setEditing] = useState(false);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [title, setTitle] = useState('');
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
  const [dueDate, setDueDate] = useState('');
  const [warrantyDays, setWarrantyDays] = useState('');
  const [clientAddress, setClientAddress] = useState(emptyClientAddress());
  const [draftItems, setDraftItems] = useState<ItemDraft[]>([]);

  const session = getSession();
  const role = session?.role ?? '';
  const isDirector = role === 'ADMIN' || role === 'SUPER_ADMIN';
  const isCommercial = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'].includes(role);
  const canExecute = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SUPPORT'].includes(role);
  // Spec 050 (só apresentação; backend nega): VIEWER sem foto nem PDF da OS.
  const canSeePhotosAndPdf = role !== 'VIEWER';

  const applyOrder = useCallback((data: ServiceOrder) => {
    setOrder(data);
    setDiagnosis(data.diagnosis ?? '');
    setObservations(data.observations ?? '');
    setChecklist(data.checklist ?? {});
    setExecutionStatus(data.status);
  }, []);

  const load = useCallback(async () => {
    const result = await apiFetch<ServiceOrder>(`/service-orders/${id}`);
    if (!result.ok) {
      setError(result.error.message);
      setOrder(null);
      return;
    }
    setError(null);
    applyOrder(result.data);
  }, [id, applyOrder]);

  useEffect(() => {
    void load();
  }, [load]);

  // Fotos exigem login: baixa como blob e exibe via object URL.
  useEffect(() => {
    if (!order) return;
    let cancelled = false;
    const created: string[] = [];
    void (async () => {
      const next: Record<string, string> = {};
      for (const path of order.photoUrls) {
        if (!path.startsWith('/service-orders/')) continue;
        const result = await apiDownloadBlob(path);
        if (result.ok) {
          const url = URL.createObjectURL(result.data);
          created.push(url);
          next[path] = url;
        }
      }
      if (!cancelled) setPhotoUrls(next);
    })();
    return () => {
      cancelled = true;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [order?.photoUrls.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveExecution(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<ServiceOrder>(`/service-orders/${id}/execution`, {
      method: 'PATCH',
      body: {
        diagnosis: diagnosis.trim() || undefined,
        observations: observations.trim() || undefined,
        checklist,
        status: executionStatus || undefined,
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    applyOrder(result.data);
  }

  async function addEntry(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<ServiceOrder>(`/service-orders/${id}/entries`, {
      method: 'POST',
      body: {
        status: entryStatus,
        notes: entryNotes.trim() || undefined,
        arrivedAt: arrivedAt ? new Date(arrivedAt).toISOString() : undefined,
        leftAt: leftAt ? new Date(leftAt).toISOString() : undefined,
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setEntryNotes('');
    setArrivedAt('');
    setLeftAt('');
    applyOrder(result.data);
  }

  async function uploadPhoto(file: File) {
    setBusy(true);
    const form = new FormData();
    form.append('photo', file);
    const result = await apiUploadForm<ServiceOrder>(`/service-orders/${id}/photos`, form);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    applyOrder(result.data);
  }

  function startEditing() {
    if (!order) return;
    setTitle(order.title);
    setAssignedToId(order.assignedToId ?? '');
    setType(order.type);
    setPriority(order.priority);
    setLocation(order.location);
    setAreas(order.areas ?? []);
    setProblem(order.problem ?? '');
    setScheduledFor(order.scheduledFor ? order.scheduledFor.slice(0, 16) : '');
    setTravelValue(String(money(order.travelValue)));
    setDiscountValue(String(money(order.discountValue)));
    setPaymentMethod(order.paymentMethod ?? '');
    setPixKey(order.pixKey ?? '');
    setPixBeneficiary(order.pixBeneficiary ?? '');
    setDueDate(order.dueDate ? order.dueDate.slice(0, 10) : '');
    setWarrantyDays(order.warrantyDays === null ? '' : String(order.warrantyDays));
    setClientAddress(clientAddressDraft(order));
    setDraftItems(
      order.items.map((item) => ({
        kind: item.kind,
        description: item.description,
        quantity: String(money(item.quantity)),
        unitValue: String(money(item.unitValue)),
        unitCost:
          item.unitCost === null || item.unitCost === undefined ? '' : String(money(item.unitCost)),
        brandModel: item.brandModel ?? '',
        serialNumber: item.serialNumber ?? '',
        accessories: item.accessories ?? '',
      })),
    );
    setEditing(true);
    void (async () => {
      const result = await apiFetch<Technician[]>('/service-orders/technicians');
      if (result.ok) setTechnicians(result.data);
    })();
  }

  async function saveCommercial(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await apiFetch<ServiceOrder>(`/service-orders/${id}`, {
      method: 'PATCH',
      body: {
        title: title.trim(),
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
        dueDate: dueDate ? new Date(`${dueDate}T23:59:59`).toISOString() : undefined,
        warrantyDays: warrantyDays ? Number(warrantyDays) : undefined,
        items: itemDraftsToPayload(draftItems, true),
      },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    setEditing(false);
    applyOrder(result.data);
  }

  async function sendAcceptance() {
    setBusy(true);
    const result = await apiFetch<ServiceOrder>(`/service-orders/${id}/send-acceptance`, {
      method: 'POST',
      body: {},
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    applyOrder(result.data);
    if (result.data.idempotencyReplayed) {
      setError(
        'Esta tentativa já tinha gerado o link de aceite (ele continua válido). Se não copiou, clique em enviar novamente para gerar um link novo.',
      );
      return;
    }
    if (result.data.acceptanceToken && session) {
      setAcceptanceLink(
        buildAcceptanceLink(
          window.location.origin,
          'os',
          session.tenantSlug,
          result.data.acceptanceToken,
        ),
      );
    }
  }

  async function downloadPdf() {
    if (!order) return;
    const result = await apiDownloadBlob(`/service-orders/${id}/pdf`);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    saveBlob(result.data, `${order.number ?? 'ordem-de-servico'}.pdf`);
  }

  if (!order && !error) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Ordem de serviço" description="Carregando…" />
        <LoadingState />
      </>
    );
  }
  if (!order) {
    return (
      <>
        <PageHeader
          eyebrow="Operação"
          title="Ordem de serviço"
          description="Detalhe da OS"
          action={
            <Link href="/ordens-servico" className="btn-ghost">
              Voltar
            </Link>
          }
        />
        <ErrorState message={error ?? 'OS não encontrada'} />
      </>
    );
  }

  const services = order.items.filter((item) => item.kind === 'SERVICE');
  const materials = order.items.filter((item) => item.kind === 'MATERIAL');
  const equipment = order.items.filter((item) => item.kind === 'EQUIPMENT');
  const fromProposal = Boolean(order.proposalId && order.approvedTotalValue !== null);

  return (
    <>
      <PageHeader
        eyebrow={`Operação · ${order.number ?? ''}`}
        title={order.title}
        description={`${clientLabel(order)} · técnico ${order.assignedTo?.name ?? 'a definir'} · previsão ${formatDate(order.scheduledFor)}`}
        action={
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Link href="/ordens-servico" className="btn-ghost">
              Voltar
            </Link>
            {canSeePhotosAndPdf ? (
              <button type="button" className="btn-ghost" onClick={() => void downloadPdf()}>
                Baixar PDF
              </button>
            ) : null}
            {order.proposal ? (
              <Link href={`/propostas/${order.proposal.id}`} className="btn-ghost">
                Proposta {order.proposal.number ?? ''}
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
          label={SERVICE_ORDER_STATUS_LABEL[order.status] ?? order.status}
          tone={statusTone(order.status)}
        />
        <span className="text-xs text-smoke">
          {SERVICE_ORDER_TYPE_LABEL[order.type] ?? order.type} · Prioridade{' '}
          {PRIORITY_LABEL[order.priority] ?? order.priority} ·{' '}
          {LOCATION_LABEL[order.location] ?? order.location}
          {order.areas?.length ? ` · ${order.areas.join(', ')}` : ''}
        </span>
        {order.status === 'DELIVERED' && order.acceptedByName ? (
          <span className="text-xs text-smoke">
            Aceita por {order.acceptedByName} em {formatDateTime(order.acceptedAt)}
          </span>
        ) : null}
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card-panel">
          <p className="text-xs uppercase tracking-wide text-faint">Valor total</p>
          <p className="mt-1 font-display text-2xl text-flame">{formatBrl(order.totalValue)}</p>
          <p className="mt-1 text-xs text-smoke">
            Mão de obra {formatBrl(order.laborTotal)} · Materiais {formatBrl(order.materialsTotal)}
            {money(order.travelValue) > 0 ? ` · Deslocamento ${formatBrl(order.travelValue)}` : ''}
            {money(order.discountValue) > 0 ? ` · Desconto -${formatBrl(order.discountValue)}` : ''}
          </p>
          {fromProposal ? (
            <p className="mt-1 text-xs text-warn">
              Valor aprovado pelo cliente: {formatBrl(order.approvedTotalValue)} — só o diretor
              altera{isDirector ? ' (você)' : ''}.
            </p>
          ) : null}
        </div>
        {order.marginValue !== undefined ? (
          <div className="card-panel">
            <p className="text-xs uppercase tracking-wide text-faint">Margem (interna)</p>
            <p className="mt-1 font-display text-2xl text-bone">{formatBrl(order.marginValue)}</p>
            <p className="mt-1 text-xs text-smoke">
              Custo {formatBrl(order.totalCost)} · só diretor/gestor/comercial veem
            </p>
          </div>
        ) : null}
        <div className="card-panel">
          <p className="text-xs uppercase tracking-wide text-faint">Pagamento</p>
          <p className="mt-1 text-base font-medium text-bone">
            {order.paymentMethod
              ? (PAYMENT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod)
              : 'A definir'}
          </p>
          <p className="mt-1 text-xs text-smoke">
            {[
              order.pixKey ? `PIX ${order.pixKey}` : null,
              order.pixBeneficiary,
              order.dueDate ? `vence ${formatDate(order.dueDate)}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Sem dados de pagamento'}
          </p>
        </div>
        <div className="card-panel">
          <p className="text-xs uppercase tracking-wide text-faint">Cliente</p>
          <p className="mt-1 text-base font-medium text-bone">{clientLabel(order)}</p>
          <p className="mt-1 text-xs text-smoke">
            {[
              order.clientDocument,
              order.clientContactName ?? order.contact?.name,
              order.clientPhone ?? order.contact?.phone,
              order.clientWhatsapp,
              order.clientEmail ?? order.contact?.email,
            ]
              .filter(Boolean)
              .join(' · ') || 'Dados do cliente não informados'}
          </p>
          {formatClientAddress(order) ? (
            <p className="mt-1 text-xs text-smoke">{formatClientAddress(order)}</p>
          ) : null}
          {order.warrantyDays !== null ? (
            <p className="mt-1 text-xs text-smoke">
              Garantia dos serviços: {order.warrantyDays} dias
            </p>
          ) : null}
        </div>
      </div>

      {acceptanceLink ? (
        <div className="mb-4">
          <AcceptanceLinkBox
            link={acceptanceLink}
            message={acceptanceMessage('os', order.number, acceptanceLink)}
            phone={order.contact?.phone}
            email={order.contact?.email}
            subject={`Ordem de serviço ${order.number ?? ''} — Inova TI`}
            expiresAt={order.acceptanceTokenExpiresAt}
          />
        </div>
      ) : null}

      {order.problem ? (
        <div className="card-panel mb-4 text-sm text-bone">
          <h2 className="mb-1 font-display text-lg">Problema relatado</h2>
          <p>{order.problem}</p>
        </div>
      ) : null}

      {equipment.length > 0 ? (
        <div className="card-panel table-scroll mb-4">
          <h2 className="mb-3 font-display text-lg text-bone">Equipamento(s)</h2>
          <table className="w-full min-w-[32rem] text-left text-sm text-bone">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
              <tr>
                <th className="py-2 pr-4 font-medium">Equipamento</th>
                <th className="py-2 pr-4 font-medium">Marca / modelo</th>
                <th className="py-2 pr-4 font-medium">Nº série / patrimônio</th>
                <th className="py-2 font-medium">Acessórios</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {equipment.map((item) => (
                <tr key={item.id}>
                  <td className="py-2 pr-4">{item.description}</td>
                  <td className="py-2 pr-4 text-smoke">{item.brandModel ?? '—'}</td>
                  <td className="py-2 pr-4 text-smoke">{item.serialNumber ?? '—'}</td>
                  <td className="py-2 text-smoke">{item.accessories ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {(services.length > 0 || materials.length > 0) && (
        <div className="card-panel table-scroll mb-4">
          <h2 className="mb-3 font-display text-lg text-bone">Serviços e materiais</h2>
          <table className="w-full min-w-[32rem] text-left text-sm text-bone">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
              <tr>
                <th className="py-2 pr-4 font-medium">Descrição</th>
                <th className="py-2 pr-4 font-medium">Qtd</th>
                <th className="py-2 pr-4 font-medium">Valor unit.</th>
                <th className="py-2 font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[...services, ...materials].map((item) => (
                <tr key={item.id}>
                  <td className="py-2 pr-4">
                    {item.description}
                    <span className="block text-xs text-smoke">
                      {SERVICE_ORDER_ITEM_KIND_LABEL[item.kind]}
                    </span>
                  </td>
                  <td className="py-2 pr-4">{money(item.quantity).toLocaleString('pt-BR')}</td>
                  <td className="py-2 pr-4">{formatBrl(item.unitValue)}</td>
                  <td className="py-2">{formatBrl(item.totalValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canExecute && order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? (
        <form className="card-panel mb-4 space-y-4" onSubmit={(e) => void saveExecution(e)}>
          <h2 className="font-display text-lg text-bone">Execução</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Diagnóstico técnico">
              <textarea
                className="input-field min-h-[5rem]"
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
                placeholder="Causa identificada e o que foi feito"
              />
            </Field>
            <Field label="Observações">
              <textarea
                className="input-field min-h-[5rem]"
                value={observations}
                onChange={(e) => setObservations(e.target.value)}
              />
            </Field>
          </div>
          <div>
            <p className="mb-2 text-sm text-smoke">Checklist de qualidade</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {CHECKLIST_FIELDS.map((field) => (
                <label key={field.key} className="flex items-center gap-2 text-sm text-bone">
                  <input
                    type="checkbox"
                    checked={Boolean(checklist[field.key])}
                    onChange={(e) =>
                      setChecklist((current) => ({ ...current, [field.key]: e.target.checked }))
                    }
                  />
                  {field.label}
                </label>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field label="Situação da execução">
              <select
                className="input-field"
                value={executionStatus}
                onChange={(e) => setExecutionStatus(e.target.value)}
              >
                {Object.entries(SERVICE_ORDER_STATUS_LABEL)
                  .filter(([value]) => value !== 'DELIVERED')
                  .map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
              </select>
            </Field>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Salvando…' : 'Salvar execução'}
            </button>
          </div>
          <p className="text-xs text-faint">
            Transições inválidas são recusadas pelo sistema. Concluir a OS libera o envio do aceite
            ao cliente.
          </p>
        </form>
      ) : order.diagnosis || order.observations ? (
        <div className="card-panel mb-4 space-y-2 text-sm text-bone">
          <h2 className="font-display text-lg">Execução</h2>
          {order.diagnosis ? (
            <p>
              <span className="text-smoke">Diagnóstico:</span> {order.diagnosis}
            </p>
          ) : null}
          {order.observations ? (
            <p>
              <span className="text-smoke">Observações:</span> {order.observations}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="card-panel mb-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg text-bone">Fotos antes/depois</h2>
          {canExecute && order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? (
            <>
              <input
                ref={photoInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadPhoto(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={busy}
                onClick={() => photoInput.current?.click()}
              >
                Enviar foto (JPEG/PNG/WebP, até 8 MB)
              </button>
            </>
          ) : null}
        </div>
        {!canSeePhotosAndPdf ? (
          <p className="text-sm text-smoke">Fotos não disponíveis para o papel somente leitura.</p>
        ) : order.photoUrls.length === 0 ? (
          <p className="text-sm text-smoke">Nenhuma foto registrada ainda.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {order.photoUrls.map((path) =>
              photoUrls[path] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={path}
                  src={photoUrls[path]}
                  alt="Foto da ordem de serviço"
                  className="aspect-square w-full rounded-md border border-line object-cover"
                />
              ) : (
                <div
                  key={path}
                  className="flex aspect-square items-center justify-center rounded-md border border-line text-xs text-faint"
                >
                  Carregando foto…
                </div>
              ),
            )}
          </div>
        )}
      </div>

      <div className="card-panel mb-4 space-y-3">
        <h2 className="font-display text-lg text-bone">Registro de atendimento</h2>
        {order.entries.length === 0 ? (
          <p className="text-sm text-smoke">Nenhum registro ainda.</p>
        ) : (
          <ul className="space-y-2 text-sm text-bone">
            {order.entries.map((entry) => (
              <li key={entry.id} className="rounded-md border border-line bg-void p-3">
                <span className="font-medium">
                  {ENTRY_STATUS_LABEL[entry.status] ?? entry.status}
                </span>
                {' · '}
                {formatDate(entry.entryDate)}
                {entry.arrivedAt ? ` · chegada ${formatDateTime(entry.arrivedAt)}` : ''}
                {entry.leftAt ? ` · saída ${formatDateTime(entry.leftAt)}` : ''}
                {entry.notes ? <span className="block text-smoke">{entry.notes}</span> : null}
              </li>
            ))}
          </ul>
        )}
        {canExecute && order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? (
          <form
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => void addEntry(e)}
          >
            <Field label="Chegada">
              <input
                className="input-field"
                type="datetime-local"
                value={arrivedAt}
                onChange={(e) => setArrivedAt(e.target.value)}
              />
            </Field>
            <Field label="Saída">
              <input
                className="input-field"
                type="datetime-local"
                value={leftAt}
                onChange={(e) => setLeftAt(e.target.value)}
              />
            </Field>
            <Field label="Status">
              <select
                className="input-field"
                value={entryStatus}
                onChange={(e) => setEntryStatus(e.target.value)}
              >
                {Object.entries(ENTRY_STATUS_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Observação">
              <input
                className="input-field"
                value={entryNotes}
                onChange={(e) => setEntryNotes(e.target.value)}
              />
            </Field>
            <button type="submit" className="btn-ghost" disabled={busy}>
              Adicionar registro
            </button>
          </form>
        ) : null}
      </div>

      {isCommercial && order.status === 'COMPLETED' ? (
        <div className="card-panel mb-4 space-y-2">
          <h2 className="font-display text-lg text-bone">Aceite do cliente</h2>
          <p className="text-sm text-smoke">
            OS concluída: gere o link para o cliente conferir serviços, valores e aceitar. O aceite
            marca a OS como entregue.
          </p>
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void sendAcceptance()}
          >
            Gerar link de aceite
          </button>
        </div>
      ) : null}

      {isCommercial && order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? (
        editing ? (
          <form className="card-panel mb-4 space-y-4" onSubmit={(e) => void saveCommercial(e)}>
            <h2 className="font-display text-lg text-bone">Editar OS (comercial)</h2>
            {fromProposal && !isDirector ? (
              <p className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-bone">
                OS vinda de proposta aceita: o total de {formatBrl(order.approvedTotalValue)} está
                travado. Se a edição mudar o total, o sistema recusa — só o diretor pode alterar.
              </p>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Título *">
                <input
                  className="input-field"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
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
              <Field label="Tipo">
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
              <Field label="Problema relatado">
                <textarea
                  className="input-field min-h-[4rem]"
                  value={problem}
                  onChange={(e) => setProblem(e.target.value)}
                />
              </Field>
            </div>
            <ClientAddressFields value={clientAddress} onChange={setClientAddress} />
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
            <ItemsEditor
              items={draftItems}
              onChange={setDraftItems}
              kinds={KINDS}
              showCost
              withEquipmentFields
            />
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
              <Field label="Vencimento">
                <input
                  className="input-field"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </Field>
              <Field label="Chave PIX (desta OS)">
                <input
                  className="input-field"
                  value={pixKey}
                  onChange={(e) => setPixKey(e.target.value)}
                />
              </Field>
              <Field label="Favorecido PIX">
                <input
                  className="input-field"
                  value={pixBeneficiary}
                  onChange={(e) => setPixBeneficiary(e.target.value)}
                />
              </Field>
              <Field label="Garantia (dias)">
                <input
                  className="input-field"
                  inputMode="numeric"
                  value={warrantyDays}
                  onChange={(e) => setWarrantyDays(e.target.value)}
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? 'Salvando…' : 'Salvar OS'}
              </button>
              <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <button type="button" className="btn-ghost" onClick={startEditing}>
            Editar OS (comercial)
          </button>
        )
      ) : null}
    </>
  );
}
