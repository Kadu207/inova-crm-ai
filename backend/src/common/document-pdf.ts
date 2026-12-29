import {
  hexColor,
  PdfDocument,
  PDF_PAGE_HEIGHT,
  PDF_PAGE_WIDTH,
  truncateText,
  wrapText,
} from './pdf';
import { formatClientAddress } from './client-address';
import { computePaymentSimulation } from './client-data';

/**
 * PDF do cliente (proposta/OS) gerado dos dados gravados, no layout dos
 * modelos v2: cabeçalho grafite com faixa laranja, seções numeradas,
 * tabelas de itens e caixa de total laranja.
 *
 * Recebe o registro já apresentado pelo backend (presenter). Custo e margem
 * NUNCA entram aqui — nem para diretor: este é o documento do cliente.
 */

const GRAFITE = hexColor('#1F2430');
const LARANJA = hexColor('#F97316');
const CINZA_FUNDO = hexColor('#F3F4F6');
const BORDA = hexColor('#D1D5DB');
const TEXTO = hexColor('#111827');
const MUTED = hexColor('#6B7280');
const BRANCO = hexColor('#FFFFFF');

const MARGIN = 42;
const CONTENT_WIDTH = PDF_PAGE_WIDTH - MARGIN * 2;
const CONTENT_TOP = PDF_PAGE_HEIGHT - 118;
const CONTENT_BOTTOM = 52;

