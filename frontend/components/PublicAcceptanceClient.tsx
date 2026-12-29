'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { apiDownloadBlob, apiFetch, saveBlob } from '@/lib/api';
import {
  CHECKLIST_FIELDS,
  clientLabel,
  ENTRY_STATUS_LABEL,
  formatBrl,
  formatClientAddress,
  formatDate,
  formatDateTime,
  LOCATION_LABEL,
  money,
  parseAcceptanceToken,
  PAYMENT_METHOD_LABEL,
  paymentSummary,
  PRIORITY_LABEL,
  proposalPreviewTotal,
  SERVICE_ORDER_ITEM_KIND_LABEL,
  SERVICE_ORDER_TYPE_LABEL,
  type Proposal,
  type ServiceOrder,
} from '@/lib/documents';

/**
 * Página pública de aceite (visual claro tipo A, identidade grafite/laranja
 * dos modelos v2). O token vem no fragmento da URL e só trafega no corpo das
 * chamadas. Nenhuma regra aqui: valores e aceite são do backend.
 */

function Section({
  number,
  title,
  children,
}: {
  number: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-8">
      <div className="mb-3 flex items-center gap-3">
        <span className="flex h-6 w-7 items-center justify-center rounded bg-[#F97316] text-xs font-bold text-white">
          {number}
        </span>
        <h2 className="text-sm font-bold uppercase tracking-wide text-[#1F2430]">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function InfoGrid({ entries }: { entries: { label: string; value: string }[] }) {
  const visible = entries.filter((entry) => entry.value.trim() !== '');
  if (visible.length === 0) return null;
  return (
    <dl className="grid gap-3 sm:grid-cols-3">
      {visible.map((entry) => (
        <div key={entry.label}>
          <dt className="text-[11px] font-bold uppercase tracking-wide text-[#6B7280]">
            {entry.label}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#111827]">{entry.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const lightInput =
  'w-full rounded-md border border-[#D1D5DB] bg-white px-3 py-2.5 text-base text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#F97316] focus:outline-none sm:text-sm';

export function PublicAcceptanceClient({
  kind,
  tenantSlug,
}: {
  kind: 'proposta' | 'os';
  tenantSlug: string;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [order, setOrder] = useState<ServiceOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'accepted' | 'rejected' | null>(null);
  const [selectedOptionals, setSelectedOptionals] = useState<Set<string>>(new Set());
  const [acceptedByName, setAcceptedByName] = useState('');
  const [acceptedByDocument, setAcceptedByDocument] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [showReject, setShowReject] = useState(false);

  const apiKind = kind === 'proposta' ? 'proposals' : 'service-orders';

  const load = useCallback(async () => {
    const parsed = parseAcceptanceToken(window.location.hash);
    setToken(parsed);
    if (!parsed) {
      setError('Link incompleto: abra o link exatamente como a Inova TI enviou.');
      setLoading(false);
      return;
    }
    const result = await apiFetch<Proposal | ServiceOrder>(
      `/public/${apiKind}/${tenantSlug}/view`,
      {
        method: 'POST',
        body: { token: parsed },
        auth: false,
      },
    );
    setLoading(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (kind === 'proposta') setProposal(result.data as Proposal);
    else setOrder(result.data as ServiceOrder);
  }, [apiKind, kind, tenantSlug]);

  useEffect(() => {
    void load();
  }, [load]);

  const previewTotal = useMemo(
    () => (proposal ? proposalPreviewTotal(proposal, selectedOptionals) : 0),
    [proposal, selectedOptionals],
  );

  async function downloadPdf() {
    if (!token) return;
    const result = await apiDownloadBlob(`/public/${apiKind}/${tenantSlug}/pdf`, {
      method: 'POST',
      body: { token },
      auth: false,
    });
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    const number = kind === 'proposta' ? proposal?.number : order?.number;
    saveBlob(
      result.data,
      `${number ?? (kind === 'proposta' ? 'proposta' : 'ordem-de-servico')}.pdf`,
    );
  }

  async function accept(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    if (acceptedByName.trim().length < 2) {
      setError('Informe o nome do responsável pelo aceite.');
      return;
    }
    if (!termsAccepted) {
      setError('Confirme que está de acordo com itens, valores e condições.');
      return;
    }
    setBusy(true);
    const result = await apiFetch<Proposal | ServiceOrder>(
      `/public/${apiKind}/${tenantSlug}/accept`,
      {
        method: 'POST',
        auth: false,
        body: {
          token,
          acceptedByName: acceptedByName.trim(),
          acceptedByDocument: acceptedByDocument.trim() || undefined,
          ...(kind === 'proposta'
            ? { acceptedOptionalItemIds: [...selectedOptionals], termsAccepted: true }
            : {}),
        },
      },
    );
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    if (kind === 'proposta') setProposal(result.data as Proposal);
    else setOrder(result.data as ServiceOrder);
    setDone('accepted');
  }

  async function reject(event: FormEvent) {
    event.preventDefault();
    if (!token || kind !== 'proposta') return;
    setBusy(true);
    const result = await apiFetch<Proposal>(`/public/proposals/${tenantSlug}/reject`, {
      method: 'POST',
      auth: false,
      body: { token, reason: rejectReason.trim() || undefined },
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setProposal(result.data);
    setDone('rejected');
  }

  const docTitle = kind === 'proposta' ? 'PROPOSTA COMERCIAL' : 'ORDEM DE SERVIÇO';
  const doc = kind === 'proposta' ? proposal : order;

  return (
    <div className="min-h-dvh bg-[#F3F4F6] text-[#111827]">
      <header className="bg-[#1F2430] text-white">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 px-4 py-5 sm:px-6">
          <div>
            <p className="text-xl font-bold tracking-tight">INOVA TI</p>
            <p className="text-xs text-white/80">
              Tecnologia da Informação · Conselheiro Lafaiete – MG
            </p>
          </div>
          <div className="text-right">
            <p className="text-base font-bold">{docTitle}</p>
            <p className="text-xs text-white/80">inovatitech.com.br</p>
          </div>
        </div>
        <div className="h-1.5 bg-[#F97316]" />
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-10">
        {loading ? (
          <p className="rounded-lg bg-white p-6 text-sm text-[#6B7280] shadow-sm">
            Carregando documento…
          </p>
        ) : !doc ? (
          <div className="rounded-lg bg-white p-6 shadow-sm">
            <h1 className="text-lg font-bold text-[#1F2430]">Não foi possível abrir este link</h1>
            <p className="mt-2 text-sm text-[#374151]">
              {error ?? 'Link inválido, expirado ou já utilizado.'} Peça um novo link à Inova TI
              pelo canal em que você recebeu este.
            </p>
          </div>
        ) : (
          <article className="rounded-lg bg-white p-5 shadow-sm sm:p-8">
            {done === 'accepted' ? (
              <div className="mb-6 rounded-md border border-green-300 bg-green-50 p-4 text-sm text-green-900">
                <p className="font-bold">Aceite registrado. Obrigado!</p>
                <p className="mt-1">
                  {kind === 'proposta'
                    ? 'A Inova TI vai agendar a execução e confirmar com você.'
                    : 'A ordem de serviço foi marcada como entregue.'}{' '}
                  Guarde o PDF como comprovante.
                </p>
                <button
                  type="button"
                  className="mt-3 rounded-md bg-[#F97316] px-4 py-2 text-sm font-semibold text-white"
                  onClick={() => void downloadPdf()}
                  disabled
                  title="O link é consumido no aceite; peça o PDF à Inova TI se precisar"
                >
                  PDF disponível com a Inova TI
                </button>
              </div>
            ) : null}
            {done === 'rejected' ? (
              <div className="mb-6 rounded-md border border-[#D1D5DB] bg-[#F9FAFB] p-4 text-sm text-[#374151]">
                <p className="font-bold">Recusa registrada.</p>
                <p className="mt-1">
                  Obrigado pelo retorno. Se mudar de ideia, é só chamar a Inova TI.
                </p>
              </div>
            ) : null}
            {error && !done ? (
              <p className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                {error}
              </p>
            ) : null}

            {kind === 'proposta' && proposal ? (
              <>
                <InfoGrid
                  entries={[
                    { label: 'Preparada para', value: clientLabel(proposal) },
                    { label: 'Proposta nº', value: proposal.number ?? '' },
                    { label: 'Validade', value: formatDate(proposal.validUntil) },
                  ]}
                />
                <h1 className="mt-5 text-2xl font-bold text-[#1F2430]">{proposal.title}</h1>
                <p className="mt-2 text-sm text-[#374151]">
                  Prezados, agradecemos a oportunidade de apresentar nossa proposta. A seguir
                  detalhamos a solução, o investimento e as condições comerciais, de forma objetiva
                  e transparente.
                </p>

                <Section number="01" title="Dados do cliente">
                  <InfoGrid
                    entries={[
                      { label: 'Cliente / Empresa', value: clientLabel(proposal) },
                      { label: 'CNPJ / CPF', value: proposal.clientDocument ?? '' },
                      {
                        label: 'Contato responsável',
                        value: proposal.clientContactName ?? proposal.contact?.name ?? '',
                      },
                      {
                        label: 'Telefone / WhatsApp / E-mail',
                        value: [
                          proposal.clientPhone ?? proposal.contact?.phone,
                          proposal.clientWhatsapp,
                          proposal.clientEmail ?? proposal.contact?.email,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      },
                      { label: 'Endereço', value: formatClientAddress(proposal) ?? '' },
                      {
                        label: 'Cidade / UF',
                        value: [proposal.clientCity, proposal.clientState]
                          .filter(Boolean)
                          .join(' / '),
                      },
                    ]}
                  />
                </Section>

                {(proposal.objective || proposal.scope || proposal.outOfScope) && (
                  <Section number="02" title="Objetivo e escopo">
                    <div className="space-y-2 text-sm text-[#374151]">
                      {proposal.objective ? (
                        <p>
                          <strong>Objetivo:</strong> {proposal.objective}
                        </p>
                      ) : null}
                      {proposal.scope ? (
                        <p>
                          <strong>Escopo — o que está incluso:</strong> {proposal.scope}
                        </p>
                      ) : null}
                      {proposal.outOfScope ? (
                        <p>
                          <strong>Fora do escopo:</strong> {proposal.outOfScope}
                        </p>
                      ) : null}
                    </div>
                  </Section>
                )}

                <Section number="03" title="Investimento">
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[30rem] text-left text-sm">
                      <thead>
                        <tr className="bg-[#1F2430] text-white">
                          <th className="px-3 py-2 font-semibold">Item</th>
                          <th className="px-3 py-2 font-semibold">Qtd</th>
                          <th className="px-3 py-2 text-right font-semibold">Valor unit.</th>
                          <th className="px-3 py-2 text-right font-semibold">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {proposal.items
                          .filter((item) => item.kind !== 'OPTIONAL')
                          .map((item, index) => (
                            <tr key={item.id} className={index % 2 ? 'bg-[#F3F4F6]' : ''}>
                              <td className="px-3 py-2">
                                {item.description}
                                <span className="block text-xs text-[#6B7280]">
                                  {item.kind === 'EQUIPMENT'
                                    ? 'Equipamento'
                                    : 'Serviço / mão de obra'}
                                </span>
                              </td>
                              <td className="px-3 py-2">
                                {money(item.quantity).toLocaleString('pt-BR')}
                              </td>
                              <td className="px-3 py-2 text-right">{formatBrl(item.unitValue)}</td>
                              <td className="px-3 py-2 text-right">{formatBrl(item.totalValue)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  <dl className="mt-3 space-y-1 text-sm">
                    <div className="flex justify-between">
                      <dt>Subtotal equipamentos</dt>
                      <dd>{formatBrl(proposal.subtotalEquipment)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Subtotal serviços / mão de obra</dt>
                      <dd>{formatBrl(proposal.subtotalServices)}</dd>
                    </div>
                    {money(proposal.discountValue) > 0 ? (
                      <div className="flex justify-between">
                        <dt>Desconto</dt>
                        <dd>- {formatBrl(proposal.discountValue)}</dd>
                      </div>
                    ) : null}
                  </dl>
                  <div className="mt-3 flex items-center justify-between rounded-md bg-[#F97316] px-4 py-3 text-white">
                    <span className="text-sm font-bold uppercase">Investimento total</span>
                    <span className="rounded bg-white px-3 py-1 font-bold text-[#1F2430]">
                      {formatBrl(done === 'accepted' ? proposal.totalValue : previewTotal)}
                    </span>
                  </div>
                  {selectedOptionals.size > 0 && !done ? (
                    <p className="mt-1 text-xs text-[#6B7280]">
                      Total já inclui os opcionais marcados abaixo.
                    </p>
                  ) : null}
                </Section>

                {proposal.items.some((item) => item.kind === 'OPTIONAL') ? (
                  <Section number="04" title="Itens opcionais">
                    <p className="mb-3 text-sm text-[#374151]">
                      Valores não inclusos no investimento acima. Marque os itens desejados; eles só
                      entram mediante aceite.
                    </p>
                    <ul className="space-y-2">
                      {proposal.items
                        .filter((item) => item.kind === 'OPTIONAL')
                        .map((item) => (
                          <li key={item.id}>
                            <label className="flex items-center justify-between gap-3 rounded-md border border-[#D1D5DB] px-3 py-2.5 text-sm">
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  disabled={Boolean(done)}
                                  checked={
                                    done ? item.optionalAccepted : selectedOptionals.has(item.id)
                                  }
                                  onChange={(e) =>
                                    setSelectedOptionals((current) => {
                                      const next = new Set(current);
                                      if (e.target.checked) next.add(item.id);
                                      else next.delete(item.id);
                                      return next;
                                    })
                                  }
                                />
                                {money(item.quantity).toLocaleString('pt-BR')} x {item.description}
                              </span>
                              <strong>{formatBrl(item.totalValue)}</strong>
                            </label>
                          </li>
                        ))}
                    </ul>
                  </Section>
                ) : null}

                <Section number="05" title="Condições comerciais">
                  <InfoGrid
                    entries={[
                      {
                        label: 'Forma de pagamento',
                        value: paymentSummary(proposal) ?? proposal.paymentTerms ?? 'A combinar',
                      },
                      { label: 'Validade da proposta', value: formatDate(proposal.validUntil) },
                      { label: 'Prazo de execução', value: proposal.executionDeadline ?? '' },
                      { label: 'Responsável comercial', value: proposal.createdBy?.name ?? '' },
                    ]}
                  />
                  {proposal.scheduleSummary ? (
                    <p className="mt-3 text-sm text-[#374151]">
                      <strong>Cronograma:</strong> {proposal.scheduleSummary}
                    </p>
                  ) : null}
                  <p className="mt-3 text-sm text-[#374151]">
                    {proposal.warrantyTerms ||
                      'Garantia: equipamentos com 01 (um) ano contra defeitos de fabricação, exceto danos por descargas elétricas, mau uso ou intervenção de terceiros. Serviços conforme a ordem de serviço.'}
                  </p>
                </Section>
              </>
            ) : null}

            {kind === 'os' && order ? (
              <>
                <InfoGrid
                  entries={[
                    { label: 'Nº da OS', value: order.number ?? '' },
                    { label: 'Data de abertura', value: formatDate(order.createdAt) },
                    { label: 'Técnico', value: order.assignedTo?.name ?? 'A definir' },
                  ]}
                />
                <h1 className="mt-5 text-2xl font-bold text-[#1F2430]">{order.title}</h1>

                <Section number="01" title="Dados do cliente">
                  <InfoGrid
                    entries={[
                      { label: 'Cliente / Empresa', value: clientLabel(order) },
                      { label: 'CNPJ / CPF', value: order.clientDocument ?? '' },
                      {
                        label: 'Solicitante',
                        value: order.clientContactName ?? order.contact?.name ?? '',
                      },
                      {
                        label: 'Telefone / WhatsApp / E-mail',
                        value: [
                          order.clientPhone ?? order.contact?.phone,
                          order.clientWhatsapp,
                          order.clientEmail ?? order.contact?.email,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      },
                      { label: 'Endereço', value: formatClientAddress(order) ?? '' },
                      {
                        label: 'Cidade / UF',
                        value: [order.clientCity, order.clientState].filter(Boolean).join(' / '),
                      },
                    ]}
                  />
                </Section>

                <Section number="02" title="Classificação do atendimento">
                  <InfoGrid
                    entries={[
                      { label: 'Tipo', value: SERVICE_ORDER_TYPE_LABEL[order.type] ?? order.type },
                      {
                        label: 'Prioridade',
                        value: PRIORITY_LABEL[order.priority] ?? order.priority,
                      },
                      { label: 'Local', value: LOCATION_LABEL[order.location] ?? order.location },
                    ]}
                  />
                  {order.areas?.length ? (
                    <p className="mt-2 text-sm text-[#374151]">Áreas: {order.areas.join(' · ')}</p>
                  ) : null}
                </Section>

                {order.items.some((item) => item.kind === 'EQUIPMENT') ? (
                  <Section number="03" title="Equipamento(s)">
                    <ul className="space-y-1 text-sm text-[#374151]">
                      {order.items
                        .filter((item) => item.kind === 'EQUIPMENT')
                        .map((item) => (
                          <li key={item.id}>
                            <strong>{item.description}</strong>
                            {[
                              item.brandModel,
                              item.serialNumber ? `série ${item.serialNumber}` : null,
                              item.accessories,
                            ]
                              .filter(Boolean)
                              .map((part) => ` · ${part}`)
                              .join('')}
                          </li>
                        ))}
                    </ul>
                  </Section>
                ) : null}

                <Section number="04" title="Problema e diagnóstico">
                  <div className="space-y-2 text-sm text-[#374151]">
                    {order.problem ? (
                      <p>
                        <strong>Problema relatado:</strong> {order.problem}
                      </p>
                    ) : null}
                    {order.diagnosis ? (
                      <p>
                        <strong>Diagnóstico:</strong> {order.diagnosis}
                      </p>
                    ) : null}
                    {order.observations ? (
                      <p>
                        <strong>Observações:</strong> {order.observations}
                      </p>
                    ) : null}
                  </div>
                </Section>

                <Section number="05" title="Serviços e materiais">
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[30rem] text-left text-sm">
                      <thead>
                        <tr className="bg-[#1F2430] text-white">
                          <th className="px-3 py-2 font-semibold">Descrição</th>
                          <th className="px-3 py-2 font-semibold">Qtd</th>
                          <th className="px-3 py-2 text-right font-semibold">Valor unit.</th>
                          <th className="px-3 py-2 text-right font-semibold">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {order.items
                          .filter((item) => item.kind !== 'EQUIPMENT')
                          .map((item, index) => (
                            <tr key={item.id} className={index % 2 ? 'bg-[#F3F4F6]' : ''}>
                              <td className="px-3 py-2">
                                {item.description}
                                <span className="block text-xs text-[#6B7280]">
                                  {SERVICE_ORDER_ITEM_KIND_LABEL[item.kind]}
                                </span>
                              </td>
                              <td className="px-3 py-2">
                                {money(item.quantity).toLocaleString('pt-BR')}
                              </td>
                              <td className="px-3 py-2 text-right">{formatBrl(item.unitValue)}</td>
                              <td className="px-3 py-2 text-right">{formatBrl(item.totalValue)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  {order.entries.length > 0 ? (
                    <ul className="mt-3 space-y-1 text-sm text-[#374151]">
                      {order.entries.map((entry) => (
                        <li key={entry.id}>
                          {formatDate(entry.entryDate)} ·{' '}
                          {ENTRY_STATUS_LABEL[entry.status] ?? entry.status}
                          {entry.notes ? ` — ${entry.notes}` : ''}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <ul className="mt-3 grid gap-1 text-sm text-[#374151] sm:grid-cols-2">
                    {CHECKLIST_FIELDS.map((field) => (
                      <li key={field.key}>
                        {order.checklist?.[field.key] ? '✓' : '○'} {field.label}
                      </li>
                    ))}
                  </ul>
                </Section>

                <Section number="06" title="Valores e pagamento">
                  <dl className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <dt>Mão de obra (serviços)</dt>
                      <dd>{formatBrl(order.laborTotal)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Materiais e peças</dt>
                      <dd>{formatBrl(order.materialsTotal)}</dd>
                    </div>
                    {money(order.travelValue) > 0 ? (
                      <div className="flex justify-between">
                        <dt>Deslocamento</dt>
                        <dd>{formatBrl(order.travelValue)}</dd>
                      </div>
                    ) : null}
                    <div className="flex justify-between">
                      <dt>Subtotal</dt>
                      <dd>{formatBrl(order.subtotal)}</dd>
                    </div>
                    {money(order.discountValue) > 0 ? (
                      <div className="flex justify-between">
                        <dt>Desconto</dt>
                        <dd>- {formatBrl(order.discountValue)}</dd>
                      </div>
                    ) : null}
                  </dl>
                  <div className="mt-3 flex items-center justify-between rounded-md bg-[#F97316] px-4 py-3 text-white">
                    <span className="text-sm font-bold uppercase">Valor total</span>
                    <span className="rounded bg-white px-3 py-1 font-bold text-[#1F2430]">
                      {formatBrl(order.totalValue)}
                    </span>
                  </div>
                  <div className="mt-3">
                    <InfoGrid
                      entries={[
                        {
                          label: 'Forma de pagamento',
                          value: order.paymentMethod
                            ? (PAYMENT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod)
                            : '',
                        },
                        { label: 'Chave PIX', value: order.pixKey ?? '' },
                        { label: 'Favorecido', value: order.pixBeneficiary ?? '' },
                        {
                          label: 'Vencimento',
                          value: order.dueDate ? formatDate(order.dueDate) : '',
                        },
                        {
                          label: 'Garantia dos serviços',
                          value: order.warrantyDays !== null ? `${order.warrantyDays} dias` : '',
                        },
                      ]}
                    />
                  </div>
                </Section>
              </>
            ) : null}

            {!done ? (
              <Section
                number={kind === 'proposta' ? '06' : '07'}
                title={kind === 'proposta' ? 'Aceite da proposta' : 'Termo de aceite e garantia'}
              >
                <p className="text-sm text-[#374151]">
                  {kind === 'proposta'
                    ? 'Declaro estar de acordo com os itens, valores e condições descritos nesta proposta.'
                    : 'Declaro que os serviços descritos nesta Ordem de Serviço foram executados e que recebi o(s) equipamento(s) em perfeito funcionamento, estando de acordo com os valores apresentados.'}
                </p>
                <p className="mt-1 text-xs text-[#6B7280]">
                  Link pessoal, válido até{' '}
                  {formatDateTime(
                    kind === 'proposta'
                      ? proposal?.acceptanceTokenExpiresAt
                      : order?.acceptanceTokenExpiresAt,
                  )}
                  . Ao aceitar, registramos nome, documento (se informado), data e hora.
                </p>
                <form className="mt-4 space-y-3" onSubmit={(e) => void accept(e)}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm text-[#374151]">
                      Nome do responsável pelo aceite *
                      <input
                        className={`${lightInput} mt-1`}
                        value={acceptedByName}
                        onChange={(e) => setAcceptedByName(e.target.value)}
                        required
                        autoComplete="name"
                      />
                    </label>
                    <label className="block text-sm text-[#374151]">
                      CPF/CNPJ (opcional)
                      <input
                        className={`${lightInput} mt-1`}
                        value={acceptedByDocument}
                        onChange={(e) => setAcceptedByDocument(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="flex items-start gap-2 text-sm text-[#374151]">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={termsAccepted}
                      onChange={(e) => setTermsAccepted(e.target.checked)}
                    />
                    Estou de acordo com os itens, valores e condições acima
                    {kind === 'proposta' && selectedOptionals.size > 0
                      ? `, incluindo os opcionais marcados (total ${formatBrl(previewTotal)})`
                      : ''}
                    .
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-md bg-[#F97316] px-5 py-3 text-sm font-bold text-white disabled:opacity-60"
                    >
                      {busy
                        ? 'Registrando…'
                        : kind === 'proposta'
                          ? 'Aceitar proposta'
                          : 'Aceitar e confirmar entrega'}
                    </button>
                    <button
                      type="button"
                      className="rounded-md border border-[#D1D5DB] px-5 py-3 text-sm font-semibold text-[#1F2430]"
                      onClick={() => void downloadPdf()}
                    >
                      Baixar PDF
                    </button>
                    {kind === 'proposta' ? (
                      <button
                        type="button"
                        className="rounded-md px-5 py-3 text-sm font-semibold text-[#6B7280] underline"
                        onClick={() => setShowReject((v) => !v)}
                      >
                        Não vou aceitar
                      </button>
                    ) : null}
                  </div>
                </form>
                {showReject && kind === 'proposta' ? (
                  <form
                    className="mt-4 space-y-3 rounded-md border border-[#D1D5DB] p-4"
                    onSubmit={(e) => void reject(e)}
                  >
                    <label className="block text-sm text-[#374151]">
                      Motivo (opcional) — ajuda a Inova TI a ajustar a proposta
                      <textarea
                        className={`${lightInput} mt-1 min-h-[4rem]`}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-md border border-red-300 px-4 py-2.5 text-sm font-semibold text-red-800 disabled:opacity-60"
                    >
                      Recusar proposta
                    </button>
                  </form>
                ) : null}
              </Section>
            ) : null}
          </article>
        )}
        <footer className="mt-6 text-center text-xs text-[#6B7280]">
          Inova TI · Conselheiro Lafaiete - MG ·{' '}
          <a href="https://inovatitech.com.br/" className="underline">
            inovatitech.com.br
          </a>
        </footer>
      </main>
    </div>
  );
}
