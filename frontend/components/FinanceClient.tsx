'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { LoadingState } from '@/components/LoadingState';
import { PageHeader } from '@/components/PageHeader';
import { apiFetch, unwrapList, type ListEnvelope } from '@/lib/api';

type ServiceRecord = {
  id: string;
  number: string;
  clientName?: string | null;
  location?: string | null;
  description?: string | null;
  amount: string | number;
  status: string;
  createdAt: string;
  dueDate?: string | null;
  paidAt?: string | null;
  paidAmount?: string;
  balance?: string;
  paymentState?: string;
  daysOverdue?: number;
  payments?: { method: string; destinationAccount?: string | null; amount: string }[];
};

function money(value: string | number): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return String(value);
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function FinanceClient() {
  const [items, setItems] = useState<ServiceRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [clientName, setClientName] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [filter, setFilter] = useState('TODOS');
  const [charge, setCharge] = useState('');

  async function load() {
    const result = await apiFetch<ServiceRecord[] | ListEnvelope<ServiceRecord>>('/invoices');
    if (!result.ok) {
      setLoadError(result.error.message);
      setItems([]);
      return;
    }
    setLoadError(null);
    setItems(unwrapList(result.data));
  }

  useEffect(() => {
    void load();
  }, []);

  const total = useMemo(
    () => (items ?? []).reduce((sum, item) => sum + Number(item.amount || 0), 0),
    [items],
  );

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const value = Number(amount.replace(',', '.'));
    if (!clientName.trim() || !Number.isFinite(value)) return;
    setSaving(true);
    const stamp = new Date();
    const number = `OS-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${stamp.getTime().toString().slice(-6)}`;
    const result = await apiFetch<ServiceRecord>('/invoices', {
      method: 'POST',
      body: {
        number,
        clientName: clientName.trim(),
        location: location.trim() || undefined,
        description: description.trim() || undefined,
        amount: value,
        dueDate: dueDate || undefined,
        status: 'SENT',
      },
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setClientName('');
    setLocation('');
    setDescription('');
    setAmount('');
    setError(null);
    await load();
  }

  const visible = (items ?? []).filter((i) => filter === 'TODOS' || i.paymentState === filter);
  const openTotal = (items ?? []).reduce((a, i) => a + Number(i.balance || 0), 0);
  const overdueTotal = (items ?? [])
    .filter((i) => i.paymentState === 'VENCIDO')
    .reduce((a, i) => a + Number(i.balance || 0), 0);
  const receivedTotal = (items ?? []).reduce((a, i) => a + Number(i.paidAmount || 0), 0);
  function askMethod() {
    const m = window.prompt('Forma de pagamento: 1=Dinheiro, 2=Pix, 3=Conta bancária', '2');
    if (!m) return null;
    const method = m === '1' ? 'CASH' : m === '3' ? 'BANK_TRANSFER' : 'PIX';
    const destinationAccount =
      method === 'CASH'
        ? undefined
        : window.prompt('Conta/chave destino (ex.: Pix Inova TI, Banco X conta Y)') || undefined;
    return { method, destinationAccount };
  }
  async function act(id: string, path: string) {
    const body = path === 'pay' ? askMethod() : {};
    if (path === 'pay' && !body) return;
    const r = await apiFetch<{ message?: string }>(`/invoices/${id}/${path}`, { method: 'POST', body });
    if (!r.ok) {
      setError(r.error.message);
      return;
    }
    if (path === 'charge') setCharge(r.data.message ?? '');
    await load();
  }
  async function partial(id: string, balance?: string) {
    const v = window.prompt(`Valor recebido (saldo ${money(balance || 0)})`);
    if (!v) return;
    const r = await apiFetch<ServiceRecord>(`/invoices/${id}/payments`, {
      method: 'POST',
      body: { amount: Number(v.replace(',', '.')), ...(askMethod() ?? {}) },
    });
    if (!r.ok) {
      setError(r.error.message);
      return;
    }
    await load();
  }
  if (items === null && !error) {
    return (
      <>
        <PageHeader
          eyebrow="Financeiro"
          title="Recebimentos"
          description="Lance o serviço com cliente, local e valor."
        />
        <LoadingState />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Financeiro"
        title="Recebimentos"
        description="Registros para o relatório comercial: cliente, local, descrição e valor."
      />
      <form
        className="card-panel mb-4 grid gap-3 md:grid-cols-2"
        onSubmit={(e) => void onSubmit(e)}
      >
        <label className="text-sm text-smoke">
          Cliente
          <input
            className="input-field mt-1"
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            required
          />
        </label>
        <label className="text-sm text-smoke">
          Local
          <input
            className="input-field mt-1"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Cidade, endereço ou unidade"
          />
        </label>
        <label className="text-sm text-smoke md:col-span-2">
          Serviço realizado
          <textarea
            className="input-field mt-1 min-h-[4.5rem]"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="O que foi feito"
          />
        </label>
        <label className="text-sm text-smoke">
          Valor (R$)
          <input
            className="input-field mt-1"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
        </label>
        <label className="text-sm text-smoke">
          Vencimento
          <input
            type="date"
            className="input-field mt-1"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </label>
        <div className="flex items-end">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Salvando…' : 'Lançar serviço'}
          </button>
        </div>
        {error ? <p className="text-sm text-bad md:col-span-2">{error}</p> : null}
        {loadError ? (
          <p className="text-sm text-bad md:col-span-2">
            Não foi possível carregar os lançamentos: {loadError}
          </p>
        ) : null}
      </form>

      <p className="mb-3 text-sm text-bone">Total lançado: {money(total)}</p>

      <div className="mb-4 grid gap-3 md:grid-cols-3">
        <div className="card-panel">
          Em aberto<div className="text-xl">{money(openTotal)}</div>
        </div>
        <div className="card-panel">
          Vencido<div className="text-xl text-red-400">{money(overdueTotal)}</div>
        </div>
        <div className="card-panel">
          Recebido<div className="text-xl text-emerald-400">{money(receivedTotal)}</div>
        </div>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        {['TODOS', 'ABERTO', 'PARCIAL', 'VENCIDO', 'QUITADO'].map((f) => (
          <button
            key={f}
            className={filter === f ? 'btn-primary' : 'btn-ghost'}
            onClick={() => setFilter(f)}
          >
            {f}
          </button>
        ))}
        <button
          className="btn-ghost"
          onClick={() =>
            void apiFetch('/invoices/receivables/alerts/run', { method: 'POST', body: {} }).then(
              () => load(),
            )
          }
        >
          Alertar vencidos
        </button>
      </div>
      {charge && (
        <div className="card-panel mb-4">
          <p className="whitespace-pre-wrap text-sm">{charge}</p>
          <button
            className="btn-primary mt-2"
            onClick={() => void navigator.clipboard.writeText(charge)}
          >
            Copiar cobrança
          </button>
        </div>
      )}
      {(items ?? []).length === 0 && !loadError ? (
        <EmptyState
          title="Nenhum lançamento ainda"
          description="Não há recebimentos lançados neste tenant. O lançamento nasce do formulário acima (cliente, local e valor); ordens de serviço e propostas não geram lançamento automaticamente."
        />
      ) : (items ?? []).length === 0 ? null : (
        <div className="card-panel table-scroll">
          <table className="w-full min-w-[40rem] text-left text-sm text-bone">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
              <tr>
                <th className="py-2 pr-4 font-medium">Cliente</th>
                <th className="py-2 pr-4 font-medium">Local</th>
                <th className="py-2 pr-4 font-medium">Serviço</th>
                <th className="py-2 pr-4 font-medium">Valor / saldo</th>
                <th className="py-2 pr-4 font-medium">Vencimento</th>
                <th className="py-2 pr-4 font-medium">Situação</th>
                <th className="py-2 font-medium">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visible.map((item) => (
                <tr key={item.id}>
                  <td className="py-3 pr-4">{item.clientName || '—'}</td>
                  <td className="py-3 pr-4 text-smoke">{item.location || '—'}</td>
                  <td className="py-3 pr-4 text-smoke">{item.description || item.number}</td>
                  <td className="py-3 pr-4">
                    {money(item.amount)}
                    <div className="text-xs text-smoke">
                      saldo {money(item.balance || 0)} · recebido {money(item.paidAmount || 0)}
                      {item.payments?.[0]
                        ? ` · ${item.payments[0].method}${item.payments[0].destinationAccount ? ' → ' + item.payments[0].destinationAccount : ''}`
                        : ''}
                    </div>
                  </td>
                  <td className="py-3 pr-4 text-smoke">
                    {item.dueDate ? new Date(item.dueDate).toLocaleDateString('pt-BR') : '—'}
                    {item.daysOverdue ? ` (${item.daysOverdue}d atraso)` : ''}
                  </td>
                  <td className="py-3 pr-4">
                    <span
                      className={
                        item.paymentState === 'QUITADO'
                          ? 'text-emerald-400'
                          : item.paymentState === 'VENCIDO'
                            ? 'text-red-400'
                            : item.paymentState === 'PARCIAL'
                              ? 'text-amber-300'
                              : 'text-bone'
                      }
                    >
                      {item.paymentState || item.status}
                    </span>
                  </td>
                  <td className="py-3">
                    <div className="flex flex-wrap gap-2">
                      {item.paymentState !== 'QUITADO' && (
                        <button className="btn-ghost" onClick={() => void act(item.id, 'pay')}>
                          Quitar
                        </button>
                      )}
                      {item.paymentState !== 'QUITADO' && (
                        <button
                          className="btn-ghost"
                          onClick={() => void partial(item.id, item.balance)}
                        >
                          Recebi parte
                        </button>
                      )}
                      {item.paymentState !== 'QUITADO' && (
                        <button className="btn-ghost" onClick={() => void act(item.id, 'charge')}>
                          Cobrar
                        </button>
                      )}
                      {item.paymentState === 'QUITADO' && (
                        <button className="btn-ghost" onClick={() => void act(item.id, 'reopen')}>
                          Reabrir
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
