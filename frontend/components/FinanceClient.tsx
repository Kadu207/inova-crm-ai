'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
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
};

function money(value: string | number): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return String(value);
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function FinanceClient() {
  const [items, setItems] = useState<ServiceRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [clientName, setClientName] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');

  async function load() {
    const result = await apiFetch<ServiceRecord[] | ListEnvelope<ServiceRecord>>('/invoices');
    if (!result.ok) {
      setError(result.error.message);
      setItems([]);
      return;
    }
    setError(null);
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

  if (items === null && !error) {
    return (
      <>
        <PageHeader
          eyebrow="Financeiro"
          title="Serviços realizados"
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
        title="Serviços realizados"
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
        <div className="flex items-end">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Salvando…' : 'Lançar serviço'}
          </button>
        </div>
        {error ? <p className="text-sm text-bad md:col-span-2">{error}</p> : null}
      </form>

      <p className="mb-3 text-sm text-bone">Total lançado: {money(total)}</p>

      {(items ?? []).length === 0 ? (
        <EmptyState
          title="Nenhum serviço lançado"
          description="Preencha cliente, local e valor para montar o relatório."
        />
      ) : (
        <div className="card-panel table-scroll">
          <table className="w-full min-w-[40rem] text-left text-sm text-bone">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-faint">
              <tr>
                <th className="py-2 pr-4 font-medium">Cliente</th>
                <th className="py-2 pr-4 font-medium">Local</th>
                <th className="py-2 pr-4 font-medium">Serviço</th>
                <th className="py-2 font-medium">Valor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(items ?? []).map((item) => (
                <tr key={item.id}>
                  <td className="py-3 pr-4">{item.clientName || '—'}</td>
                  <td className="py-3 pr-4 text-smoke">{item.location || '—'}</td>
                  <td className="py-3 pr-4 text-smoke">{item.description || item.number}</td>
                  <td className="py-3">{money(item.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
