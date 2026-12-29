'use client';

import { useState } from 'react';
import { apiFetch } from '@/lib/api';
import {
  formatDateTime,
  mailtoLink,
  maskPostalCode,
  PAYMENT_METHOD_LABEL,
  whatsappLink,
  type CepLookupResult,
  type ClientAddressDraft,
  type ClientDataDraft,
  type PaymentDraft,
} from '@/lib/documents';

export type ItemDraft = {
  kind: string;
  description: string;
  quantity: string;
  unitValue: string;
  unitCost: string;
  brandModel?: string;
  serialNumber?: string;
  accessories?: string;
};

export function emptyItem(kind: string): ItemDraft {
  return { kind, description: '', quantity: '1', unitValue: '0', unitCost: '' };
}

export function itemDraftsToPayload(items: ItemDraft[], withEquipmentFields = false) {
  return items
    .filter((item) => item.description.trim() !== '')
    .map((item) => ({
      kind: item.kind,
      description: item.description.trim(),
      quantity: Number(item.quantity.replace(',', '.')) || 1,
      unitValue: Number(item.unitValue.replace(',', '.')) || 0,
      ...(item.unitCost.trim() !== ''
        ? { unitCost: Number(item.unitCost.replace(',', '.')) || 0 }
        : {}),
      ...(withEquipmentFields && item.kind === 'EQUIPMENT'
        ? {
            brandModel: item.brandModel?.trim() || undefined,
            serialNumber: item.serialNumber?.trim() || undefined,
            accessories: item.accessories?.trim() || undefined,
          }
        : {}),
    }));
}

