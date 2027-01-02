import { UserRole } from '../generated/prisma/client';
import { presentContact } from './contact-presenter';

/**
 * Spec 076 Fatia 0 — máscara de documento na ficha por papel (§5 itens 6–7).
 * Mais restritiva que a 072: SALES vê mascarado no contato.
 */

const contact = {
  id: 'c1',
  name: 'Fulano',
  document: '529.982.247-25',
  instagram: 'tiinova',
  whatsapp: '(31) 99999-8888',
  phoneSecondary: '(31) 3333-4444',
};

const director = { sub: 'a', role: UserRole.ADMIN };
const manager = { sub: 'm', role: UserRole.MANAGER };
const superAdmin = { sub: 's', role: UserRole.SUPER_ADMIN };
const sales = { sub: 'v', role: UserRole.SALES };
const support = { sub: 't', role: UserRole.SUPPORT };
const viewer = { sub: 'r', role: UserRole.VIEWER };

describe('Spec 076 — presentContact (máscara de documento)', () => {
  it('ficha: SUPER_ADMIN/ADMIN/MANAGER veem documento completo', () => {
    for (const actor of [superAdmin, director, manager]) {
      expect(presentContact(contact, actor).document).toBe('529.982.247-25');
    }
  });

  it('ficha: SALES, SUPPORT e VIEWER veem documento mascarado', () => {
    for (const actor of [sales, support, viewer]) {
      const out = presentContact(contact, actor);
      expect(out.document).not.toBe('529.982.247-25');
      expect(out.document).not.toContain('982');
      expect(out.document).not.toBeNull();
    }
  });

  it('listagem/busca mascaram para TODOS (inclusive ADMIN)', () => {
    for (const actor of [superAdmin, director, manager, sales, viewer]) {
      expect(presentContact(contact, actor, { list: true }).document).not.toBe('529.982.247-25');
    }
  });

  it('sem ator, mascara (fail-safe)', () => {
    expect(presentContact(contact, null).document).not.toBe('529.982.247-25');
    expect(presentContact(contact, undefined).document).not.toBe('529.982.247-25');
  });

  it('documento nulo permanece nulo; outros campos intactos', () => {
    const out = presentContact({ id: 'c2', name: 'X', document: null }, viewer);
    expect(out.document).toBeNull();
    const full = presentContact(contact, director);
    expect(full.name).toBe('Fulano');
    expect(full.instagram).toBe('tiinova');
  });
});

describe('Spec 076 — presentContact (máscara de WhatsApp, decisão de Carlos)', () => {
  it('ficha: SUPER_ADMIN/ADMIN/MANAGER veem o WhatsApp completo', () => {
    for (const actor of [superAdmin, director, manager]) {
      expect(presentContact(contact, actor).whatsapp).toBe('(31) 99999-8888');
    }
  });

  it('ficha: SALES, SUPPORT e VIEWER veem o WhatsApp mascarado', () => {
    for (const actor of [sales, support, viewer]) {
      const out = presentContact(contact, actor);
      expect(out.whatsapp).toBe('(31) 9****-**88');
      expect(out.whatsapp).not.toContain('9999');
    }
  });

  it('listagem/busca mascaram o WhatsApp para TODOS (inclusive ADMIN)', () => {
    for (const actor of [superAdmin, director, manager, sales, viewer]) {
      expect(presentContact(contact, actor, { list: true }).whatsapp).toBe('(31) 9****-**88');
    }
  });

  it('sem ator, mascara o WhatsApp (fail-safe)', () => {
    expect(presentContact(contact, null).whatsapp).toBe('(31) 9****-**88');
    expect(presentContact(contact, undefined).whatsapp).toBe('(31) 9****-**88');
  });

  it('WhatsApp nulo permanece nulo; phoneSecondary e instagram seguem visíveis', () => {
    const out = presentContact({ id: 'c3', name: 'Y', document: null, whatsapp: null }, viewer);
    expect(out.whatsapp).toBeNull();
    const masked = presentContact(contact, sales);
    expect(masked.phoneSecondary).toBe('(31) 3333-4444');
    expect(masked.instagram).toBe('tiinova');
  });
});