type Record_ = Record<string, unknown>;

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatBrl(value: unknown): string {
  return num(value).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export function formatDateBr(value: unknown): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(str(value));
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

function formatDateTimeBr(value: unknown): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(str(value));
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function formatQuantity(value: unknown): string {
  return num(value).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}

function relationName(record: Record_, key: string, fields: string[]): string {
  const relation = record[key] as Record_ | null | undefined;
  if (!relation) return '';
  for (const field of fields) {
    const value = str(relation[field]).trim();
    if (value) return value;
  }
  return '';
}

class Layout {
  private y = CONTENT_TOP;
  private page = 1;

  constructor(
    private readonly pdf: PdfDocument,
    private readonly headerTitle: string,
    private readonly headerSubtitle: string,
    private readonly footerLabel: string,
  ) {
    this.drawHeaderFooter();
  }

  private drawHeaderFooter(): void {
    const { pdf } = this;
    pdf.rect(0, PDF_PAGE_HEIGHT - 78, PDF_PAGE_WIDTH, 78, GRAFITE);
    pdf.rect(0, PDF_PAGE_HEIGHT - 84, PDF_PAGE_WIDTH, 6, LARANJA);
    pdf.text(MARGIN, PDF_PAGE_HEIGHT - 42, 'INOVA TI', { size: 20, bold: true, color: BRANCO });
    pdf.text(MARGIN, PDF_PAGE_HEIGHT - 58, 'Tecnologia da Informação · Conselheiro Lafaiete – MG', {
      size: 9,
      color: BRANCO,
    });
    pdf.textRight(PDF_PAGE_WIDTH - MARGIN, PDF_PAGE_HEIGHT - 42, this.headerTitle, {
      size: 15,
      bold: true,
      color: BRANCO,
    });
    pdf.textRight(PDF_PAGE_WIDTH - MARGIN, PDF_PAGE_HEIGHT - 58, this.headerSubtitle, {
      size: 9,
      color: BRANCO,
    });
    pdf.text(MARGIN, 30, 'Inova TI · inovatitech.com.br', { size: 8, color: MUTED });
    pdf.textRight(PDF_PAGE_WIDTH - MARGIN, 30, `${this.footerLabel} · Página ${this.page}`, {
      size: 8,
      color: MUTED,
    });
  }

  ensure(height: number): void {
    if (this.y - height < CONTENT_BOTTOM) {
      this.pdf.newPage();
      this.page += 1;
      this.y = CONTENT_TOP;
      this.drawHeaderFooter();
    }
  }

  gap(height: number): void {
    this.y -= height;
  }

  section(number: string, title: string): void {
    this.ensure(44);
    this.pdf.rect(MARGIN, this.y - 18, 26, 20, LARANJA);
    this.pdf.textCenter(MARGIN + 13, this.y - 12, number, {
      size: 10,
      bold: true,
      color: BRANCO,
    });
    this.pdf.text(MARGIN + 34, this.y - 12, title.toUpperCase(), {
      size: 12,
      bold: true,
      color: GRAFITE,
    });
    this.y -= 34;
  }

  paragraph(text: string, size = 9.5): void {
    if (!text.trim()) return;
    const lines = wrapText(text, CONTENT_WIDTH, size);
    for (const line of lines) {
      this.ensure(14);
      this.pdf.text(MARGIN, this.y, line, { size, color: TEXTO });
      this.y -= 13;
    }
    this.y -= 4;
  }

  /** Grade de campos rótulo/valor (2 ou 3 colunas), como nos modelos v2. */
  fields(entries: { label: string; value: string }[], columns = 2): void {
    const visible = entries.filter((entry) => entry.value.trim() !== '');
    const colWidth = (CONTENT_WIDTH - (columns - 1) * 10) / columns;
    for (let i = 0; i < visible.length; i += columns) {
      const row = visible.slice(i, i + columns);
      const wrapped = row.map((entry) => wrapText(entry.value, colWidth - 4, 9.5, true));
      const rowHeight = 12 + Math.max(...wrapped.map((lines) => lines.length)) * 12 + 8;
      this.ensure(rowHeight);
      row.forEach((entry, col) => {
        const x = MARGIN + col * (colWidth + 10);
        this.pdf.text(x, this.y, entry.label.toUpperCase(), {
          size: 7.5,
          bold: true,
          color: MUTED,
        });
        wrapped[col].forEach((line, lineIndex) => {
          this.pdf.text(x, this.y - 13 - lineIndex * 12, line, {
            size: 9.5,
            bold: true,
            color: TEXTO,
          });
        });
      });
      this.y -= rowHeight;
    }
  }

  table(
    columns: { title: string; width: number; align?: 'left' | 'right' | 'center' }[],
    rows: string[][],
  ): void {
    const drawHead = () => {
      this.ensure(24);
      this.pdf.rect(MARGIN, this.y - 18, CONTENT_WIDTH, 20, GRAFITE);
      let x = MARGIN;
      for (const column of columns) {
        const label = truncateText(column.title, column.width - 8, 8, true);
        if (column.align === 'right') {
          this.pdf.textRight(x + column.width - 6, this.y - 12, label, {
            size: 8,
            bold: true,
            color: BRANCO,
          });
        } else if (column.align === 'center') {
          this.pdf.textCenter(x + column.width / 2, this.y - 12, label, {
            size: 8,
            bold: true,
            color: BRANCO,
          });
        } else {
          this.pdf.text(x + 6, this.y - 12, label, { size: 8, bold: true, color: BRANCO });
        }
        x += column.width;
      }
      this.y -= 22;
    };

    drawHead();
    rows.forEach((row, rowIndex) => {
      const wrapped = row.map((cell, col) => wrapText(cell, columns[col].width - 10, 9));
      const rowHeight = Math.max(18, Math.max(...wrapped.map((lines) => lines.length)) * 11 + 8);
      if (this.y - rowHeight < CONTENT_BOTTOM) {
        this.ensure(rowHeight + 24);
        drawHead();
      }
      if (rowIndex % 2 === 1) {
        this.pdf.rect(MARGIN, this.y - rowHeight + 4, CONTENT_WIDTH, rowHeight, CINZA_FUNDO);
      }
      let x = MARGIN;
      row.forEach((_cell, col) => {
        const column = columns[col];
        wrapped[col].forEach((line, lineIndex) => {
          const lineY = this.y - 10 - lineIndex * 11;
          if (column.align === 'right') {
            this.pdf.textRight(x + column.width - 6, lineY, line, { size: 9, color: TEXTO });
          } else if (column.align === 'center') {
            this.pdf.textCenter(x + column.width / 2, lineY, line, { size: 9, color: TEXTO });
          } else {
            this.pdf.text(x + 6, lineY, line, { size: 9, color: TEXTO });
          }
        });
        x += column.width;
      });
      this.y -= rowHeight;
      this.pdf.line(MARGIN, this.y + 4, MARGIN + CONTENT_WIDTH, this.y + 4, BORDA, 0.5);
    });
    this.y -= 6;
  }

  totalLines(lines: { label: string; value: string; strong?: boolean }[]): void {
    for (const line of lines) {
      this.ensure(18);
      this.pdf.textRight(MARGIN + CONTENT_WIDTH - 130, this.y - 10, line.label, {
        size: 9.5,
        bold: line.strong,
        color: TEXTO,
      });
      this.pdf.textRight(MARGIN + CONTENT_WIDTH - 6, this.y - 10, line.value, {
        size: 9.5,
        bold: line.strong,
        color: TEXTO,
      });
      this.y -= 17;
    }
  }

  totalBox(label: string, value: string): void {
    this.ensure(40);
    this.y -= 4;
    this.pdf.rect(MARGIN, this.y - 26, CONTENT_WIDTH, 30, LARANJA);
    this.pdf.text(MARGIN + 10, this.y - 16, label, { size: 11, bold: true, color: BRANCO });
    this.pdf.rect(MARGIN + CONTENT_WIDTH - 186, this.y - 22, 180, 22, BRANCO);
    this.pdf.textRight(MARGIN + CONTENT_WIDTH - 14, this.y - 16, value, {
      size: 11,
      bold: true,
      color: GRAFITE,
    });
    this.y -= 44;
  }

  checklist(items: { label: string; done: boolean }[]): void {
    const colWidth = CONTENT_WIDTH / 2;
    for (let i = 0; i < items.length; i += 2) {
      this.ensure(18);
      items.slice(i, i + 2).forEach((item, col) => {
        const x = MARGIN + col * colWidth;
        this.pdf.rect(x, this.y - 10, 11, 11, item.done ? LARANJA : BRANCO);
        if (!item.done) {
          this.pdf.line(x, this.y - 10, x + 11, this.y - 10, BORDA);
          this.pdf.line(x, this.y + 1, x + 11, this.y + 1, BORDA);
          this.pdf.line(x, this.y - 10, x, this.y + 1, BORDA);
          this.pdf.line(x + 11, this.y - 10, x + 11, this.y + 1, BORDA);
        } else {
          this.pdf.textCenter(x + 5.5, this.y - 8, 'X', { size: 8, bold: true, color: BRANCO });
        }
        this.pdf.text(x + 16, this.y - 8, truncateText(item.label, colWidth - 22, 9), {
          size: 9,
          color: TEXTO,
        });
      });
      this.y -= 18;
    }
    this.y -= 4;
  }
}

function itemsOf(record: Record_): Record_[] {
  return Array.isArray(record.items) ? (record.items as Record_[]) : [];
}

function clientName(record: Record_): string {
  return (
    str(record.clientName) ||
    relationName(record, 'company', ['name']) ||
    relationName(record, 'contact', ['name']) ||
    relationName(record, 'lead', ['title']) ||
    'Cliente'
  );
}

const PROPOSAL_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_APPROVAL: 'Aguardando aprovação interna',
  APPROVED: 'Aprovada',
  SENT: 'Enviada ao cliente',
  ACCEPTED: 'Aceita pelo cliente',
  REJECTED: 'Recusada pelo cliente',
  EXPIRED: 'Expirada',
  CANCELLED: 'Cancelada',
};

