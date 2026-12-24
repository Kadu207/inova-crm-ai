import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, assertCommercial } from '../common/document-access';
import { normalizePostalCode } from '../common/client-address';

export type CepLookupResult = {
  postalCode: string;
  street: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string;
  state: string;
  ibgeCode: string | null;
  ddd: string | null;
};

type ViaCepPayload = {
  erro?: unknown;
  cep?: unknown;
  logradouro?: unknown;
  complemento?: unknown;
  bairro?: unknown;
  localidade?: unknown;
  uf?: unknown;
  ibge?: unknown;
  ddd?: unknown;
};

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 1000;
const LOOKUP_TIMEOUT_MS = 5000;
const PROVIDER_ERROR_MESSAGE =
  'Não foi possível consultar o CEP agora. Preencha o endereço manualmente ou tente de novo.';

function clean(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * BuscaCEP de propostas/OS: consulta o ViaCEP pelo backend (a tela nunca
 * chama o provedor direto), com validação de formato antes, timeout, cache
 * de sucesso e erros em pt-BR sem vazar corpo/detalhe do provedor.
 * CEP de município inteiro pode vir sem rua/bairro — a tela mantém os
 * campos editáveis e o backend valida o endereço final ao salvar.
 */
@Injectable()
export class AddressLookupService {
  private readonly cache = new Map<string, { expiresAt: number; result: CepLookupResult }>();

  async lookupCep(actor: Actor, rawCep: string): Promise<CepLookupResult> {
    assertCommercial(actor);
    if (typeof rawCep !== 'string' || !rawCep.trim()) {
      throw new BadRequestException('Informe um CEP válido com 8 dígitos (ex.: 36400-000).');
    }
    const postalCode = normalizePostalCode(rawCep);
    const digits = postalCode.replace('-', '');

    const cached = this.cache.get(digits);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.result };
    }
    if (cached) this.cache.delete(digits);

    let payload: ViaCepPayload;
    try {
      const response = await fetch(`https://viacep.com.br/ws/${digits}/json/`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new BadGatewayException(PROVIDER_ERROR_MESSAGE);
      }
      payload = (await response.json()) as ViaCepPayload;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      throw new BadGatewayException(PROVIDER_ERROR_MESSAGE);
    }

    if (!payload || typeof payload !== 'object') {
      throw new BadGatewayException(PROVIDER_ERROR_MESSAGE);
    }
    // ViaCEP responde 200 com {"erro":"true"} para CEP inexistente.
    if (payload.erro) {
      throw new NotFoundException(
        'CEP não encontrado. Confira os números ou preencha o endereço manualmente.',
      );
    }

    const city = clean(payload.localidade);
    const state = clean(payload.uf)?.toUpperCase() ?? null;
    const returnedCep = clean(payload.cep);
    if (!city || !state || !/^[A-Z]{2}$/.test(state)) {
      throw new BadGatewayException(PROVIDER_ERROR_MESSAGE);
    }
    if (returnedCep && returnedCep.replace(/\D/g, '') !== digits) {
      throw new BadGatewayException(PROVIDER_ERROR_MESSAGE);
    }

    const result: CepLookupResult = {
      postalCode,
      street: clean(payload.logradouro),
      complement: clean(payload.complemento),
      neighborhood: clean(payload.bairro),
      city,
      state,
      ibgeCode: clean(payload.ibge),
      ddd: clean(payload.ddd),
    };

    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(digits, { expiresAt: Date.now() + CACHE_TTL_MS, result });
    return { ...result };
  }
}
