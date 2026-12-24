import { describe, expect, it } from 'vitest';
import {
  acceptanceMessage,
  buildAcceptanceLink,
  clientAddressPayload,
  emptyClientAddress,
  formatClientAddress,
  maskPostalCode,
  formatBrl,
  mailtoLink,
  parseAcceptanceToken,
  proposalPreviewTotal,
  whatsappLink,
  type Proposal,
} from './documents';

describe('link de aceite', () => {
  it('token vai no fragmento, nunca no caminho/query', () => {
    const link = buildAcceptanceLink('https://crm.exemplo.com.br/', 'proposta', 'inova', 'abc+/=');
    expect(link).toBe('https://crm.exemplo.com.br/aceite/proposta/inova#abc%2B%2F%3D');
    expect(link.split('#')[0]).not.toContain('abc');
    expect(parseAcceptanceToken('#abc%2B%2F%3D')).toBe('abc+/=');
    expect(parseAcceptanceToken('')).toBeNull();
  });

  it('monta mensagem e links de WhatsApp/e-mail só com contato válido', () => {
    const message = acceptanceMessage('os', 'OS-2026-0001', 'https://x/aceite');
    expect(message).toContain('OS-2026-0001');
    expect(whatsappLink('(31) 90000-0000', message)).toContain('https://wa.me/5531900000000');
    expect(whatsappLink('123', message)).toBeNull();
    expect(mailtoLink('cliente@exemplo.com.br', 'Proposta', message)).toContain('mailto:');
    expect(mailtoLink('sem-arroba', 'Proposta', message)).toBeNull();
  });
});

describe('apresentação de valores', () => {
  it('formata BRL e prévia soma só opcionais marcados', () => {
    expect(formatBrl('3000')).toContain('3.000,00');
    const proposal = {
      subtotalEquipment: '2000',
      subtotalServices: '1200',
      discountValue: '200',
      items: [
        { id: 'op1', kind: 'OPTIONAL', totalValue: '350' },
        { id: 'op2', kind: 'OPTIONAL', totalValue: '100' },
      ],
    } as unknown as Proposal;
    expect(proposalPreviewTotal(proposal, new Set())).toBe(3000);
    expect(proposalPreviewTotal(proposal, new Set(['op1']))).toBe(3350);
  });
});

describe('endereço do cliente / BuscaCEP', () => {
  it('aplica máscara, monta payload e formata endereço para exibição', () => {
    expect(maskPostalCode('36400000')).toBe('36400-000');
    expect(maskPostalCode('36400-0009')).toBe('36400-000');
    const address = {
      ...emptyClientAddress(),
      clientPostalCode: '36400-000',
      clientAddressLine: ' Rua Exemplo ',
      clientAddressNumber: '123',
      clientNeighborhood: 'Centro',
      clientCity: 'Conselheiro Lafaiete',
      clientState: 'mg',
    };
    expect(clientAddressPayload(address).clientState).toBe('MG');
    expect(formatClientAddress(address)).toBe(
      'Rua Exemplo, 123 — Centro — Conselheiro Lafaiete/mg — CEP 36400-000',
    );
    expect(formatClientAddress(emptyClientAddress())).toBeNull();
  });
});
