import { Module } from '@nestjs/common';
import { AiMemoryController } from './ai-memory.controller';
import { AiMemoryService } from './ai-memory.service';

/**
 * Spec 072 fatia 1 — memória permanente da IA do CRM. PrismaService é global;
 * nada a importar. Exporta o service para a Fatia 2 (ingestão automática) e a
 * Fatia 4 (injeção de contexto nas chamadas de IA) reaproveitarem.
 */
@Module({
  controllers: [AiMemoryController],
  providers: [AiMemoryService],
  exports: [AiMemoryService],
})
export class AiMemoryModule {}