export function buildProposalPdf(proposal: Record_): Buffer {
  const number = str(proposal.number) || 'Proposta';
  const pdf = new PdfDocument(`Proposta Comercial ${number} - Inova TI`);
  const layout = new Layout(pdf, 'PROPOSTA COMERCIAL', 'inovatitech.com.br', 'Proposta Comercial');

  layout.fields(
    [
      { label: 'Preparada para', value: clientName(proposal) },
      { label: 'Proposta nº', value: number },
      { label: 'Data de emissão', value: formatDateBr(proposal.createdAt) },
      { label: 'Validade', value: formatDateBr(proposal.validUntil) },
      {
        label: 'Situação',
        value: PROPOSAL_STATUS_LABEL[str(proposal.status)] ?? str(proposal.status),
      },
      { label: 'Responsável comercial', value: relationName(proposal, 'createdBy', ['name']) },
    ],
    3,
  );
  layout.gap(6);
  layout.paragraph(str(proposal.title), 16);
  layout.paragraph(
    'Prezados, agradecemos a oportunidade de apresentar nossa proposta. A seguir detalhamos a solução, o investimento e as condições comerciais, de forma objetiva e transparente.',
  );

  layout.section('01', 'Dados do cliente');
  layout.fields([
    { label: 'Cliente / Empresa', value: clientName(proposal) },
    {
      label: 'CNPJ / CPF',
      value: str(proposal.clientDocument) || relationName(proposal, 'company', ['document']),
    },
    {
      label: 'Contato responsável',
      value: str(proposal.clientContactName) || relationName(proposal, 'contact', ['name']),
    },
    {
      label: 'Telefone / WhatsApp / E-mail',
      value: [
        str(proposal.clientPhone) || relationName(proposal, 'contact', ['phone']),
        str(proposal.clientWhatsapp),
        str(proposal.clientEmail) || relationName(proposal, 'contact', ['email']),
      ]
        .filter(Boolean)
        .join(' · '),
    },
    { label: 'Endereço', value: formatClientAddress(proposal as never) ?? '' },
    {
      label: 'Cidade / UF',
      value: [str(proposal.clientCity), str(proposal.clientState)].filter(Boolean).join(' / '),
    },
  ]);

  layout.section('02', 'Objetivo e escopo');
  if (str(proposal.objective)) {
    layout.paragraph(`Objetivo: ${str(proposal.objective)}`);
  }
  if (str(proposal.scope)) {
    layout.paragraph(`Escopo — o que está incluso: ${str(proposal.scope)}`);
  }
  if (str(proposal.outOfScope)) {
    layout.paragraph(`Fora do escopo — o que não está incluso: ${str(proposal.outOfScope)}`);
  }
  if (!str(proposal.objective) && !str(proposal.scope) && !str(proposal.outOfScope)) {
    layout.paragraph('Escopo conforme itens descritos no investimento abaixo.');
  }

  const items = itemsOf(proposal);
  const sellable = items.filter((item) => str(item.kind) !== 'OPTIONAL');
  const optionals = items.filter((item) => str(item.kind) === 'OPTIONAL');

  layout.section('03', 'Investimento');
  layout.table(
    [
      { title: 'ITEM', width: 38, align: 'center' },
      { title: 'QTD', width: 44, align: 'center' },
      { title: 'DESCRIÇÃO', width: CONTENT_WIDTH - 38 - 44 - 92 - 92 },
      { title: 'VALOR UNIT.', width: 92, align: 'right' },
      { title: 'TOTAL', width: 92, align: 'right' },
    ],
    sellable.map((item, index) => [
      String(index + 1).padStart(2, '0'),
      formatQuantity(item.quantity),
      `${str(item.description)}${str(item.kind) === 'EQUIPMENT' ? ' (equipamento)' : ' (serviço)'}`,
      formatBrl(item.unitValue),
      formatBrl(item.totalValue),
    ]),
  );
  const totals: { label: string; value: string }[] = [
    { label: 'Subtotal equipamentos', value: formatBrl(proposal.subtotalEquipment) },
    { label: 'Subtotal serviços / mão de obra', value: formatBrl(proposal.subtotalServices) },
  ];
  if (num(proposal.optionalsTotal) > 0) {
    totals.push({ label: 'Itens opcionais aceitos', value: formatBrl(proposal.optionalsTotal) });
  }
  if (num(proposal.discountValue) > 0) {
    totals.push({ label: 'Desconto', value: `- ${formatBrl(proposal.discountValue)}` });
  }
  layout.totalLines(totals);
  layout.totalBox('INVESTIMENTO TOTAL', formatBrl(proposal.totalValue));

  if (optionals.length > 0) {
    layout.section('04', 'Itens opcionais');
    layout.paragraph(
      'Valores não inclusos no investimento acima, salvo os marcados como aceitos. Eles só entram mediante aceite do cliente.',
      9,
    );
    layout.table(
      [
        { title: 'ACEITO', width: 58, align: 'center' },
        { title: 'ITEM OPCIONAL', width: CONTENT_WIDTH - 58 - 110 },
        { title: 'VALOR', width: 110, align: 'right' },
      ],
      optionals.map((item) => [
        item.optionalAccepted ? 'Sim' : 'Não',
        `${formatQuantity(item.quantity)} x ${str(item.description)}`,
        formatBrl(item.totalValue),
      ]),
    );
  }

  layout.section(optionals.length > 0 ? '05' : '04', 'Condições comerciais');
  layout.fields([
    {
      label: 'Forma de pagamento',
      value: paymentSummary(proposal) || str(proposal.paymentTerms) || 'A combinar',
    },
    { label: 'Condições de pagamento', value: str(proposal.paymentTerms) },
    { label: 'Validade da proposta', value: formatDateBr(proposal.validUntil) },
    { label: 'Prazo de execução', value: str(proposal.executionDeadline) },
    {
      label: 'Responsável comercial Inova TI',
      value: relationName(proposal, 'createdBy', ['name']),
    },
  ]);
  if (str(proposal.scheduleSummary)) {
    layout.paragraph(`Cronograma resumido: ${str(proposal.scheduleSummary)}`);
  }
  layout.paragraph(
    str(proposal.warrantyTerms) ||
      'Garantia: os equipamentos fornecidos possuem 01 (um) ano de garantia contra defeitos de fabricação, exceto danos causados por descargas elétricas, mau uso ou intervenção de terceiros. Serviços executados possuem garantia conforme descrito na ordem de serviço.',
  );

  layout.section(optionals.length > 0 ? '06' : '05', 'Aceite da proposta');
  if (str(proposal.status) === 'ACCEPTED') {
    layout.paragraph(
      `Proposta aceita eletronicamente por ${str(proposal.acceptedByName) || 'responsável do cliente'}` +
        `${str(proposal.acceptedByDocument) ? ` (documento ${str(proposal.acceptedByDocument)})` : ''}` +
        ` em ${formatDateTimeBr(proposal.acceptedAt)}, pelo link de aceite da Inova TI.`,
    );
  } else if (str(proposal.status) === 'REJECTED') {
    layout.paragraph(
      `Proposta recusada pelo cliente em ${formatDateTimeBr(proposal.rejectedAt)}.` +
        `${str(proposal.rejectionReason) ? ` Motivo informado: ${str(proposal.rejectionReason)}` : ''}`,
    );
  } else {
    layout.paragraph(
      'Declaro estar de acordo com os itens, valores e condições descritos nesta proposta. O aceite pode ser feito pelo link seguro enviado pela Inova TI ou por assinatura abaixo.',
    );
    layout.fields([
      { label: 'Cidade e data', value: '___________________________' },
      { label: 'Nome do responsável pelo aceite', value: '___________________________' },
      { label: 'Inova TI — Contratada (assinatura)', value: '___________________________' },
      { label: 'Contratante (assinatura e documento)', value: '___________________________' },
    ]);
  }

  return pdf.build();
}

