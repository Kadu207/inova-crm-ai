import { AiServicesEmbeddingProvider } from './ai-services-embedding.provider';

function configOf(map: Record<string, string>) {
  return { get: jest.fn((key: string, def?: string) => map[key] ?? def) };
}

type FetchMock = jest.Mock<Promise<unknown>, unknown[]>;

function setFetch(mock: FetchMock) {
  (globalThis as { fetch?: unknown }).fetch = mock as unknown as typeof fetch;
}

describe('AiServicesEmbeddingProvider', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    (globalThis as { fetch?: unknown }).fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('desligado sem AI_EMBEDDINGS_URL (isEnabled false, embed → null, sem fetch)', async () => {
    const fetchMock: FetchMock = jest.fn();
    setFetch(fetchMock);
    const provider = new AiServicesEmbeddingProvider(configOf({}) as never);
    expect(provider.isEnabled).toBe(false);
    expect(await provider.embed('oi')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ligado: posta input sanitizado e parseia {embedding}', async () => {
    const fetchMock: FetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ embedding: [0.1, 0.2, 0.3] }),
    });
    setFetch(fetchMock);
    const provider = new AiServicesEmbeddingProvider(
      configOf({
        AI_EMBEDDINGS_URL: 'http://ai-services:9500/v1/embeddings',
        AI_EMBEDDINGS_TOKEN: 'tkn',
        AI_EMBEDDINGS_MODEL: 'modelo-x',
      }) as never,
    );
    expect(provider.isEnabled).toBe(true);
    expect(provider.model).toBe('modelo-x');

    const vec = await provider.embed('cliente senha: hunter2 prefere WhatsApp', 't1');
    expect(vec).toEqual([0.1, 0.2, 0.3]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://ai-services:9500/v1/embeddings');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer tkn');
    const body = JSON.parse(init.body as string) as { tenant_id: string; input: string };
    expect(body.tenant_id).toBe('t1');
    expect(body.input).toContain('[REDACTED]');
    expect(body.input).not.toContain('hunter2');
  });

  it('parseia formato {data:[{embedding}]}', async () => {
    const fetchMock: FetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ embedding: [1, 2] }] }),
    });
    setFetch(fetchMock);
    const provider = new AiServicesEmbeddingProvider(
      configOf({ AI_EMBEDDINGS_URL: 'http://x/embeddings' }) as never,
    );
    expect(await provider.embed('texto')).toEqual([1, 2]);
  });

  it('degrada para null em HTTP não-200', async () => {
    const fetchMock: FetchMock = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    setFetch(fetchMock);
    const provider = new AiServicesEmbeddingProvider(
      configOf({ AI_EMBEDDINGS_URL: 'http://x/embeddings' }) as never,
    );
    expect(await provider.embed('texto')).toBeNull();
  });

  it('degrada para null quando o fetch lança (erro/timeout)', async () => {
    const fetchMock: FetchMock = jest.fn().mockRejectedValue(new Error('timeout'));
    setFetch(fetchMock);
    const provider = new AiServicesEmbeddingProvider(
      configOf({ AI_EMBEDDINGS_URL: 'http://x/embeddings' }) as never,
    );
    expect(await provider.embed('texto')).toBeNull();
  });

  it('input vazio não chama o serviço', async () => {
    const fetchMock: FetchMock = jest.fn();
    setFetch(fetchMock);
    const provider = new AiServicesEmbeddingProvider(
      configOf({ AI_EMBEDDINGS_URL: 'http://x/embeddings' }) as never,
    );
    expect(await provider.embed('   ')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
