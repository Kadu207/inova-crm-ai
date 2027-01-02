import { BadRequestException } from '@nestjs/common';
import {
  buildContactSearchPlan,
  parseSearchFields,
  normalizeNameTerm,
  normalizeHandleTerm,
  normalizePhoneTerm,
  CONTACT_SEARCH_FIELDS,
} from './contact-search-query';

/**
 * Spec 076 Fatia 1 — normalização/classificação pura (§6.2), cobrindo os
 * critérios §6.7 1–6 no nível do termo (o casamento de banco é gated).
 */
describe('contact-search-query — normalização', () => {
  describe('normalizeNameTerm (acento-insensível, por palavra)', () => {
    it('remove acentos, minúsculas e colapsa pontuação/espaço', () => {
      expect(normalizeNameTerm('João da Silva')).toBe('joao da silva');
      expect(normalizeNameTerm('  Silva,   João ')).toBe('silva joao');
      expect(normalizeNameTerm('MARIA')).toBe('maria');
    });
  });

  describe('normalizeHandleTerm', () => {
    it('tira @ inicial, minúsculas, trim', () => {
      expect(normalizeHandleTerm('@TiInova')).toBe('tiinova');
      expect(normalizeHandleTerm(' tiinova ')).toBe('tiinova');
    });
  });

  describe('normalizePhoneTerm', () => {
    it('remove DDI 55 só quando 12–13 dígitos', () => {
      expect(normalizePhoneTerm('+55 31 99784-0377')).toBe('31997840377');
      expect(normalizePhoneTerm('(31) 99784-0377')).toBe('31997840377');
      expect(normalizePhoneTerm('9784')).toBe('9784');
      expect(normalizePhoneTerm('5599')).toBe('5599'); // 4 díg: não é DDI
    });
  });
});

describe('parseSearchFields', () => {
  it('ausente/vazio → todos os campos', () => {
    expect(parseSearchFields(undefined)).toEqual([...CONTACT_SEARCH_FIELDS]);
    expect(parseSearchFields(null)).toEqual([...CONTACT_SEARCH_FIELDS]);
    expect(parseSearchFields('  ')).toEqual([...CONTACT_SEARCH_FIELDS]);
  });

  it('CSV válido recorta e dedup', () => {
    expect(parseSearchFields('document, name ,document')).toEqual(['document', 'name']);
  });

  it('token fora do enum → 400', () => {
    expect(() => parseSearchFields('document,address')).toThrow(BadRequestException);
    expect(() => parseSearchFields('telefone')).toThrow(BadRequestException);
  });
});

describe('buildContactSearchPlan — classificação (§6.2)', () => {
  it('vazio / só formatação → empty (critério 5)', () => {
    expect(buildContactSearchPlan('').empty).toBe(true);
    expect(buildContactSearchPlan('   ').empty).toBe(true);
    expect(buildContactSearchPlan('() - . +').empty).toBe(true);
  });

  it('1–2 chars não numérico → empty (critério 5)', () => {
    expect(buildContactSearchPlan('jo').empty).toBe(true);
    expect(buildContactSearchPlan('a b').empty).toBe(true); // "ab" = 2
  });

  it('nome: palavras em AND, acento-insensível (critério 1)', () => {
    const plan = buildContactSearchPlan('joão silva');
    expect(plan.empty).toBe(false);
    expect(plan.name).toEqual({ words: ['joao', 'silva'] });
    expect(buildContactSearchPlan('Silva, João').name).toEqual({ words: ['silva', 'joao'] });
  });

  it('nome comum também reserva e-mail e instagram', () => {
    const plan = buildContactSearchPlan('tii');
    expect(plan.name).toEqual({ words: ['tii'] });
    expect(plan.email).toEqual({ needle: 'tii' });
    expect(plan.instagram).toEqual({ needle: 'tii' });
  });

  it('numérico puro → documento + telefone (critérios 2 e 3)', () => {
    expect(buildContactSearchPlan('123456').document).toEqual({ digits: '123456' });
    expect(buildContactSearchPlan('123.456').document).toEqual({ digits: '123456' });
    expect(buildContactSearchPlan('123456').phone).toEqual({ digits: '123456' });
    expect(buildContactSearchPlan('(31) 99784-0377').phone).toEqual({ digits: '31997840377' });
    expect(buildContactSearchPlan('+55 31 99784-0377').phone).toEqual({ digits: '31997840377' });
    expect(buildContactSearchPlan('9784').phone).toEqual({ digits: '9784' });
  });

  it('numérico com < 3 dígitos → empty', () => {
    expect(buildContactSearchPlan('12').empty).toBe(true);
  });

  it('@handle → só instagram (critério 4)', () => {
    const plan = buildContactSearchPlan('@tiinova');
    expect(plan.instagram).toEqual({ needle: 'tiinova' });
    expect(plan.name).toBeUndefined();
    expect(plan.email).toBeUndefined();
  });

  it('e-mail (@ no meio) → só e-mail (critério 4)', () => {
    const plan = buildContactSearchPlan('MARIA@');
    expect(plan.email).toEqual({ needle: 'maria@' });
    expect(plan.name).toBeUndefined();
    expect(plan.instagram).toBeUndefined();
  });

  it('fields recorta o plano (critério 6)', () => {
    const onlyDoc = buildContactSearchPlan('joao silva', ['document']);
    expect(onlyDoc.empty).toBe(true); // nome não casa em document
    const onlyName = buildContactSearchPlan('123456', ['name']);
    expect(onlyName.empty).toBe(true); // número não casa em name
    const docOfNumber = buildContactSearchPlan('123456', ['document']);
    expect(docOfNumber.document).toEqual({ digits: '123456' });
    expect(docOfNumber.phone).toBeUndefined();
  });
});
