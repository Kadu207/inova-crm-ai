import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module';
import { AiMemoryModule } from '../ai-memory/ai-memory.module';
import { AiAgentsController } from './ai-agents.controller';
import { AiAgentsService } from './ai-agents.service';

// Spec 075 fatia 4: `AiMemoryModule` entra para a IA recuperar memória como contexto.
@Module({
  imports: [EventsModule, AiMemoryModule],
  controllers: [AiAgentsController],
  providers: [AiAgentsService],
  exports: [AiAgentsService],
})
export class AiAgentsModule {}