const SERVICE_ORDER_TYPE_LABEL: Record<string, string> = {
  INSTALLATION: 'Instalação',
  CORRECTIVE_MAINTENANCE: 'Manutenção corretiva',
  PREVENTIVE_MAINTENANCE: 'Manutenção preventiva',
  TECHNICAL_VISIT: 'Visita técnica',
  MONTHLY_CONTRACT: 'Contrato mensal',
  WARRANTY: 'Garantia',
  OTHER: 'Outro',
};

const SERVICE_ORDER_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Aberta',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'Em execução',
  WAITING_PART: 'Aguardando peça',
  WAITING_APPROVAL: 'Aguardando aprovação',
  COMPLETED: 'Concluída',
  DELIVERED: 'Entregue / aceita pelo cliente',
  CANCELLED: 'Cancelada',
};

const PRIORITY_LABEL: Record<string, string> = {
  LOW: 'Baixa',
  MEDIUM: 'Média',
  HIGH: 'Alta',
  URGENT: 'Urgente',
};

const LOCATION_LABEL: Record<string, string> = {
  CLIENT_SITE: 'No cliente',
  LAB: 'Laboratório',
  REMOTE: 'Remoto',
};

const PAYMENT_LABEL: Record<string, string> = {
  CASH: 'Dinheiro',
  PIX: 'PIX',
  BOLETO: 'Boleto',
  CREDIT_CARD: 'Cartão de crédito',
  DEBIT_CARD: 'Cartão de débito',
  BANK_TRANSFER: 'Transferência',
  OTHER: 'Outro',
};

