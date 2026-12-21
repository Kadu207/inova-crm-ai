import { describe, expect, it } from 'vitest';
import {
  buildBookingPayload,
  formatDayLabel,
  formatSlotTime,
  PRIVACY_POLICY_VERSION,
  validatePublicBooking,
  type PublicBookingForm,
} from './public-booking';

const form: PublicBookingForm = {
  name: 'Maria Silva',
  whatsapp: '(31) 99999-0000',
  city: 'Conselheiro Lafaiete',
  state: 'MG',
  serviceType: 'TECHNICAL_VISIT',
  description: 'Wi-Fi caindo',
  privacyAccepted: true,
  website: '',
};

describe('public booking (fase 2, PR 5)', () => {
  it('formata horário e dia em pt-BR', () => {
    expect(formatSlotTime('2026-12-22T11:00:00.000Z')).toBe('08:00');
    expect(formatDayLabel('2026-12-22')).toContain('22/12');
  });

  it('exige horário e aceite de privacidade', () => {
    expect(validatePublicBooking(form, null)).toContain('horário');
    expect(
      validatePublicBooking({ ...form, privacyAccepted: false }, '2026-12-22T11:00:00.000Z'),
    ).toContain('seus dados');
    expect(validatePublicBooking(form, '2026-12-22T11:00:00.000Z')).toBeNull();
  });

  it('monta payload com aceite, versão, honeypot e sem campos vazios', () => {
    const payload = buildBookingPayload(
      { ...form, description: '  ' },
      '2026-12-22T11:00:00.000Z',
      new Date('2026-12-20T21:30:00.000Z'),
    );
    expect(payload).toMatchObject({
      startsAt: '2026-12-22T11:00:00.000Z',
      privacyAccepted: true,
      privacyPolicyVersion: PRIVACY_POLICY_VERSION,
      privacyAcceptedAt: '2026-12-20T21:30:00.000Z',
      website: '',
    });
    expect(payload.description).toBeUndefined();
  });
});
