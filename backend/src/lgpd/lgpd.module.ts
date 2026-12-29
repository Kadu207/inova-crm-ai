import { Module } from '@nestjs/common';
import { AiMemoryModule } from '../ai-memory/ai-memory.module';
import { LgpdController } from './lgpd.controller';
import { LgpdService } from './lgpd.service';

// Spec 072 fatia 2: AiMemoryModule fornece AiMemoryService para o purge esquecer
// a memória de IA do titular expurgado (direito ao esquecimento) na mesma tx.
@Module({
  imports: [AiMemoryModule],
  controllers: [LgpdController],
  providers: [LgpdService],
  exports: [LgpdService],
})
export class LgpdModule {}
