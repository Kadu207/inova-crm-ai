import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CalendarEventStatus, FieldPhotoKind } from '../../generated/prisma/client';

export class FieldTransitionDto {
  @ApiProperty({ enum: CalendarEventStatus })
  @IsEnum(CalendarEventStatus)
  to!: CalendarEventStatus;

  @ApiPropertyOptional({ description: 'Motivo obrigatório quando to=NOT_DONE' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  materials?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  signatureName?: string;

  @ApiPropertyOptional({ description: 'Chave no storage: {tenantId}/field/{eventId}/...' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  signatureStorageKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  signatureWaivedReason?: string;

  @ApiPropertyOptional({ description: 'Horário do registro no aparelho (offline)' })
  @IsOptional()
  @IsISO8601()
  occurredAt?: string;

  @ApiPropertyOptional({ description: 'Identificador único da ação offline (idempotência)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;
}

export class ChecklistItemInputDto {
  @ApiProperty()
  @IsString()
  @MaxLength(300)
  label!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  required?: boolean;
}

export class DefineChecklistDto {
  @ApiProperty({ type: [ChecklistItemInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemInputDto)
  items!: ChecklistItemInputDto[];
}

export class MarkChecklistItemDto {
  @ApiProperty()
  @IsBoolean()
  done!: boolean;
}

export class AddFieldPhotoDto {
  @ApiProperty({ enum: FieldPhotoKind })
  @IsEnum(FieldPhotoKind)
  kind!: FieldPhotoKind;

  @ApiProperty({ description: 'Chave no storage: {tenantId}/field/{eventId}/...' })
  @IsString()
  @MaxLength(500)
  storageKey!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  takenAt?: string;
}

export class SetSignatureDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  signatureName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  signatureStorageKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  signatureWaivedReason?: string;
}

export class CreateClientLinkDto {
  @ApiPropertyOptional({ description: 'Validade do link em horas (1–720, padrão 72)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  expiresInHours?: number;
}

/** Campos do multipart de upload de foto (o arquivo vai no campo `photo`). */
export class UploadFieldPhotoDto {
  @ApiProperty({ enum: FieldPhotoKind })
  @IsEnum(FieldPhotoKind)
  kind!: FieldPhotoKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @ApiPropertyOptional({ description: 'Horário da foto no aparelho' })
  @IsOptional()
  @IsISO8601()
  takenAt?: string;

  @ApiPropertyOptional({
    description: 'Chave da intenção de upload (spec 061 fatia 4, válida por 7 dias)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;
}

/** Campos do multipart da assinatura desenhada (arquivo PNG no campo `signature`). */
export class UploadSignatureDto {
  @ApiProperty({ description: 'Nome de quem assinou (cliente)' })
  @IsString()
  @MaxLength(200)
  signatureName!: string;

  @ApiPropertyOptional({
    description: 'Chave da intenção de upload (spec 061 fatia 4, válida por 7 dias)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;
}