/** Editor de itens (apresentação; totais são calculados pelo backend). */
export function ItemsEditor({
  items,
  onChange,
  kinds,
  showCost,
  withEquipmentFields = false,
}: {
  items: ItemDraft[];
  onChange: (items: ItemDraft[]) => void;
  kinds: { value: string; label: string }[];
  showCost: boolean;
  withEquipmentFields?: boolean;
}) {
  function update(index: number, patch: Partial<ItemDraft>) {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  return (
    <div className="space-y-3">
      {items.map((item, index) => (
        <div key={index} className="rounded-md border border-line bg-void p-3">
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr_5rem_7rem_7rem_auto]">
            <label className="text-xs text-smoke">
              Tipo
              <select
                className="input-field mt-1"
                value={item.kind}
                onChange={(e) => update(index, { kind: e.target.value })}
              >
                {kinds.map((kind) => (
                  <option key={kind.value} value={kind.value}>
                    {kind.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-smoke">
              Descrição
              <input
                className="input-field mt-1"
                value={item.description}
                onChange={(e) => update(index, { description: e.target.value })}
                placeholder="Ex.: Câmera IP bullet 2MP"
              />
            </label>
            <label className="text-xs text-smoke">
              Qtd
              <input
                className="input-field mt-1"
                inputMode="decimal"
                value={item.quantity}
                onChange={(e) => update(index, { quantity: e.target.value })}
              />
            </label>
            <label className="text-xs text-smoke">
              Valor unit. (R$)
              <input
                className="input-field mt-1"
                inputMode="decimal"
                value={item.unitValue}
                onChange={(e) => update(index, { unitValue: e.target.value })}
              />
            </label>
            {showCost ? (
              <label className="text-xs text-smoke">
                Custo unit. (interno)
                <input
                  className="input-field mt-1"
                  inputMode="decimal"
                  value={item.unitCost}
                  onChange={(e) => update(index, { unitCost: e.target.value })}
                  placeholder="p/ margem"
                />
              </label>
            ) : (
              <span />
            )}
            <button
              type="button"
              className="btn-ghost self-end text-xs"
              onClick={() => onChange(items.filter((_, i) => i !== index))}
              disabled={items.length === 1}
            >
              Remover
            </button>
          </div>
          {withEquipmentFields && item.kind === 'EQUIPMENT' ? (
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <label className="text-xs text-smoke">
                Marca / modelo
                <input
                  className="input-field mt-1"
                  value={item.brandModel ?? ''}
                  onChange={(e) => update(index, { brandModel: e.target.value })}
                />
              </label>
              <label className="text-xs text-smoke">
                Nº série / patrimônio
                <input
                  className="input-field mt-1"
                  value={item.serialNumber ?? ''}
                  onChange={(e) => update(index, { serialNumber: e.target.value })}
                />
              </label>
              <label className="text-xs text-smoke">
                Acessórios entregues
                <input
                  className="input-field mt-1"
                  value={item.accessories ?? ''}
                  onChange={(e) => update(index, { accessories: e.target.value })}
                />
              </label>
            </div>
          ) : null}
        </div>
      ))}
      <button
        type="button"
        className="btn-ghost text-xs"
        onClick={() => onChange([...items, emptyItem(kinds[0].value)])}
      >
        + Adicionar item
      </button>
      <p className="text-xs text-faint">
        Os totais são calculados pelo sistema ao salvar — o valor digitado aqui é só o unitário.
        {showCost ? ' Custo é interno e nunca aparece para o cliente nem para o técnico.' : ''}
      </p>
    </div>
  );
}

/**
 * Link de aceite gerado: aparece uma única vez (o sistema guarda só o hash).
 * Envio é manual pelo comercial — copiar, WhatsApp ou e-mail do contato.
 */
export function AcceptanceLinkBox({
  link,
  message,
  phone,
  email,
  subject,
  expiresAt,
}: {
  link: string;
  message: string;
  phone?: string | null;
  email?: string | null;
  subject: string;
  expiresAt?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const wa = whatsappLink(phone, message);
  const mail = mailtoLink(email, subject, message);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="rounded-md border border-flame/50 bg-flame/10 p-4">
      <p className="text-sm font-medium text-bone">Link de aceite do cliente (copie agora)</p>
      <p className="mt-1 text-xs text-smoke">
        Por segurança, o link completo só aparece nesta tela, uma única vez. Se perder, use
        “Reenviar link” para gerar outro (o anterior para de funcionar).
        {expiresAt ? ` Validade do link: ${formatDateTime(expiresAt)}.` : ''}
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          className="input-field flex-1"
          readOnly
          value={link}
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className="btn-primary" onClick={() => void copy()}>
          {copied ? 'Copiado!' : 'Copiar link'}
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {wa ? (
          <a className="btn-ghost text-xs" href={wa} target="_blank" rel="noreferrer">
            Enviar pelo WhatsApp do contato
          </a>
        ) : null}
        {mail ? (
          <a className="btn-ghost text-xs" href={mail}>
            Enviar por e-mail do contato
          </a>
        ) : null}
        {!wa && !mail ? (
          <p className="text-xs text-faint">
            Contato sem telefone/e-mail cadastrado: copie o link e envie pelo canal que você usa com
            o cliente. O envio fica registrado na auditoria do documento.
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm text-smoke">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

/**
 * Endereço do cliente com BuscaCEP. A consulta vai ao backend do CRM
 * (/address-lookup/cep/:cep), nunca direto ao provedor. Preenche logradouro,
 * bairro, cidade e UF mantendo tudo editável; número/complemento são do
 * cliente e não são sobrescritos. CEP de cidade inteira pode vir sem rua.
 */
export function ClientAddressFields({
  value,
  onChange,
}: {
  value: ClientAddressDraft;
  onChange: (value: ClientAddressDraft) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [lastLookup, setLastLookup] = useState('');

  function update(patch: Partial<ClientAddressDraft>) {
    onChange({ ...value, ...patch });
  }

  async function lookup(force = false) {
    const digits = value.clientPostalCode.replace(/\D/g, '');
    if (digits.length !== 8) {
      if (force) setMessage('Informe um CEP com 8 dígitos para buscar.');
      return;
    }
    if (!force && digits === lastLookup) return;
    setBusy(true);
    setMessage(null);
    const result = await apiFetch<CepLookupResult>(`/address-lookup/cep/${digits}`);
    setBusy(false);
    if (!result.ok) {
      setMessage(result.error.message);
      return;
    }
    setLastLookup(digits);
    onChange({
      ...value,
      clientPostalCode: result.data.postalCode,
      clientAddressLine: result.data.street ?? value.clientAddressLine,
      clientNeighborhood: result.data.neighborhood ?? value.clientNeighborhood,
      clientCity: result.data.city,
      clientState: result.data.state,
    });
    setMessage(
      result.data.street
        ? 'Endereço preenchido pelo CEP. Confira número e complemento.'
        : 'CEP localizado. Complete logradouro, número e bairro.',
    );
  }

  return (
    <fieldset className="space-y-3 rounded-md border border-line bg-void p-3">
      <legend className="px-1 text-sm font-medium text-bone">Endereço do cliente</legend>
      <div className="grid gap-3 sm:grid-cols-[10rem_auto_1fr_7rem]">
        <label className="text-xs text-smoke">
          CEP
          <input
            className="input-field mt-1"
            inputMode="numeric"
            autoComplete="postal-code"
            placeholder="00000-000"
            value={value.clientPostalCode}
            onChange={(e) => update({ clientPostalCode: maskPostalCode(e.target.value) })}
            onBlur={() => void lookup()}
          />
        </label>
        <button
          type="button"
          className="btn-ghost self-end text-xs"
          disabled={busy}
          onClick={() => void lookup(true)}
        >
          {busy ? 'Buscando…' : 'Buscar CEP'}
        </button>
        <label className="text-xs text-smoke">
          Logradouro
          <input
            className="input-field mt-1"
            autoComplete="street-address"
            value={value.clientAddressLine}
            onChange={(e) => update({ clientAddressLine: e.target.value })}
            placeholder="Rua, avenida…"
          />
        </label>
        <label className="text-xs text-smoke">
          Número
          <input
            className="input-field mt-1"
            value={value.clientAddressNumber}
            onChange={(e) => update({ clientAddressNumber: e.target.value })}
            placeholder="123"
          />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_5rem]">
        <label className="text-xs text-smoke">
          Complemento
          <input
            className="input-field mt-1"
            value={value.clientAddressComplement}
            onChange={(e) => update({ clientAddressComplement: e.target.value })}
            placeholder="Sala, bloco, referência…"
          />
        </label>
        <label className="text-xs text-smoke">
          Bairro
          <input
            className="input-field mt-1"
            value={value.clientNeighborhood}
            onChange={(e) => update({ clientNeighborhood: e.target.value })}
          />
        </label>
        <label className="text-xs text-smoke">
          Cidade
          <input
            className="input-field mt-1"
            autoComplete="address-level2"
            value={value.clientCity}
            onChange={(e) => update({ clientCity: e.target.value })}
          />
        </label>
        <label className="text-xs text-smoke">
          UF
          <input
            className="input-field mt-1 uppercase"
            autoComplete="address-level1"
            maxLength={2}
            value={value.clientState}
            onChange={(e) => update({ clientState: e.target.value.toUpperCase() })}
            placeholder="MG"
          />
        </label>
      </div>
      {message ? <p className="text-xs text-smoke">{message}</p> : null}
    </fieldset>
  );
}

/**
 * Dados do cliente PF/PJ (spec 072) — só apresentação; validação de
 * CPF/CNPJ, telefone e WhatsApp é do backend.
 */
export function ClientDataFields({
  value,
  onChange,
}: {
  value: ClientDataDraft;
  onChange: (value: ClientDataDraft) => void;
}) {
  function update(patch: Partial<ClientDataDraft>) {
    onChange({ ...value, ...patch });
  }
  const isPj = value.clientType === 'PJ';
  return (
    <fieldset className="space-y-3 rounded-md border border-line bg-void p-3">
      <legend className="px-1 text-sm font-medium text-bone">Dados do cliente</legend>
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr_14rem]">
        <label className="text-xs text-smoke">
          Tipo
          <select
            className="input-field mt-1"
            value={value.clientType}
            onChange={(e) => update({ clientType: e.target.value })}
          >
            <option value="">Selecione…</option>
            <option value="PF">Pessoa física</option>
            <option value="PJ">Pessoa jurídica</option>
          </select>
        </label>
        <label className="text-xs text-smoke">
          {isPj ? 'Razão social' : 'Nome do cliente'}
          <input
            className="input-field mt-1"
            autoComplete="name"
            value={value.clientName}
            onChange={(e) => update({ clientName: e.target.value })}
            placeholder={isPj ? 'Empresa LTDA' : 'Nome completo'}
          />
        </label>
        <label className="text-xs text-smoke">
          {isPj ? 'CNPJ' : 'CPF'}
          <input
            className="input-field mt-1"
            inputMode="text"
            value={value.clientDocument}
            onChange={(e) => update({ clientDocument: e.target.value })}
            placeholder={isPj ? '00.000.000/0001-00' : '000.000.000-00'}
          />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs text-smoke">
          Contato responsável{isPj ? ' *' : ''}
          <input
            className="input-field mt-1"
            value={value.clientContactName}
            onChange={(e) => update({ clientContactName: e.target.value })}
            placeholder="Quem responde pela empresa"
          />
        </label>
        <label className="text-xs text-smoke">
          Telefone (com DDD)
          <input
            className="input-field mt-1"
            inputMode="tel"
            autoComplete="tel"
            value={value.clientPhone}
            onChange={(e) => update({ clientPhone: e.target.value })}
            placeholder="(31) 3333-4444"
          />
        </label>
        <label className="text-xs text-smoke">
          WhatsApp (celular com DDD)
          <input
            className="input-field mt-1"
            inputMode="tel"
            value={value.clientWhatsapp}
            onChange={(e) => update({ clientWhatsapp: e.target.value })}
            placeholder="(31) 99999-8888"
          />
        </label>
        <label className="text-xs text-smoke">
          E-mail
          <input
            className="input-field mt-1"
            inputMode="email"
            autoComplete="email"
            value={value.clientEmail}
            onChange={(e) => update({ clientEmail: e.target.value })}
            placeholder="contato@empresa.com.br"
          />
        </label>
      </div>
      <p className="text-xs text-faint">
        Rascunho pode ficar incompleto; para enviar ao diretor e ao cliente, o sistema exige cliente
        completo (telefone e WhatsApp), endereço e forma de pagamento.
      </p>
    </fieldset>
  );
}

/**
 * Meios de pagamento (spec 073): pelo menos dois distintos. Simulação é
 * calculada pelo backend; taxa só diretor/gestor altera (backend recusa).
 */
export function PaymentFields({
  value,
  onChange,
  canEditFee,
}: {
  value: PaymentDraft;
  onChange: (value: PaymentDraft) => void;
  canEditFee: boolean;
}) {
  const options =
    value.options.length >= 2
      ? value.options
      : [
          ...value.options,
          { method: '', installments: '1', cardFeePercent: '', feeBearer: 'COMPANY' },
        ];
  function update(index: number, patch: Partial<PaymentDraft['options'][number]>) {
    onChange({ options: options.map((o, i) => (i === index ? { ...o, ...patch } : o)) });
  }
  return (
    <fieldset className="space-y-3 rounded-md border border-line bg-void p-3">
      <legend className="px-1 text-sm font-medium text-bone">
        Meios de pagamento (pelo menos dois)
      </legend>
      {options.map((option, index) => {
        const isCard = option.method === 'CREDIT_CARD' || option.method === 'DEBIT_CARD';
        const canInstallments = option.method === 'CREDIT_CARD' || option.method === 'BOLETO';
        return (
          <div key={index} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-xs text-smoke">
              Meio {index + 1}
              <select
                className="input-field mt-1"
                value={option.method}
                onChange={(e) => update(index, { method: e.target.value })}
              >
                <option value="">Selecione…</option>
                {[
                  'PIX',
                  'CASH',
                  'DEBIT_CARD',
                  'CREDIT_CARD',
                  'BOLETO',
                  'BANK_TRANSFER',
                  'OTHER',
                ].map((method) => (
                  <option key={method} value={method}>
                    {PAYMENT_METHOD_LABEL[method]}
                  </option>
                ))}
              </select>
            </label>
            {canInstallments ? (
              <label className="text-xs text-smoke">
                Parcelas
                <input
                  className="input-field mt-1"
                  inputMode="numeric"
                  type="number"
                  min={1}
                  max={21}
                  value={option.installments}
                  onChange={(e) => update(index, { installments: e.target.value })}
                />
              </label>
            ) : null}
            {isCard ? (
              <>
                <label className="text-xs text-smoke">
                  Taxa da máquina (%)
                  <input
                    className="input-field mt-1"
                    inputMode="decimal"
                    disabled={!canEditFee}
                    value={option.cardFeePercent}
                    onChange={(e) => update(index, { cardFeePercent: e.target.value })}
                    placeholder="Ex.: 3,50"
                  />
                </label>
                <label className="text-xs text-smoke">
                  Quem absorve a taxa
                  <select
                    className="input-field mt-1"
                    disabled={!canEditFee}
                    value={option.feeBearer}
                    onChange={(e) => update(index, { feeBearer: e.target.value })}
                  >
                    <option value="COMPANY">Empresa (líquido menor)</option>
                    <option value="CLIENT">Cliente (total maior)</option>
                  </select>
                </label>
              </>
            ) : null}
            {options.length > 2 ? (
              <button
                type="button"
                className="self-end text-xs text-smoke underline"
                onClick={() => onChange({ options: options.filter((_, i) => i !== index) })}
              >
                Remover
              </button>
            ) : null}
          </div>
        );
      })}
      {options.length < 6 ? (
        <button
          type="button"
          className="text-xs text-smoke underline"
          onClick={() =>
            onChange({
              options: [
                ...options,
                { method: '', installments: '1', cardFeePercent: '', feeBearer: 'COMPANY' },
              ],
            })
          }
        >
          Adicionar meio de pagamento
        </button>
      ) : null}
      {!canEditFee ? (
        <p className="text-xs text-faint">A taxa da máquina é informada pelo diretor/gestor.</p>
      ) : null}
    </fieldset>
  );
}