/**
 * Forma de pagamento + simulação (spec 072) para o documento do cliente:
 * total do cliente e parcelas; taxa só aparece quando repassada a ele.
 * Usa a simulação do presenter quando presente, senão calcula dos campos
 * gravados (OS). Líquido da empresa nunca entra no PDF.
 */
function paymentSummary(record: Record_): string {
  const method = str(record.paymentMethod);
  if (!method) return '';
  const label = PAYMENT_LABEL[method] ?? method;
  const presented = record.paymentSimulation as Record_ | null | undefined;
  const sim =
    presented ??
    computePaymentSimulation({
      totalValue: str(record.totalValue) || '0',
      paymentMethod: method,
      paymentInstallments:
        record.paymentInstallments === null || record.paymentInstallments === undefined
          ? null
          : Number(record.paymentInstallments),
      paymentCardFeePercent: str(record.paymentCardFeePercent) || null,
      paymentFeeBearer: str(record.paymentFeeBearer) || null,
    });
  if (!sim) return label;
  const installments = Number(sim.installments ?? 1);
  const parts = [label];
  if (installments > 1) {
    parts.push(
      `${installments}x de ${formatBrl(sim.installmentValue)}` +
        (str(sim.lastInstallmentValue) !== str(sim.installmentValue)
          ? ` (última de ${formatBrl(sim.lastInstallmentValue)})`
          : ''),
    );
  }
  parts.push(`total ${formatBrl(sim.customerTotal)}`);
  if (str(sim.feeBearer) === 'CLIENT' && str(sim.feePercent)) {
    parts.push(`taxa da máquina de ${str(sim.feePercent).replace('.', ',')}% incluída`);
  }
  return parts.join(' · ');
}

