/**
 * Tipos e apresentação de Propostas/OS.
 * Regra é do backend: aqui só rótulos, formatação e montagem do link de
 * aceite. Totais exibidos são os que a API calculou (prévia de opcionais na
 * página pública é só apresentação; o aceite recalcula no backend).
 */

export type ProposalItem = {
  id: string;
  kind: 'EQUIPMENT' | 'SERVICE' | 'OPTIONAL';
  description: string;
  quantity: string | number;
  unitValue: string | number;
  unitCost?: string | number | null;
  totalValue: string | number;
  optionalAccepted: boolean;
};

export type ClientAddress = {
  clientPostalCode: string | null;
  clientAddressLine: string | null;
  clientAddressNumber: string | null;
  clientAddressComplement: string | null;
  clientNeighborhood: string | null;
  clientCity: string | null;
  clientState: string | null;
};

export type ClientAddressDraft = Record<keyof ClientAddress, string>;

/** Snapshot dos dados do cliente (spec 072) — regra e validação no backend. */
export type ClientData = {
  clientType: 'PF' | 'PJ' | null;
  clientName: string | null;
  clientDocument: string | null;
  clientContactName: string | null;
  clientPhone: string | null;
  clientWhatsapp: string | null;
  clientEmail: string | null;
};

export type ClientDataDraft = {
  clientType: string;
  clientName: string;
  clientDocument: string;
  clientContactName: string;
  clientPhone: string;
  clientWhatsapp: string;
  clientEmail: string;
};

export function emptyClientData(): ClientDataDraft {
  return {
    clientType: '',
    clientName: '',
    clientDocument: '',
    clientContactName: '',
    clientPhone: '',
    clientWhatsapp: '',
    clientEmail: '',
  };
}

export function clientDataDraft(doc: Partial<ClientData>): ClientDataDraft {
  return {
    clientType: doc.clientType ?? '',
    clientName: doc.clientName ?? '',
    clientDocument: doc.clientDocument ?? '',
    clientContactName: doc.clientContactName ?? '',
    clientPhone: doc.clientPhone ?? '',
    clientWhatsapp: doc.clientWhatsapp ?? '',
    clientEmail: doc.clientEmail ?? '',
  };
}

/** Payload do bloco do cliente: vazio vira null (limpa no backend). */
export function clientDataPayload(data: ClientDataDraft): Record<string, string | null> {
  const clean = (value: string) => value.trim() || null;
  return {
    clientType: clean(data.clientType),
    clientName: clean(data.clientName),
    clientDocument: clean(data.clientDocument),
    clientContactName: clean(data.clientContactName),
    clientPhone: clean(data.clientPhone),
    clientWhatsapp: clean(data.clientWhatsapp),
    clientEmail: clean(data.clientEmail),
  };
}

export type PaymentSimulation = {
  method: string;
  installments: number;
  feePercent?: string | null;
  feeBearer?: string | null;
  baseTotal?: string;
  feeValue?: string;
  customerTotal: string;
  installmentValue: string;
  lastInstallmentValue: string;
  companyNet?: string;
};

export type PaymentOptionDraft = {
  method: string;
  installments: string;
  cardFeePercent: string;
  feeBearer: string;
};
export type PaymentDraft = { options: PaymentOptionDraft[] };
const emptyOption = (): PaymentOptionDraft => ({
  method: '',
  installments: '1',
  cardFeePercent: '',
  feeBearer: 'COMPANY',
});
export function emptyPayment(): PaymentDraft {
  return { options: [emptyOption(), emptyOption()] };
}
export function paymentDraft(doc: {
  paymentMethod?: string | null;
  paymentInstallments?: number | null;
  paymentCardFeePercent?: string | number | null;
  paymentFeeBearer?: string | null;
  paymentOptions?:
    | {
        method: string;
        installments?: number | null;
        cardFeePercent?: string | number | null;
        feeBearer?: string | null;
      }[]
    | null;
}): PaymentDraft {
  const source = doc.paymentOptions?.length
    ? doc.paymentOptions
    : doc.paymentMethod
      ? [
          {
            method: doc.paymentMethod,
            installments: doc.paymentInstallments,
            cardFeePercent: doc.paymentCardFeePercent,
            feeBearer: doc.paymentFeeBearer,
          },
        ]
      : [];
  const options = source.map((o) => ({
    method: o.method,
    installments: String(o.installments ?? 1),
    cardFeePercent: o.cardFeePercent == null ? '' : String(o.cardFeePercent).replace('.', ','),
    feeBearer: o.feeBearer ?? 'COMPANY',
  }));
  while (options.length < 2) options.push(emptyOption());
  return { options };
}
export function paymentPayload(payment: PaymentDraft, canEditFee = true): Record<string, unknown> {
  const paymentOptions = payment.options
    .filter((o) => o.method)
    .map((o) => {
      const isCard = o.method === 'CREDIT_CARD' || o.method === 'DEBIT_CARD';
      const fee = o.cardFeePercent.trim().replace(',', '.');
      return {
        method: o.method,
        installments:
          o.method === 'CREDIT_CARD' || o.method === 'BOLETO' ? Number(o.installments) || 1 : 1,
        ...(canEditFee
          ? {
              cardFeePercent: isCard && fee ? Number(fee) : null,
              feeBearer: isCard ? o.feeBearer || 'COMPANY' : null,
            }
          : {}),
      };
    });
  return { paymentOptions: paymentOptions.length ? paymentOptions : null };
}
export type CepLookupResult = {
  postalCode: string;
  street: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string;
  state: string;
  ibgeCode: string | null;
  ddd: string | null;
};

