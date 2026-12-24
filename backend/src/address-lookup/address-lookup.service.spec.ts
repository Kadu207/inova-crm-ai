import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { AddressLookupService } from './address-lookup.service';
import { normalizeClientAddress } from '../common/client-address';

const comercial = { sub: 'sales-1', role: UserRole.SALES };
const tecnico = { sub: 'tech-1', role: UserRole.SUPPORT };
const leitura = { sub: 'viewer-1', role: UserRole.VIEWER };

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('BuscaCEP — consulta de endereço no backend', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('normaliza CEP com hífen e devolve endereço pronto para proposta/OS', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({
        cep: '36400-000',
        logradouro: '',
        complemento: '',
        bairro: '',
        localidade: 'Conselheiro Lafaiete',
        uf: 'MG',
        ibge: '3118304',
        ddd: '31',
      }),
    ) as never;
    const service = new AddressLookupService();

    await expect(service.lookupCep(comercial, '36400-000')).resolves.toEqual({
      postalCode: '36400-000',
      street: null,
      complement: null,
      neighborhood: null,
      city: 'Conselheiro Lafaiete',
      state: 'MG',
      ibgeCode: '3118304',
      ddd: '31',
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://viacep.com.br/ws/36400000/json/',
      expect.objectContaining({ headers: { Accept: 'application/json' } }),
    );
  });

  it('usa cache para o mesmo CEP e não chama o provedor de novo', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({
        cep: '01001-000',
        logradouro: 'Praça da Sé',
        complemento: 'lado ímpar',
        bairro: 'Sé',
        localidade: 'São Paulo',
        uf: 'SP',
        ibge: '3550308',
        ddd: '11',
      }),
    ) as never;
    const service = new AddressLookupService();

    await service.lookupCep(comercial, '01001000');
    await service.lookupCep(comercial, '01001-000');

    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['123', '3640A000', '36400 000', ''])(
    'recusa CEP malformado sem chamar o provedor: %s',
    async (cep) => {
      global.fetch = jest.fn() as never;
      const service = new AddressLookupService();
      await expect(service.lookupCep(comercial, cep)).rejects.toThrow(BadRequestException);
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it('CEP válido mas inexistente vira 404 em pt-BR', async () => {
    global.fetch = jest.fn(async () => jsonResponse({ erro: 'true' })) as never;
    const service = new AddressLookupService();
    await expect(service.lookupCep(comercial, '99999999')).rejects.toThrow(NotFoundException);
    await expect(service.lookupCep(comercial, '99999999')).rejects.toThrow(
      'CEP não encontrado. Confira os números ou preencha o endereço manualmente.',
    );
  });

  it('falha/rede/resposta inválida do provedor vira erro controlado sem vazar corpo', async () => {
    const service = new AddressLookupService();
    global.fetch = jest.fn(async () => jsonResponse({ segredo: 'não vazar' }, 503)) as never;
    await expect(service.lookupCep(comercial, '36400000')).rejects.toThrow(BadGatewayException);

    global.fetch = jest.fn(async () => {
      throw new Error('socket com detalhe interno');
    }) as never;
    await expect(service.lookupCep(comercial, '36400001')).rejects.toThrow(
      'Não foi possível consultar o CEP agora. Preencha o endereço manualmente ou tente de novo.',
    );

    global.fetch = jest.fn(async () => jsonResponse({ cep: '36400-002' })) as never;
    await expect(service.lookupCep(comercial, '36400002')).rejects.toThrow(BadGatewayException);
  });

  it('técnico e leitura não usam a consulta comercial de CEP', async () => {
    global.fetch = jest.fn() as never;
    const service = new AddressLookupService();
    await expect(service.lookupCep(tecnico, '36400000')).rejects.toThrow(ForbiddenException);
    await expect(service.lookupCep(leitura, '36400000')).rejects.toThrow(ForbiddenException);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('Endereço do cliente — validação no backend', () => {
  it('formata CEP, sobe UF, apara espaços e limpa campo vazio', () => {
    expect(
      normalizeClientAddress({
        clientPostalCode: '36400000',
        clientAddressLine: '  Rua Exemplo  ',
        clientAddressNumber: ' 123 ',
        clientAddressComplement: ' ',
        clientNeighborhood: ' Centro ',
        clientCity: ' Conselheiro Lafaiete ',
        clientState: 'mg',
      }),
    ).toEqual({
      clientPostalCode: '36400-000',
      clientAddressLine: 'Rua Exemplo',
      clientAddressNumber: '123',
      clientAddressComplement: null,
      clientNeighborhood: 'Centro',
      clientCity: 'Conselheiro Lafaiete',
      clientState: 'MG',
    });
  });

  it('preserva campos não enviados em edição parcial', () => {
    expect(normalizeClientAddress({ clientAddressNumber: '456' })).toEqual({
      clientAddressNumber: '456',
    });
  });

  it.each([
    [{ clientPostalCode: '123' }, 'CEP'],
    [{ clientState: 'XX' }, 'UF'],
    [{ clientState: 'Minas Gerais' }, 'UF'],
  ])('recusa endereço inválido: %o', (dto, trecho) => {
    expect(() => normalizeClientAddress(dto)).toThrow(BadRequestException);
    expect(() => normalizeClientAddress(dto)).toThrow(trecho);
  });
});
