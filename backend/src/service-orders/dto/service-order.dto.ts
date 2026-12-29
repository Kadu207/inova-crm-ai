import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  PaymentMethod,
  ServiceOrderEntryStatus,
  ServiceOrderItemKind,
  ServiceOrderLocation,
  ServiceOrderStatus,
  ServiceOrderType,
  TaskPriority,
} from '../../generated/prisma/client';
import { ClientAddressDto } from '../../common/client-address';
import { PaymentOptionDto } from '../../common/client-data';

export class ServiceOrderItemDto {
  @ApiProperty({ enum: ServiceOrderItemKind })
  @IsEnum(ServiceOrderItemKind)
  kind!: ServiceOrderItemKind;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description!: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsNumber()
  @Min(0.001)
  quantity?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitValue?: number;

  /** Custo interno para margem; nunca exposto a técnico/leitura/cliente. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitCost?: number;

  @ApiPropertyOptional({ description: 'Equipamento: marca/modelo' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  brandModel?: string;

  @ApiPropertyOptional({ description: 'Equipamento: nº de série/patrimônio' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  serialNumber?: string;

  @ApiPropertyOptional({ description: 'Equipamento: acessórios entregues' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  accessories?: string;
}

export class ServiceOrderChecklistDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  testesComCliente?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  fotosAntesDepois?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  backupConfiguracaoDocumentada?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  localLimpoOrganizado?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  clienteOrientado?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  garantiaExplicada?: boolean;
}

export class CreateServiceOrderDto extends ClientAddressDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leadId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  calendarEventId?: string;

  @ApiPropertyOptional({ description: 'Técnico responsável' })
  @IsOptional()
  @IsString()
  assignedToId?: string;

  @ApiPropertyOptional({ enum: ServiceOrderType })
  @IsOptional()
  @IsEnum(ServiceOrderType)
  type?: ServiceOrderType;

  @ApiPropertyOptional({ enum: TaskPriority })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ enum: ServiceOrderLocation })
  @IsOptional()
  @IsEnum(ServiceOrderLocation)
  location?: ServiceOrderLocation;

  @ApiPropertyOptional({ type: [String], description: 'Áreas de atendimento (lista do backend)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  areas?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  problem?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  diagnosis?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  observations?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  travelValue?: number;

  @ApiPropertyOptional({ description: 'Desconto em R$ (exclusivo com discountPercent)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountValue?: number;

  @ApiPropertyOptional({ description: 'Desconto em % (exclusivo com discountValue)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional({
    type: [PaymentOptionDto],
    description: 'Pelo menos dois meios distintos (spec 073)',
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => PaymentOptionDto)
  paymentOptions?: PaymentOptionDto[] | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  pixKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  pixBeneficiary?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3650)
  warrantyDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  warrantyTerms?: string;

  @ApiPropertyOptional({ type: [ServiceOrderItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ServiceOrderItemDto)
  items?: ServiceOrderItemDto[];
}

export class UpdateServiceOrderDto extends PartialType(CreateServiceOrderDto) {}

/**
 * Execução pelo técnico: sem nenhum campo de valor. Enviar valor aqui é
 * recusado pela validação global (forbidNonWhitelisted) — regra no backend.
 */
export class UpdateServiceOrderExecutionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  diagnosis?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  observations?: string;

  @ApiPropertyOptional({ type: ServiceOrderChecklistDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServiceOrderChecklistDto)
  checklist?: ServiceOrderChecklistDto;

  @ApiPropertyOptional({ type: [String], description: 'URLs das fotos antes/depois' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  photoUrls?: string[];

  @ApiPropertyOptional({ enum: ServiceOrderStatus })
  @IsOptional()
  @IsEnum(ServiceOrderStatus)
  status?: ServiceOrderStatus;
}

export class CreateServiceOrderEntryDto {
  @ApiPropertyOptional({ description: 'Padrão: hoje' })
  @IsOptional()
  @IsDateString()
  entryDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  arrivedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  leftAt?: string;

  @ApiPropertyOptional({ enum: ServiceOrderEntryStatus })
  @IsOptional()
  @IsEnum(ServiceOrderEntryStatus)
  status?: ServiceOrderEntryStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({
    description: 'Padrão: usuário logado. SUPPORT sempre grava em nome próprio (spec 050)',
  })
  @IsOptional()
  @IsString()
  technicianId?: string;
}

export class PublicServiceOrderTokenDto {
  @ApiProperty({ description: 'Token do link de aceite (vai no corpo, nunca na URL)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token!: string;
}

export class PublicServiceOrderAcceptDto extends PublicServiceOrderTokenDto {
  @ApiProperty({ description: 'Nome do responsável pelo aceite' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  acceptedByName!: string;

  @ApiPropertyOptional({ description: 'CPF/CNPJ de quem aceitou' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  acceptedByDocument?: string;
}