const ENTRY_STATUS_LABEL: Record<string, string> = {
  COMPLETED: 'Concluído',
  PENDING: 'Pendente',
  WAITING_PART: 'Aguardando peça',
  WAITING_APPROVAL: 'Aguardando aprovação',
  RETURN: 'Retorno',
};

const CHECKLIST_LABELS: { key: string; label: string }[] = [
  { key: 'testesComCliente', label: 'Testes realizados com o cliente' },
  { key: 'fotosAntesDepois', label: 'Fotos antes/depois registradas' },
  { key: 'backupConfiguracaoDocumentada', label: 'Backup/configuração documentada' },
  { key: 'localLimpoOrganizado', label: 'Local limpo e organizado' },
  { key: 'clienteOrientado', label: 'Cliente orientado sobre o uso' },
  { key: 'garantiaExplicada', label: 'Garantia explicada ao cliente' },
];

export function buildServiceOrderPdf(order: Record_): Buffer {
  const number = str(order.number) || 'Ordem de Serviço';
  const pdf = new PdfDocument(`Ordem de Serviço ${number} - Inova TI`);
  const layout = new Layout(pdf, 'ORDEM DE SERVIÇO', 'inovatitech.com.br', 'Ordem de Serviço');

  layout.fields(
    [
      { label: 'Nº da OS', value: number },
      { label: 'Data de abertura', value: formatDateBr(order.createdAt) },
      { label: 'Previsão', value: formatDateBr(order.scheduledFor) },
      { label: 'Técnico', value: relationName(order, 'assignedTo', ['name']) || 'A definir' },
      {
        label: 'Situação',
        value: SERVICE_ORDER_STATUS_LABEL[str(order.status)] ?? str(order.status),
      },
      { label: 'Proposta de origem', value: relationName(order, 'proposal', ['number']) },
    ],
    3,
  );
  layout.gap(6);
  layout.paragraph(str(order.title), 16);

  layout.section('01', 'Dados do cliente');
  layout.fields([
    { label: 'Cliente / Empresa', value: clientName(order) },
    {
      label: 'Solicitante',
      value: str(order.clientContactName) || relationName(order, 'contact', ['name']),
    },
    {
      label: 'CNPJ / CPF',
      value: str(order.clientDocument) || relationName(order, 'company', ['document']),
    },
    {
      label: 'Telefone / WhatsApp / E-mail',
      value: [
        str(order.clientPhone) || relationName(order, 'contact', ['phone']),
        str(order.clientWhatsapp),
        str(order.clientEmail) || relationName(order, 'contact', ['email']),
      ]
        .filter(Boolean)
        .join(' · '),
    },
    { label: 'Endereço', value: formatClientAddress(order as never) ?? '' },
    {
      label: 'Cidade / UF',
      value: [str(order.clientCity), str(order.clientState)].filter(Boolean).join(' / '),
    },
  ]);

  layout.section('02', 'Classificação do atendimento');
  layout.fields(
    [
      {
        label: 'Tipo de atendimento',
        value: SERVICE_ORDER_TYPE_LABEL[str(order.type)] ?? str(order.type),
      },
      { label: 'Prioridade', value: PRIORITY_LABEL[str(order.priority)] ?? str(order.priority) },
      { label: 'Local', value: LOCATION_LABEL[str(order.location)] ?? str(order.location) },
    ],
    3,
  );
  const areas = Array.isArray(order.areas) ? (order.areas as unknown[]).map(str) : [];
  if (areas.length > 0) {
    layout.paragraph(`Áreas de atendimento: ${areas.join(' · ')}`, 9);
  }

  const items = itemsOf(order);
  const equipment = items.filter((item) => str(item.kind) === 'EQUIPMENT');
  const services = items.filter((item) => str(item.kind) === 'SERVICE');
  const materials = items.filter((item) => str(item.kind) === 'MATERIAL');

  if (equipment.length > 0) {
    layout.section('03', 'Equipamento(s)');
    layout.table(
      [
        { title: 'EQUIPAMENTO', width: 170 },
        { title: 'MARCA / MODELO', width: 130 },
        { title: 'Nº SÉRIE / PATRIMÔNIO', width: 120 },
        { title: 'ACESSÓRIOS', width: CONTENT_WIDTH - 170 - 130 - 120 },
      ],
      equipment.map((item) => [
        str(item.description),
        str(item.brandModel),
        str(item.serialNumber),
        str(item.accessories),
      ]),
    );
  }

  layout.section('04', 'Problema relatado / solicitação');
  layout.paragraph(str(order.problem) || '—');

  layout.section('05', 'Diagnóstico técnico');
  layout.paragraph(str(order.diagnosis) || '—');

  if (services.length > 0) {
    layout.section('06', 'Serviços executados');
    layout.table(
      [
        { title: 'DESCRIÇÃO DO SERVIÇO', width: CONTENT_WIDTH - 60 - 100 - 100 },
        { title: 'QTD / H', width: 60, align: 'center' },
        { title: 'VALOR UNIT.', width: 100, align: 'right' },
        { title: 'TOTAL', width: 100, align: 'right' },
      ],
      services.map((item) => [
        str(item.description),
        formatQuantity(item.quantity),
        formatBrl(item.unitValue),
        formatBrl(item.totalValue),
      ]),
    );
    layout.totalLines([{ label: 'Total dos serviços', value: formatBrl(order.laborTotal) }]);
  }

  if (materials.length > 0) {
    layout.section('07', 'Materiais e peças utilizados');
    layout.table(
      [
        { title: 'QTD', width: 50, align: 'center' },
        { title: 'DESCRIÇÃO DO MATERIAL / PEÇA', width: CONTENT_WIDTH - 50 - 100 - 100 },
        { title: 'VALOR UNIT.', width: 100, align: 'right' },
        { title: 'TOTAL', width: 100, align: 'right' },
      ],
      materials.map((item) => [
        formatQuantity(item.quantity),
        str(item.description),
        formatBrl(item.unitValue),
        formatBrl(item.totalValue),
      ]),
    );
    layout.totalLines([{ label: 'Total de materiais', value: formatBrl(order.materialsTotal) }]);
  }

  const entries = Array.isArray(order.entries) ? (order.entries as Record_[]) : [];
  if (entries.length > 0) {
    layout.section('08', 'Registro de atendimento');
    layout.table(
      [
        { title: 'DATA', width: 90 },
        { title: 'CHEGADA', width: 90 },
        { title: 'SAÍDA', width: 90 },
        { title: 'STATUS', width: 130 },
        { title: 'OBSERVAÇÃO', width: CONTENT_WIDTH - 90 - 90 - 90 - 130 },
      ],
      entries.map((entry) => [
        formatDateBr(entry.entryDate),
        entry.arrivedAt ? formatDateTimeBr(entry.arrivedAt) : '—',
        entry.leftAt ? formatDateTimeBr(entry.leftAt) : '—',
        ENTRY_STATUS_LABEL[str(entry.status)] ?? str(entry.status),
        str(entry.notes),
      ]),
    );
  }

  layout.section('09', 'Checklist de qualidade e evidências');
  const checklist = (order.checklist ?? {}) as Record_;
  layout.checklist(
    CHECKLIST_LABELS.map((item) => ({ label: item.label, done: checklist[item.key] === true })),
  );
  const photoCount = Array.isArray(order.photoUrls) ? order.photoUrls.length : 0;
  if (photoCount > 0) {
    layout.paragraph(`Fotos registradas na OS: ${photoCount} (arquivos no CRM da Inova TI).`, 9);
  }
  if (str(order.observations)) {
    layout.paragraph(`Observações: ${str(order.observations)}`);
  }

  layout.section('10', 'Valores e pagamento');
  const totals: { label: string; value: string }[] = [
    { label: 'Mão de obra (serviços)', value: formatBrl(order.laborTotal) },
    { label: 'Materiais e peças', value: formatBrl(order.materialsTotal) },
  ];
  if (num(order.travelValue) > 0) {
    totals.push({ label: 'Deslocamento', value: formatBrl(order.travelValue) });
  }
  totals.push({ label: 'Subtotal', value: formatBrl(order.subtotal) });
  if (num(order.discountValue) > 0) {
    const percent = order.discountPercent ? ` (${formatQuantity(order.discountPercent)}%)` : '';
    totals.push({ label: `Desconto${percent}`, value: `- ${formatBrl(order.discountValue)}` });
  }
  layout.totalLines(totals);
  layout.totalBox('VALOR TOTAL', formatBrl(order.totalValue));
  layout.fields(
    [
      {
        label: 'Forma de pagamento',
        value: paymentSummary(order),
      },
      { label: 'Chave PIX', value: str(order.pixKey) },
      { label: 'Favorecido', value: str(order.pixBeneficiary) },
      { label: 'Vencimento', value: order.dueDate ? formatDateBr(order.dueDate) : '' },
      {
        label: 'Garantia dos serviços',
        value:
          order.warrantyDays !== null && order.warrantyDays !== undefined
            ? `${str(order.warrantyDays)} dias`
            : '',
      },
    ],
    3,
  );

  layout.section('11', 'Termo de aceite e garantia');
  layout.paragraph(
    'Declaro que os serviços descritos nesta Ordem de Serviço foram executados e que recebi o(s) equipamento(s) em perfeito funcionamento, estando de acordo com os valores apresentados.',
  );
  if (str(order.warrantyTerms)) {
    layout.paragraph(str(order.warrantyTerms), 9);
  }
  layout.paragraph(
    'Equipamentos: 01 ano contra defeitos de fabricação, exceto danos causados por descargas elétricas, mau uso ou intervenção de terceiros.',
    9,
  );
  if (str(order.status) === 'DELIVERED' && str(order.acceptedByName)) {
    layout.paragraph(
      `OS aceita eletronicamente por ${str(order.acceptedByName)}` +
        `${str(order.acceptedByDocument) ? ` (documento ${str(order.acceptedByDocument)})` : ''}` +
        ` em ${formatDateTimeBr(order.acceptedAt)}, pelo link de aceite da Inova TI.`,
    );
  } else {
    layout.fields([
      {
        label: 'Técnico responsável — Inova TI (nome e assinatura)',
        value: relationName(order, 'assignedTo', ['name']) || '___________________________',
      },
      {
        label: 'Cliente / responsável (nome, assinatura e documento)',
        value: '___________________________',
      },
    ]);
  }

  return pdf.build();
}
