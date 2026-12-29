import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiMemoryController } from './ai-memory.controller';
import { AiMemoryService } from './ai-memory.service';
import { ConversationMemoryService } from './conversation-memory.service';
import { EMBEDDING_PROVIDER } from './embeddings/embedding-provider';
import { createEmbeddingProvider } from './embeddings/embedding-provider.factory';

/**
 * Spec 072 — memória permanente da IA do CRM. PrismaService é global; nada a
 * importar. Fatia 1 expõe `AiMemoryService`; a Fatia 2 adiciona
 * `ConversationMemoryService` (ingestão automática de resumo); a Fatia 3 provê a
 * porta de embeddings (`EMBEDDING_PROVIDER`) por fábrica — desligada por default,
 * ligada só com `AI_EMBEDDINGS_URL`. Tudo exportado para o purge LGPD (spec 018),
 * o cron de plataforma e a Fatia 4 reaproveitarem.
 */
@Module({
  controllers: [AiMemoryController],
  providers: [
    {
      provide: EMBEDDING_PROVIDER,
      useFactory: (config: ConfigService) => createEmbeddingProvider(config),
      inject: [ConfigService],
    },
    AiMemoryService,
    ConversationMemoryService,
  ],
  exports: [AiMemoryService, ConversationMemoryService],
})
export class AiMemoryModule {}
