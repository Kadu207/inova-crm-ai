import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProposalItemKind, ProposalStatus } from '../../generated/prisma/client';
import { ClientDataDto } from '../../common/client-data';

export class ProposalItemDto {
  @ApiProperty({ enum: ProposalItemKind })
  @IsEnum(ProposalItemKind)
  kind!: ProposalItemKind;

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

  @ApiProperty()
  @IsNumber()
  @Min(0)
  unitValue!: number;

  /** Custo interno para margem; nunca exposto a técnico/leitura/cliente. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  serviceId?: string;
}

export class CreateProposalDto extends ClientDataDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title!: string;

  @ApiPropertyOptional({ description: 'Lead de origem da proposta' })
  @IsOptional()
  @IsString()
  leadId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  opportunityId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  objective?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  scope?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  outOfScope?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  paymentTerms?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  executionDeadline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  scheduleSummary?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  warrantyTerms?: string;

  @ApiPropertyOptional({ description: 'Desconto em R$ sobre equipamentos + serviços' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountValue?: number;

  @ApiPropertyOptional({ type: [ProposalItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ProposalItemDto)
  items?: ProposalItemDto[];
}

export class UpdateProposalDto extends ClientDataDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  leadId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  opportunityId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  objective?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  scope?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  outOfScope?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  paymentTerms?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  executionDeadline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  scheduleSummary?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  warrantyTerms?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountValue?: number;

  @ApiPropertyOptional({ type: [ProposalItemDto], description: 'Substitui todos os itens' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ProposalItemDto)
  items?: ProposalItemDto[];

  /**
   * Aceito no DTO só para recusar com mensagem clara: status muda pelos
   * endpoints de ação e total é calculado dos itens (regra no backend).
   */
  @ApiPropertyOptional({ enum: ProposalStatus, deprecated: true })
  @IsOptional()
  @IsEnum(ProposalStatus)
  status?: ProposalStatus;

  @ApiPropertyOptional({ deprecated: true })
  @IsOptional()
  @IsNumber()
  totalValue?: number;
}

export class ProposalApprovalDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ConvertProposalDto {
  @ApiPropertyOptional({ description: 'Técnico responsável pela OS' })
  @IsOptional()
  @IsString()
  assignedToId?: string;

  @ApiPropertyOptional({ description: 'Evento da agenda vinculado à OS' })
  @IsOptional()
  @IsString()
  calendarEventId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;
}

export class PublicProposalTokenDto {
  @ApiProperty({ description: 'Token do link de aceite (vai no corpo, nunca na URL)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token!: string;
}

export class PublicProposalAcceptDto extends PublicProposalTokenDto {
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

  @ApiPropertyOptional({ type: [String], description: 'Ids dos itens opcionais aceitos' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  acceptedOptionalItemIds?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  termsAccepted?: boolean;
}

export class PublicProposalRejectDto extends PublicProposalTokenDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
