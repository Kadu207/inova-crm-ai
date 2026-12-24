import { Module } from '@nestjs/common';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';
import { TelegramBookingNotifier } from './telegram-booking-notifier';
import { FieldExecutionController } from './field-execution.controller';
import { FieldExecutionService } from './field-execution.service';

@Module({
  controllers: [CalendarController, FieldExecutionController],
  providers: [CalendarService, TelegramBookingNotifier, FieldExecutionService],
  exports: [CalendarService, FieldExecutionService],
})
export class CalendarModule {}
