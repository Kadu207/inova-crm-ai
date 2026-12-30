/**
 * Spec 075 fatia 3 — porta de embeddings. O backend segue a fonte da regra; a
 * geração do vetor fica atrás desta porta (HTTP para `ai-services`). Quando a porta
 * está desligada (default), a busca degrada para textual (RNF-07, degradação honesta).
 */
export const EMBEDDING_PROVIDER = 'EMBEDDING_PROVIDER';

export interface EmbeddingProvider {
  /** true só quando há endpoint de embeddings configurado. */
  readonly isEnabled: boolean;
  /** rótulo do modelo (para gravar em `embeddingModel`); null quando desligado. */
  readonly model: string | null;
  /**
   * Devolve o vetor do texto, ou `null` para degradar (desligado/erro/timeout).
   * Nunca lança: a indisponibilidade do provedor não pode derrubar a request.
   */
  embed(text: string, tenantId?: string): Promise<number[] | null>;
}
