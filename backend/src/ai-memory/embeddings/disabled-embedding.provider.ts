import { Injectable } from '@nestjs/common';
import { EmbeddingProvider } from './embedding-provider';

/**
 * Default: sem endpoint de embeddings configurado. A busca continua textual (FTS).
 */
@Injectable()
export class DisabledEmbeddingProvider implements EmbeddingProvider {
  readonly isEnabled = false;
  readonly model = null;

  async embed(): Promise<number[] | null> {
    return null;
  }
}
