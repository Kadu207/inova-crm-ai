import { BadRequestException } from '@nestjs/common';
import { ClientType } from '../generated/prisma/client';
import { normalizeContactIdentity, normalizeInstagram } from './contact-identity';

/**
 * Spec 076 Fatia 0 — normalização/validação do cadastro de cliente PF/PJ em
 * Contact. Regra no backend, reusando common/client-data.ts. Função pura:
 * campo ausente (undefined) preserva; null/vazio limpa; formato errado = 400.
 */

describe('Spec 076 — normalizeInstagram', () => {
  it('remove @ inicial, minúsculas e trim', () => {
    expect(normalizeInstagram('@TiInova')).toBe('tiinova');
    expect(normalizeInstagram('TiInova')).toBe('tiinova');
    expect(normalizeInstagram('  tiinova ')).toBe('tiinova');
    expect(normalizeInstagram('@@tiinova')).toBe('tiinova');
  });

  it('vazio vira null; undefined preserva; null limpa', () => {
    expect(normalizeInstagram('   ')).toBeNull();
    expect(normalizeInstagram('@')).toBeNull();
    expect(normalizeInstagram(null)).toBeNull();
    expect(normalizeInstagram(undefined)).toBeUndefined();
  });
});

describe('Spec 076 — normalizeContactIdentity', () => {
  it('PF com CPF válido grava formatado; CPF inválido é 400', () => {
    const ok = normalizeContactIdentity({
      personType: ClientType.PF,
      document: '52998224725',
    });
    expect(ok.personType).toBe(ClientType.PF);
    expect(ok.document).toBe('529.982.247-25');

    expect(() =>
      normalizeContactIdentity({ personType: ClientType.PF, document: '529.982.247-24' }),
    ).toThrow(BadRequestException);
  });

  it('PJ com CNPJ válido (numérico e alfanumérico) grava; inválido é 400', () => {
    expect(
      normalizeContactIdentity({ personType: ClientType.PJ, document: '11222333000181' }).document,
    ).toBe('11.222.333/0001-81');
    expect(
      normalizeContactIdentity({ personType: ClientType.PJ, document: '12.ABC.345/01DE-35' })
        .document,
    ).toBe('12.ABC.345/01DE-35');
    expect(() =>
      normalizeContactIdentity({ personType: ClientType.PJ, document: '11.222.333/0001-82' }),
    ).toThrow(BadRequestException);
  });

  it('PJ com um CPF (documento incompatível com o tipo) é 400', () => {
    expect(() =>
      normalizeContactIdentity({ personType: ClientType.PJ, document: '529.982.247-25' }),
    ).toThrow(BadRequestException);
  });

  it('sem personType aceita CPF ou CNPJ válido; lixo é 400', () => {
    expect(normalizeContactIdentity({ document: '529.982.247-25' }).document).toBe(
      '529.982.247-25',
    );
    expect(normalizeContactIdentity({ document: '11222333000181' }).document).toBe(
      '11.222.333/0001-81',
    );
    expect(() => normalizeContactIdentity({ document: '123' })).toThrow(BadRequestException);
  });

  // CodeRabbit #106 item 1: letra num "CPF" não pode escorregar. isValidCpf
  // ignora não-dígitos e formatDocument preserva alfanumérico (por causa do CNPJ
  // alfanumérico), então 'X52998224725' seria gravado como CPF inválido sob PF.
  it('PF com documento contendo letra é 400 (não grava CPF alfanumérico inválido)', () => {
    expect(() =>
      normalizeContactIdentity({ personType: ClientType.PF, document: 'X52998224725' }),
    ).toThrow(BadRequestException);
    // CPF numérico e pontuado seguem válidos.
    expect(
      normalizeContactIdentity({ personType: ClientType.PF, document: '52998224725' }).document,
    ).toBe('529.982.247-25');
    expect(
      normalizeContactIdentity({ personType: ClientType.PF, document: '529.982.247-25' }).document,
    ).toBe('529.982.247-25');
  });

  it('sem personType, documento com letra "parecendo CPF" é 400; CNPJ alfanumérico segue ok', () => {
    expect(() => normalizeContactIdentity({ document: 'X52998224725' })).toThrow(
      BadRequestException,
    );
    // CNPJ alfanumérico (14 chars) continua aceito no caminho sem tipo.
    expect(normalizeContactIdentity({ document: '12.ABC.345/01DE-35' }).document).toBe(
      '12.ABC.345/01DE-35',
    );
  });

  it('no PATCH, o tipo atual (current.personType) decide a validação quando só o documento vem', () => {
    // muda nada de tipo, manda CNPJ, tipo atual é PJ → ok
    expect(
      normalizeContactIdentity({ document: '11222333000181' }, { personType: ClientType.PJ })
        .document,
    ).toBe('11.222.333/0001-81');
    // tipo atual PF, manda um CNPJ → 400 (PF espera CPF)
    expect(() =>
      normalizeContactIdentity({ document: '11222333000181' }, { personType: ClientType.PF }),
    ).toThrow(BadRequestException);
  });

  it('troca de tipo sem reenviar o documento revalida o documento ATUAL (PF→PJ com CPF gravado é 400)', () => {
    // CPF já gravado (formatado), PATCH muda só o tipo para PJ → documento atual
    // incompatível com PJ → 400 (senão o CPF ficaria gravado sob PJ).
    expect(() =>
      normalizeContactIdentity(
        { personType: ClientType.PJ },
        { personType: ClientType.PF, document: '529.982.247-25' },
      ),
    ).toThrow(BadRequestException);
  });

  // CodeRabbit #106 (re-review) item 1: o ramo de revalidação ao trocar para PF
  // usava só isValidCpf(current.document), que ignora letras — um legado como
  // 'X52998224725' escorregaria e ficaria sob PF. Espelha o guard do caminho
  // principal (hasLetters antes de isValidCpf).
  it('troca de tipo para PF rejeita documento atual com letra (legado alfanumérico é 400)', () => {
    expect(() =>
      normalizeContactIdentity(
        { personType: ClientType.PF },
        { personType: null, document: 'X52998224725' },
      ),
    ).toThrow(BadRequestException);
  });

  it('troca de tipo compatível com o documento atual é aceita (não força 400 nem reescreve)', () => {
    // documento atual já é um CNPJ válido; troca PF→PJ → ok, document preservado (ausente na saída)
    const out = normalizeContactIdentity(
      { personType: ClientType.PJ },
      { personType: ClientType.PF, document: '11.222.333/0001-81' },
    );
    expect(out.personType).toBe(ClientType.PJ);
    expect('document' in out).toBe(false);
  });

  it('troca de tipo reenviando um documento novo valida o enviado, não o atual', () => {
    const out = normalizeContactIdentity(
      { personType: ClientType.PJ, document: '11222333000181' },
      { personType: ClientType.PF, document: '529.982.247-25' },
    );
    expect(out.document).toBe('11.222.333/0001-81');
  });

  it('troca de tipo limpando o documento (null) não dispara revalidação', () => {
    const out = normalizeContactIdentity(
      { personType: ClientType.PJ, document: null },
      { personType: ClientType.PF, document: '529.982.247-25' },
    );
    expect(out.personType).toBe(ClientType.PJ);
    expect(out.document).toBeNull();
  });

  it('whatsapp não-celular é 400; celular válido grava formatado', () => {
    expect(normalizeContactIdentity({ whatsapp: '31999998888' }).whatsapp).toBe('(31) 99999-8888');
    expect(() => normalizeContactIdentity({ whatsapp: '(31) 3333-4444' })).toThrow(
      BadRequestException,
    );
  });

  it('phoneSecondary inválido é 400; fixo/celular válido grava formatado', () => {
    expect(normalizeContactIdentity({ phoneSecondary: '3133334444' }).phoneSecondary).toBe(
      '(31) 3333-4444',
    );
    expect(() => normalizeContactIdentity({ phoneSecondary: '123' })).toThrow(BadRequestException);
  });

  it('instagram normaliza no fluxo completo', () => {
    expect(normalizeContactIdentity({ instagram: '@TiInova' }).instagram).toBe('tiinova');
  });

  it('campo ausente (undefined) preserva; null/vazio limpa; nada inventado', () => {
    const out = normalizeContactIdentity({ document: null, whatsapp: '   ', instagram: undefined });
    expect(out.document).toBeNull();
    expect(out.whatsapp).toBeNull();
    expect('instagram' in out).toBe(false);
    expect('personType' in out).toBe(false);
    expect('phoneSecondary' in out).toBe(false);
  });
});
