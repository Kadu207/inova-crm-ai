'use client';

/**
 * Spec 038 — acompanhamento do cliente (layout A claro).
 * Token vai no fragmento da URL (#...), fora de log de servidor.
 * Backend responde só status/horário/técnico, sem notas/foto/assinatura.
 */

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { formatDay, formatTime } from '@/lib/field-app';

type ClientView = {
  status: string;
  statusLabel: string;
  serviceType?: string | null;
  startsAt: string;
  endsAt: string;
  address?: string | null;
  technicianName?: string | null;
};

export function FieldClientView() {
  const [view, setView] = useState<ClientView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = window.location.hash.replace(/^#/, '');
    if (!token) {
      setError('Link incompleto. Peça um novo link à Inova TI.');
      return;
    }
    void apiFetch<ClientView>(`/calendar/public/field/${encodeURIComponent(token)}`, {
      auth: false,
    }).then((result) => {
      if (result.ok) setView(result.data);
      else setError('Link não encontrado ou expirado. Peça um novo link à Inova TI.');
    });
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl items-center bg-[#f4f1ec] p-4 text-[#1b1b1d]">
      <section className="w-full rounded-2xl bg-white p-6 shadow">
        <p className="text-sm font-medium text-[#b8480c]">Inova TI · Acompanhamento</p>
        {error ? <p className="mt-4 text-sm">{error}</p> : null}
        {!view && !error ? <p className="mt-4 text-sm">Carregando seu atendimento…</p> : null}
        {view ? (
          <div className="mt-4 space-y-3">
            <h1 className="text-2xl font-semibold">{view.statusLabel}</h1>
            <p className="text-sm">
              {formatDay(view.startsAt)} · {formatTime(view.startsAt)}–{formatTime(view.endsAt)}
            </p>
            {view.technicianName ? <p className="text-sm">Técnico: {view.technicianName}</p> : null}
            {view.address ? <p className="text-sm">{view.address}</p> : null}
            <p className="pt-2 text-sm opacity-70">
              Qualquer dúvida, fale com a Inova TI pelo WhatsApp (31) 99784-0377.
            </p>
          </div>
        ) : null}
      </section>
    </main>
  );
}
