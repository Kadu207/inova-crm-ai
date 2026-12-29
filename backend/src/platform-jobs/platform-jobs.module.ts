import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AiMemoryModule } from '../ai-memory/ai-memory.module';
import { CalendarModule } from '../calendar/calendar.module';
import { LgpdModule } from '../lgpd/lgpd.module';
import { OpportunitiesModule } from '../opportunities/opportunities.module';
import { PlatformJobsService } from './platform-jobs.service';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    OpportunitiesModule,
    LgpdModule,
    CalendarModule,
    AiMemoryModule,
  ],
  providers: [PlatformJobsService],
})
export class PlatformJobsModule {}
