import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CalendarEventStatus,
  CalendarServiceType,
  TaskPriority,
} from '../../generated/prisma/client';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsEnum,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCalendarEventDto {
  @ApiProperty()
  @IsString()
  @MaxLength(300)
  title!: string;

  @ApiProperty()
  @IsISO8601()
  startsAt!: string;

  @ApiProperty()
  @IsISO8601()
  endsAt!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allDay?: boolean;

  @ApiPropertyOptional({ description: 'meeting | follow_up | task (legacy free text)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  type?: string;

  @ApiPropertyOptional({ enum: CalendarEventStatus })
  @IsOptional()
  @IsEnum(CalendarEventStatus)
  status?: CalendarEventStatus;

  @ApiPropertyOptional({ enum: CalendarServiceType })
  @IsOptional()
  @IsEnum(CalendarServiceType)
  serviceType?: CalendarServiceType;

  @ApiPropertyOptional({ enum: TaskPriority })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ description: 'Travel buffer in minutes before the appointment' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  travelMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;

  @ApiPropertyOptional({ description: 'Technician (User) responsible for the appointment' })
  @IsOptional()
  @IsString()
  assignedToId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  conversationId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leadId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  taskId?: string;
}

export class UpdateCalendarEventDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allDay?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  type?: string;

  @ApiPropertyOptional({ enum: CalendarEventStatus })
  @IsOptional()
  @IsEnum(CalendarEventStatus)
  status?: CalendarEventStatus;

  @ApiPropertyOptional({ enum: CalendarServiceType, nullable: true })
  @IsOptional()
  @IsEnum(CalendarServiceType)
  serviceType?: CalendarServiceType | null;

  @ApiPropertyOptional({ enum: TaskPriority })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  travelMinutes?: number;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  assignedToId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  conversationId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  leadId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  taskId?: string | null;
}

export class ExchangeCalendarCodeDto {
  @ApiProperty({ enum: ['google', 'outlook'] })
  @IsString()
  provider!: 'google' | 'outlook';

  @ApiProperty()
  @IsString()
  code!: string;
}

export class UpdateAvailabilityConfigDto {
  @ApiPropertyOptional({ description: 'Weekly windows [{weekday 0-6, start HH:mm, end HH:mm}]' })
  @IsOptional()
  @IsArray()
  windows?: { weekday: number; start: string; end: string }[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(480)
  durationMinutes?: number;

  @ApiPropertyOptional({ description: 'Travel/buffer minutes between appointments' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(240)
  travelMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(168)
  minNoticeHours?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  horizonDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(168)
  retentionHours?: number;

  @ApiPropertyOptional({ enum: ['REQUEST', 'DIRECT'] })
  @IsOptional()
  @IsIn(['REQUEST', 'DIRECT'])
  bookingMode?: 'REQUEST' | 'DIRECT';

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  technicianIds?: string[];
}

export class ConfirmBookingRequestDto {
  @ApiProperty({ description: 'Technician (User) chosen to take the appointment' })
  @IsString()
  assignedToId!: string;

  @ApiPropertyOptional({ description: 'Travel buffer in minutes; defaults to the requested one' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  travelMinutes?: number;
}

export class RejectBookingRequestDto {
  @ApiPropertyOptional({ description: 'Internal reason, kept in the event/lead notes' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class PublicBookingRequestDto {
  @ApiProperty({ description: 'Chosen free slot start, ISO 8601 (from public availability)' })
  @IsISO8601()
  startsAt!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ description: 'WhatsApp with area code, digits or formatted' })
  @IsString()
  @MaxLength(30)
  whatsapp!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(120)
  city!: string;

  @ApiProperty({ description: 'UF, e.g. MG' })
  @IsString()
  @MaxLength(2)
  state!: string;

  @ApiPropertyOptional({ enum: CalendarServiceType })
  @IsOptional()
  @IsEnum(CalendarServiceType)
  serviceType?: CalendarServiceType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({
    description: 'Optional at request time; full address can wait for confirmation',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  /** Privacy consent (phase 2, PR 5): required, recorded on the lead. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  privacyAccepted?: boolean;

  @ApiPropertyOptional({ description: 'Privacy policy version accepted by the visitor' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  privacyPolicyVersion?: string;

  @ApiPropertyOptional({ description: 'Client-side acceptance time, ISO 8601' })
  @IsOptional()
  @IsISO8601()
  privacyAcceptedAt?: string;

  /** Honeypot: real visitors never fill this hidden field. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}