export function emptyClientAddress(): ClientAddressDraft {
  return {
    clientPostalCode: '',
    clientAddressLine: '',
    clientAddressNumber: '',
    clientAddressComplement: '',
    clientNeighborhood: '',
    clientCity: '',
    clientState: '',
  };
}

export function clientAddressDraft(doc: Partial<ClientAddress>): ClientAddressDraft {
  return {
    clientPostalCode: doc.clientPostalCode ?? '',
    clientAddressLine: doc.clientAddressLine ?? '',
    clientAddressNumber: doc.clientAddressNumber ?? '',
    clientAddressComplement: doc.clientAddressComplement ?? '',
    clientNeighborhood: doc.clientNeighborhood ?? '',
    clientCity: doc.clientCity ?? '',
    clientState: doc.clientState ?? '',
  };
}

/** Máscara de apresentação; a validação que vale é a do backend. */
export function maskPostalCode(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

export function clientAddressPayload(address: ClientAddressDraft): ClientAddressDraft {
  return {
    clientPostalCode: address.clientPostalCode.trim(),
    clientAddressLine: address.clientAddressLine.trim(),
    clientAddressNumber: address.clientAddressNumber.trim(),
    clientAddressComplement: address.clientAddressComplement.trim(),
    clientNeighborhood: address.clientNeighborhood.trim(),
    clientCity: address.clientCity.trim(),
    clientState: address.clientState.trim().toUpperCase(),
  };
}

export function formatClientAddress(address: Partial<ClientAddress>): string | null {
  const street = [address.clientAddressLine, address.clientAddressNumber]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(', ');
  const cityState = [address.clientCity, address.clientState]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join('/');
  const parts = [
    street || null,
    address.clientAddressComplement?.trim() || null,
    address.clientNeighborhood?.trim() || null,
    cityState || null,
    address.clientPostalCode ? `CEP ${address.clientPostalCode}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' — ') : null;
}

export type Proposal = ClientAddress &
  ClientData & {
    id: string;
    number: string | null;
    title: string;
    status: string;
    leadId: string | null;
    contactId: string | null;
    companyId: string | null;
    objective: string | null;
    scope: string | null;
    outOfScope: string | null;
    subtotalEquipment: string | number;
    subtotalServices: string | number;
    optionalsTotal: string | number;
    discountValue: string | number;
    totalValue: string | number;
    totalCost?: string | number;
    marginValue?: string | number;
    marginPercent?: string | number | null;
    validUntil: string | null;
    paymentTerms: string | null;
    paymentMethod: string | null;
    paymentInstallments: number | null;
    paymentCardFeePercent: string | number | null;
    paymentFeeBearer: string | null;
    paymentOptions?:
      | {
          method: string;
          installments?: number | null;
          cardFeePercent?: string | number | null;
          feeBearer?: string | null;
        }[]
      | null;
    paymentSimulation?: PaymentSimulation | null;
    paymentSimulations?: PaymentSimulation[];
    missingClientFields?: string[];
    executionDeadline: string | null;
    scheduleSummary: string | null;
    warrantyTerms: string | null;
    approvalNote?: string | null;
    sentAt: string | null;
    acceptanceTokenExpiresAt: string | null;
    acceptedAt: string | null;
    acceptedByName: string | null;
    rejectedAt: string | null;
    rejectionReason: string | null;
    createdAt: string;
    items: ProposalItem[];
    lead?: { id: string; title: string } | null;
    company?: { id: string; name: string; document?: string | null } | null;
    contact?: { id: string; name: string; email?: string | null; phone?: string | null } | null;
    createdBy?: { id: string; name: string } | null;
    approvedBy?: { id: string; name: string } | null;
    serviceOrder?: { id: string; number: string | null; status: string } | null;
    tenantName?: string;
    acceptanceToken?: string | null;
    idempotencyReplayed?: boolean;
  };

export type ServiceOrderItem = {
  id: string;
  kind: 'SERVICE' | 'MATERIAL' | 'EQUIPMENT';
  description: string;
  quantity: string | number;
  unitValue: string | number;
  unitCost?: string | number | null;
  totalValue: string | number;
  brandModel: string | null;
  serialNumber: string | null;
  accessories: string | null;
};

export type ServiceOrderEntry = {
  id: string;
  entryDate: string;
  arrivedAt: string | null;
  leftAt: string | null;
  status: string;
  notes: string | null;
  technicianId: string | null;
};

export type ServiceOrderChecklist = {
  testesComCliente?: boolean;
  fotosAntesDepois?: boolean;
  backupConfiguracaoDocumentada?: boolean;
  localLimpoOrganizado?: boolean;
  clienteOrientado?: boolean;
  garantiaExplicada?: boolean;
};

export type ServiceOrder = ClientAddress &
  ClientData & {
    id: string;
    number: string | null;
    proposalId: string | null;
    title: string;
    status: string;
    type: string;
    priority: string;
    location: string;
    areas: string[];
    problem: string | null;
    diagnosis: string | null;
    observations: string | null;
    checklist: ServiceOrderChecklist | null;
    photoUrls: string[];
    laborTotal: string | number;
    materialsTotal: string | number;
    travelValue: string | number;
    subtotal: string | number;
    discountPercent: string | number | null;
    discountValue: string | number;
    totalValue: string | number;
    approvedTotalValue: string | number | null;
    totalCost?: string | number;
    marginValue?: string | number;
    marginPercent?: string | number | null;
    paymentMethod: string | null;
    paymentInstallments: number | null;
    paymentCardFeePercent: string | number | null;
    paymentFeeBearer: string | null;
    paymentOptions?:
      | {
          method: string;
          installments?: number | null;
          cardFeePercent?: string | number | null;
          feeBearer?: string | null;
        }[]
      | null;
    paymentSimulation?: PaymentSimulation | null;
    paymentSimulations?: PaymentSimulation[];
    pixKey: string | null;
    pixBeneficiary: string | null;
    dueDate: string | null;
    warrantyDays: number | null;
    warrantyTerms: string | null;
    scheduledFor: string | null;
    completedAt: string | null;
    acceptanceTokenExpiresAt: string | null;
    acceptedAt: string | null;
    acceptedByName: string | null;
    assignedToId: string | null;
    leadId: string | null;
    companyId: string | null;
    contactId: string | null;
    createdAt: string;
    items: ServiceOrderItem[];
    entries: ServiceOrderEntry[];
    lead?: { id: string; title: string } | null;
    company?: { id: string; name: string; document?: string | null } | null;
    contact?: { id: string; name: string; email?: string | null; phone?: string | null } | null;
    assignedTo?: { id: string; name: string; role: string } | null;
    proposal?: { id: string; number: string | null; status: string } | null;
    tenantName?: string;
    acceptanceToken?: string | null;
    idempotencyReplayed?: boolean;
  };

export const PROPOSAL_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_APPROVAL: 'Aguardando aprovação do diretor',
  APPROVED: 'Aprovada — pronta para enviar',
  SENT: 'Enviada ao cliente',
  ACCEPTED: 'Aceita pelo cliente',
  REJECTED: 'Recusada pelo cliente',
  EXPIRED: 'Expirada',
  CANCELLED: 'Cancelada',
};

export const SERVICE_ORDER_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Aberta',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'Em execução',
  WAITING_PART: 'Aguardando peça',
  WAITING_APPROVAL: 'Aguardando aprovação',
  COMPLETED: 'Concluída',
  DELIVERED: 'Entregue / aceita',
  CANCELLED: 'Cancelada',
};

export const PROPOSAL_ITEM_KIND_LABEL: Record<string, string> = {
  EQUIPMENT: 'Equipamento',
  SERVICE: 'Serviço / mão de obra',
  OPTIONAL: 'Opcional',
};

export const SERVICE_ORDER_ITEM_KIND_LABEL: Record<string, string> = {
  SERVICE: 'Serviço executado',
  MATERIAL: 'Material / peça',
  EQUIPMENT: 'Equipamento atendido',
};

export const SERVICE_ORDER_TYPE_LABEL: Record<string, string> = {
  INSTALLATION: 'Instalação',
  CORRECTIVE_MAINTENANCE: 'Manutenção corretiva',
  PREVENTIVE_MAINTENANCE: 'Manutenção preventiva',
  TECHNICAL_VISIT: 'Visita técnica',
  MONTHLY_CONTRACT: 'Contrato mensal',
  WARRANTY: 'Garantia',
  OTHER: 'Outro',
};

export const PRIORITY_LABEL: Record<string, string> = {
  LOW: 'Baixa',
  MEDIUM: 'Média',
  HIGH: 'Alta',
  URGENT: 'Urgente',
};

export const LOCATION_LABEL: Record<string, string> = {
  CLIENT_SITE: 'No cliente',
  LAB: 'Laboratório',
  REMOTE: 'Remoto',
};

export const PAYMENT_METHOD_LABEL: Record<string, string> = {
  CASH: 'Dinheiro',
  PIX: 'PIX',
  BOLETO: 'Boleto',
  CREDIT_CARD: 'Cartão de crédito',
  DEBIT_CARD: 'Cartão de débito',
  BANK_TRANSFER: 'Transferência',
  OTHER: 'Outro',
};

export const CLIENT_FIELD_LABEL: Record<string, string> = {
  clientType: 'tipo do cliente (PF/PJ)',
  clientName: 'nome/razão social',
  clientDocument: 'CPF/CNPJ válido',
  clientContactName: 'contato responsável',
  clientPhone: 'telefone',
  clientWhatsapp: 'WhatsApp',
  clientEmail: 'e-mail',
  clientPostalCode: 'CEP',
  clientAddressLine: 'logradouro',
  clientAddressNumber: 'número do endereço (ou S/N)',
  clientNeighborhood: 'bairro',
  clientCity: 'cidade',
  clientState: 'UF',
  paymentMethod: 'forma de pagamento',
  paymentOptions: 'pelo menos dois meios de pagamento distintos',
  paymentCardFeePercent: 'taxa da máquina (diretor/gestor informa)',
  paymentInstallments: 'número de parcelas',
};

/**
 * Resumo da forma de pagamento a partir da simulação calculada no backend
 * (aqui é só apresentação — nenhum cálculo de taxa no frontend).
 */
export function paymentSummary(doc: {
  paymentMethod?: string | null;
  paymentSimulation?: PaymentSimulation | null;
  paymentSimulations?: PaymentSimulation[];
  paymentOptions?: { method: string }[] | null;
}): string | null {
  const sims = doc.paymentSimulations?.length
    ? doc.paymentSimulations
    : doc.paymentSimulation
      ? [doc.paymentSimulation]
      : [];
  if (!sims.length) {
    const methods =
      doc.paymentOptions?.map((o) => PAYMENT_METHOD_LABEL[o.method] ?? o.method) ??
      (doc.paymentMethod ? [PAYMENT_METHOD_LABEL[doc.paymentMethod] ?? doc.paymentMethod] : []);
    return methods.length ? methods.join(' ou ') : null;
  }
  return sims
    .map((sim) => {
      const parts = [PAYMENT_METHOD_LABEL[sim.method] ?? sim.method];
      if (sim.installments > 1)
        parts.push(
          `${sim.installments}x de ${formatBrl(sim.installmentValue)}` +
            (sim.lastInstallmentValue !== sim.installmentValue
              ? ` (última de ${formatBrl(sim.lastInstallmentValue)})`
              : ''),
        );
      parts.push(`total ${formatBrl(sim.customerTotal)}`);
      if (sim.feeBearer === 'CLIENT' && sim.feePercent)
        parts.push(`taxa da máquina de ${sim.feePercent.replace('.', ',')}% incluída`);
      return parts.join(' · ');
    })
    .join('  |  ');
}
export const ENTRY_STATUS_LABEL: Record<string, string> = {
  COMPLETED: 'Concluído',
  PENDING: 'Pendente',
  WAITING_PART: 'Aguardando peça',
  WAITING_APPROVAL: 'Aguardando aprovação',
  RETURN: 'Retorno',
};

/** Áreas do modelo v2 — o backend valida a lista; aqui é só apresentação. */
export const SERVICE_ORDER_AREAS = [
  'TI / Informática',
  'Redes estruturadas',
  'Servidores',
  'Firewall / Internet',
  'CFTV',
  'Controle de acesso',
  'Interfonia',
  'Telefonia / PABX',
  'Alarme',
  'Rastreador veicular',
  'Manutenção de notebook',
  'Outro',
] as const;

export const CHECKLIST_FIELDS: { key: keyof ServiceOrderChecklist; label: string }[] = [
  { key: 'testesComCliente', label: 'Testes realizados com o cliente' },
  { key: 'fotosAntesDepois', label: 'Fotos antes/depois registradas' },
  { key: 'backupConfiguracaoDocumentada', label: 'Backup/configuração documentada' },
  { key: 'localLimpoOrganizado', label: 'Local limpo e organizado' },
  { key: 'clienteOrientado', label: 'Cliente orientado sobre o uso' },
  { key: 'garantiaExplicada', label: 'Garantia explicada ao cliente' },
];

export function money(value: string | number | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatBrl(value: string | number | null | undefined): string {
  return money(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('pt-BR');
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function clientLabel(doc: {
  clientName?: string | null;
  company?: { name: string } | null;
  contact?: { name: string } | null;
  lead?: { title: string } | null;
}): string {
  return (
    doc.clientName || doc.company?.name || doc.contact?.name || doc.lead?.title || 'Sem cliente'
  );
}

/**
 * Link de aceite do cliente. O token vai no fragmento (#), que o navegador
 * não envia ao servidor — não cai em log de acesso nem em referer. A página
 * pública lê o fragmento e manda o token no corpo das chamadas à API.
 */
export function buildAcceptanceLink(
  origin: string,
  kind: 'proposta' | 'os',
  tenantSlug: string,
  token: string,
): string {
  return `${origin.replace(/\/$/, '')}/aceite/${kind}/${encodeURIComponent(tenantSlug)}#${encodeURIComponent(token)}`;
}

export function parseAcceptanceToken(hash: string): string | null {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Mensagem pronta para o comercial enviar o link (WhatsApp/e-mail manual). */
export function acceptanceMessage(
  kind: 'proposta' | 'os',
  number: string | null,
  link: string,
): string {
  const doc = kind === 'proposta' ? 'proposta comercial' : 'ordem de serviço';
  return (
    `Olá! Segue o link da sua ${doc}${number ? ` ${number}` : ''} da Inova TI para conferência e aceite: ${link}\n` +
    'O link é pessoal e tem validade. Qualquer dúvida, é só chamar por aqui.'
  );
}

export function whatsappLink(phone: string | null | undefined, message: string): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const withCountry = digits.startsWith('55') ? digits : `55${digits}`;
  return `https://wa.me/${withCountry}?text=${encodeURIComponent(message)}`;
}

export function mailtoLink(
  email: string | null | undefined,
  subject: string,
  message: string,
): string | null {
  if (!email || !email.includes('@')) return null;
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
}

/** Prévia do total com opcionais marcados (apresentação; backend recalcula). */
export function proposalPreviewTotal(proposal: Proposal, acceptedOptionalIds: Set<string>): number {
  const optionals = proposal.items
    .filter((item) => item.kind === 'OPTIONAL' && acceptedOptionalIds.has(item.id))
    .reduce((sum, item) => sum + money(item.totalValue), 0);
  return (
    money(proposal.subtotalEquipment) +
    money(proposal.subtotalServices) +
    optionals -
    money(proposal.discountValue)
  );
}

export function statusTone(status: string): 'ok' | 'warn' | 'bad' | 'neutral' | 'flame' {
  switch (status) {
    case 'ACCEPTED':
    case 'DELIVERED':
    case 'COMPLETED':
    case 'APPROVED':
      return 'ok';
    case 'PENDING_APPROVAL':
    case 'WAITING_PART':
    case 'WAITING_APPROVAL':
    case 'SENT':
      return 'warn';
    case 'REJECTED':
    case 'CANCELLED':
    case 'EXPIRED':
      return 'bad';
    case 'IN_PROGRESS':
      return 'flame';
    default:
      return 'neutral';
  }
}
