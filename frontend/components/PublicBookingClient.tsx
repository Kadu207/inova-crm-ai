'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import {
  BRAZILIAN_UFS,
  buildBookingPayload,
  formatDayLabel,
  formatSlotTime,
  PUBLIC_BOOKING_TENANT,
  SERVICE_OPTIONS,
  validatePublicBooking,
  type PublicAvailability,
  type PublicBookingForm,
} from '@/lib/public-booking';

type BookingResponse = {
  status: string;
  startsAt: string;
  bookingMode: string;
  message: string;
};

const emptyForm: PublicBookingForm = {
  name: '',
  whatsapp: '',
  city: '',
  state: 'MG',
  serviceType: 'TECHNICAL_VISIT',
  description: '',
  privacyAccepted: false,
  website: '',
};

export function PublicBookingClient() {
  const [availability, setAvailability] = useState<PublicAvailability | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [form, setForm] = useState<PublicBookingForm>(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<BookingResponse | null>(null);

  const loadSlots = useCallback(async () => {
    setLoadingSlots(true);
    const result = await apiFetch<PublicAvailability>(
      `/calendar/public/availability?tenant=${PUBLIC_BOOKING_TENANT}`,
      { auth: false },
    );
    setLoadingSlots(false);
    if (!result.ok) {
      setError('Não conseguimos carregar os horários agora. Tente de novo em instantes.');
      return;
    }
    setAvailability(result.data);
    const firstOpen = result.data.days.find((day) => day.slots.length > 0);
    setSelectedDay((current) =>
      current && result.data.days.some((day) => day.date === current && day.slots.length > 0)
        ? current
        : (firstOpen?.date ?? null),
    );
  }, []);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  const daySlots = useMemo(
    () => availability?.days.find((day) => day.date === selectedDay)?.slots ?? [],
    [availability, selectedDay],
  );

  function update<K extends keyof PublicBookingForm>(key: K, value: PublicBookingForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const validation = validatePublicBooking(form, selectedSlot);
    if (validation || !selectedSlot) {
      setError(validation);
      return;
    }
    setError(null);
    setSubmitting(true);
    const result = await apiFetch<BookingResponse>(
      `/calendar/public/booking-requests?tenant=${PUBLIC_BOOKING_TENANT}`,
      { method: 'POST', auth: false, body: buildBookingPayload(form, selectedSlot) },
    );
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error.message || 'Não conseguimos enviar sua solicitação.');
      if (result.error.status === 409) {
        setSelectedSlot(null);
        void loadSlots();
      }
      return;
    }
    setDone(result.data);
  }

  if (done) {
    return (
      <section className="card-panel mx-auto max-w-xl text-center" aria-live="polite">
        <p className="text-sm font-medium uppercase tracking-wide text-flame">
          Solicitação enviada
        </p>
        <h2 className="mt-2 font-display text-2xl text-bone">Recebemos seu pedido</h2>
        <p className="mt-3 text-smoke">
          {done.message} Horário solicitado:{' '}
          <strong className="text-bone">
            {formatDayLabel(done.startsAt.slice(0, 10))} às {formatSlotTime(done.startsAt)}
          </strong>
          . O horário fica segurado enquanto confirmamos com você pelo WhatsApp.
        </p>
        <a
          className="btn-primary mt-6"
          href="https://wa.me/5531997840377?text=Ol%C3%A1!%20Acabei%20de%20solicitar%20um%20atendimento%20pela%20p%C3%A1gina%20de%20hor%C3%A1rios."
          target="_blank"
          rel="noreferrer"
        >
          Falar no WhatsApp
        </a>
      </section>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
      <section className="card-panel" aria-labelledby="horarios-title">
        <h2 id="horarios-title" className="font-display text-xl text-bone">
          1. Escolha um horário livre
        </h2>
        <p className="mt-1 text-sm text-smoke">
          Atendimento de {availability?.durationMinutes ?? 60} min, seg–sex 8h–18h30 e sáb
          8h30–12h30 (horário de Brasília). Você solicita e confirmamos pelo WhatsApp.
        </p>

        {loadingSlots ? (
          <p className="mt-6 text-sm text-smoke">Carregando horários…</p>
        ) : availability ? (
          <>
            <div className="mt-5 flex gap-2 overflow-x-auto pb-2" role="listbox" aria-label="Dia">
              {availability.days.map((day) => (
                <button
                  key={day.date}
                  type="button"
                  disabled={day.slots.length === 0}
                  onClick={() => {
                    setSelectedDay(day.date);
                    setSelectedSlot(null);
                  }}
                  className={`shrink-0 rounded-md border px-3 py-2 text-sm capitalize transition-colors disabled:opacity-35 ${
                    selectedDay === day.date
                      ? 'border-flame bg-flame font-semibold text-[#160b04]'
                      : 'border-line text-bone hover:border-flame'
                  }`}
                  aria-selected={selectedDay === day.date}
                >
                  {formatDayLabel(day.date)}
                </button>
              ))}
            </div>
            {daySlots.length > 0 ? (
              <div
                className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4"
                aria-label="Horários livres"
              >
                {daySlots.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => setSelectedSlot(slot)}
                    className={`rounded-md border px-2 py-2.5 text-sm transition-colors ${
                      selectedSlot === slot
                        ? 'border-flame bg-flame font-semibold text-[#160b04]'
                        : 'border-line text-bone hover:border-flame'
                    }`}
                    aria-pressed={selectedSlot === slot}
                  >
                    {formatSlotTime(slot, availability.timezone)}
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm text-smoke">Sem horários livres neste dia.</p>
            )}
          </>
        ) : (
          <button type="button" className="btn-ghost mt-6" onClick={() => void loadSlots()}>
            Tentar carregar de novo
          </button>
        )}
      </section>

      <section className="card-panel" aria-labelledby="dados-title">
        <h2 id="dados-title" className="font-display text-xl text-bone">
          2. Seus dados
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="name" className="mb-1 block text-sm text-smoke">
              Nome
            </label>
            <input
              id="name"
              className="input-field"
              autoComplete="name"
              required
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="whatsapp" className="mb-1 block text-sm text-smoke">
              WhatsApp com DDD
            </label>
            <input
              id="whatsapp"
              className="input-field"
              autoComplete="tel"
              inputMode="tel"
              required
              placeholder="(31) 99999-0000"
              value={form.whatsapp}
              onChange={(e) => update('whatsapp', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="city" className="mb-1 block text-sm text-smoke">
              Cidade
            </label>
            <input
              id="city"
              className="input-field"
              autoComplete="address-level2"
              required
              value={form.city}
              onChange={(e) => update('city', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="state" className="mb-1 block text-sm text-smoke">
              UF
            </label>
            <select
              id="state"
              className="input-field"
              value={form.state}
              onChange={(e) => update('state', e.target.value)}
            >
              {BRAZILIAN_UFS.map((uf) => (
                <option key={uf} value={uf}>
                  {uf}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="serviceType" className="mb-1 block text-sm text-smoke">
              Tipo de serviço
            </label>
            <select
              id="serviceType"
              className="input-field"
              value={form.serviceType}
              onChange={(e) => update('serviceType', e.target.value)}
            >
              {SERVICE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="description" className="mb-1 block text-sm text-smoke">
              Descreva o que você precisa <span className="text-faint">(opcional)</span>
            </label>
            <textarea
              id="description"
              className="input-field"
              rows={3}
              maxLength={1000}
              value={form.description}
              onChange={(e) => update('description', e.target.value)}
            />
          </div>
        </div>

        {/* Honeypot anti-spam: pessoas não veem nem preenchem. */}
        <div
          aria-hidden="true"
          className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden"
        >
          <label htmlFor="website">Site</label>
          <input
            id="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={form.website}
            onChange={(e) => update('website', e.target.value)}
          />
        </div>

        <div className="mt-5 rounded-md border border-line bg-void p-4 text-sm text-smoke">
          <p>
            <strong className="text-bone">Para que usamos seus dados:</strong> só para confirmar
            este atendimento, falar com você pelo WhatsApp e organizar a visita do técnico. Não
            vendemos seus dados nem usamos para outra finalidade sem você saber.
          </p>
          <label htmlFor="privacyAccepted" className="mt-3 flex cursor-pointer items-start gap-3">
            <input
              id="privacyAccepted"
              type="checkbox"
              required
              className="mt-1 h-4 w-4 accent-[#fb640a]"
              checked={form.privacyAccepted}
              onChange={(e) => update('privacyAccepted', e.target.checked)}
            />
            <span>
              Li e concordo com o uso dos meus dados para este atendimento, conforme a{' '}
              <Link href="/privacidade" target="_blank" className="text-flame underline">
                Política de Privacidade
              </Link>
              .
            </span>
          </label>
        </div>

        {selectedSlot ? (
          <p className="mt-4 text-sm text-smoke" aria-live="polite">
            Horário escolhido:{' '}
            <strong className="text-bone">
              {formatDayLabel(selectedSlot.slice(0, 10))} às {formatSlotTime(selectedSlot)}
            </strong>
          </p>
        ) : null}
        {error ? (
          <p className="mt-4 text-sm text-red-400" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn-primary mt-5 w-full" disabled={submitting}>
          {submitting ? 'Enviando…' : 'Solicitar atendimento'}
        </button>
      </section>
    </form>
  );
}
