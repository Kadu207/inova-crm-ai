import { Module } from '@nestjs/common';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';
import { TelegramBookingNotifier } from './telegram-booking-notifier';

@Module({
  controllers: [CalendarController],
  providers: [CalendarService, TelegramBookingNotifier],
  exports: [CalendarService],
})
export class CalendarModule {}
