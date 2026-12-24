import { Module } from '@nestjs/common';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';
import { TelegramBookingNotifier } from './telegram-booking-notifier';
import { FieldExecutionController } from './field-execution.controller';
import { FieldExecutionService } from './field-execution.service';
import { FieldReminderTelegramNotifier } from './field-reminder-telegram-notifier';
import { FieldRouteRemindersController } from './field-route-reminders.controller';
import { FieldRouteRemindersService } from './field-route-reminders.service';

@Module({
  controllers: [CalendarController, FieldExecutionController, FieldRouteRemindersController],
  providers: [
    CalendarService,
    TelegramBookingNotifier,
    FieldExecutionService,
    FieldReminderTelegramNotifier,
    FieldRouteRemindersService,
  ],
  exports: [CalendarService, FieldExecutionService, FieldRouteRemindersService],
})
export class CalendarModule {}
