export const PRIVACY_POLICY_VERSION = '2026-12-20';
export const PUBLIC_BOOKING_TENANT = 'inova';

export type PublicAvailability = {
  timezone: string;
  durationMinutes: number;
  days: { date: string; slots: string[] }[];
};

export type PublicBookingForm = {
  name: string;
  whatsapp: string;
  city: string;
  state: string;
  serviceType: string;
  description: string;
  privacyAccepted: boolean;
  website: string;
};

export const SERVICE_OPTIONS = [
  { value: 'TECHNICAL_VISIT', label: 'Visita técnica' },
  { value: 'INSTALLATION', label: 'Instalação' },
  { value: 'MAINTENANCE', label: 'Manutenção' },
  { value: 'QUOTE', label: 'Orçamento' },
  { value: 'FOLLOW_UP', label: 'Retorno / acompanhamento' },
  { value: 'OTHER', label: 'Outro' },
] as const;

export const BRAZILIAN_UFS = [
  'AC',
  'AL',
  'AP',
  'AM',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MT',
  'MS',
  'MG',
  'PA',
  'PB',
  'PR',
  'PE',
  'PI',
  'RJ',
  'RN',
  'RS',
  'RO',
  'RR',
  'SC',
  'SP',
  'SE',
  'TO',
] as const;

export function formatSlotTime(iso: string, timezone = 'America/Sao_Paulo'): string {
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).format(new Date(iso));
}

export function formatDayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const label = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
  return label.replace('.', '');
}

export function validatePublicBooking(form: PublicBookingForm, slot: string | null): string | null {
  if (!slot) return 'Escolha um horário livre para continuar.';
  if (form.name.trim().length < 2) return 'Informe seu nome.';
  if (form.whatsapp.replace(/\D/g, '').length < 10) return 'Informe um WhatsApp válido com DDD.';
  if (!form.city.trim()) return 'Informe a cidade do atendimento.';
  if (!(BRAZILIAN_UFS as readonly string[]).includes(form.state))
    return 'Selecione a UF do atendimento.';
  if (!form.privacyAccepted) return 'Para enviar, confirme que leu como usamos seus dados.';
  return null;
}

export function buildBookingPayload(
  form: PublicBookingForm,
  slot: string,
  acceptedAt = new Date(),
) {
  return {
    startsAt: slot,
    name: form.name.trim(),
    whatsapp: form.whatsapp.trim(),
    city: form.city.trim(),
    state: form.state,
    serviceType: form.serviceType,
    description: form.description.trim() || undefined,
    website: form.website,
    privacyAccepted: true,
    privacyPolicyVersion: PRIVACY_POLICY_VERSION,
    privacyAcceptedAt: acceptedAt.toISOString(),
  };
}
