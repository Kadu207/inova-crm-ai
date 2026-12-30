import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { EventsModule } from '../events/events.module';
import { FinanceTelegramNotifier } from './finance-telegram-notifier';
import { FinanceManagementModule } from '../finance-management/finance-management.module';

@Module({
  imports: [EventsModule, FinanceManagementModule],
  controllers: [FinanceController],
  providers: [FinanceService, FinanceTelegramNotifier],
  exports: [FinanceService],
})
export class FinanceModule {}
