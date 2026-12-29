import { Module } from '@nestjs/common';
import { AiMemoryController } from './ai-memory.controller';
import { AiMemoryService } from './ai-memory.service';
import { ConversationMemoryService } from './conversation-memory.service';

/**
 * Spec 072 — memória permanente da IA do CRM. PrismaService é global; nada a
 * importar. Fatia 1 expõe `AiMemoryService`; a Fatia 2 adiciona
 * `ConversationMemoryService` (ingestão automática de resumo) e ambos são
 * exportados para o purge LGPD (spec 018), o cron de plataforma e a Fatia 4
 * reaproveitarem.
 */
@Module({
  controllers: [AiMemoryController],
  providers: [AiMemoryService, ConversationMemoryService],
  exports: [AiMemoryService, ConversationMemoryService],
})
export class AiMemoryModule {}
