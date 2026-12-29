import { ConfigService } from '@nestjs/config';
import { AiServicesEmbeddingProvider } from './ai-services-embedding.provider';
import { DisabledEmbeddingProvider } from './disabled-embedding.provider';
import { EmbeddingProvider } from './embedding-provider';

/**
 * Escolhe o provedor pela config: com `AI_EMBEDDINGS_URL` usa o HTTP de
 * `ai-services`; sem ela, fica desligado (busca textual). Default seguro.
 */
export function createEmbeddingProvider(config: ConfigService): EmbeddingProvider {
  const url = config.get<string>('AI_EMBEDDINGS_URL', '') ?? '';
  return url.trim() ? new AiServicesEmbeddingProvider(config) : new DisabledEmbeddingProvider();
}
