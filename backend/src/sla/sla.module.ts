import { Module } from '@nestjs/common';
import { SlaController } from './sla.controller';
import { SlaService } from './sla.service';
import { SlaTelegramNotifier } from './sla-telegram-notifier';

@Module({
  controllers: [SlaController],
  providers: [SlaService, SlaTelegramNotifier],
  exports: [SlaService],
})
export class SlaModule {}
