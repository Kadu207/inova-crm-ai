import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsMoneyString } from '../finance-money';
import { PaymentMethod } from '../../generated/prisma/client';

export class CardPaymentInput {
  @ApiProperty({ description: 'Bandeira (casa com uma regra de taxa cadastrada).' })
  @IsString()
  @IsNotEmpty()
  brand!: string;

  @ApiProperty({ description: 'Nº de parcelas.' })
  @IsInt()
  @Min(1)
  installments!: number;
}

export class SettleEntryDto {
  @ApiPropertyOptional({
    description: 'Parcela a baixar (obrigatório quando o lançamento é parcelado).',
  })
  @IsOptional()
  @IsString()
  installmentId?: string;

  @ApiProperty({ description: 'Valor da baixa: string decimal de 2 casas.', type: String })
  @IsMoneyString()
  amount!: string;

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @ApiProperty({ description: 'Conta/caixa que recebeu/pagou (id).' })
  @IsString()
  @IsNotEmpty()
  accountId!: string;

  @ApiPropertyOptional({ description: 'Obrigatório para PIX e transferência.' })
  @IsOptional()
  @IsString()
  destinationAccount?: string;

  @ApiPropertyOptional({
    type: CardPaymentInput,
    description: 'Dados do cartão: aplica a taxa da maquininha da regra correspondente.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CardPaymentInput)
  card?: CardPaymentInput;

  @ApiPropertyOptional({
    description: 'Taxa manual (quando não há regra de maquininha): string decimal de 2 casas.',
    type: String,
  })
  @IsOptional()
  @IsMoneyString()
  feeAmount?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reference?: string;

  @ApiPropertyOptional({ description: 'Data da baixa (ISO); default agora.' })
  @IsOptional()
  @IsDateString()
  settledAt?: string;
}

export class ReverseSettlementDto {
  @ApiPropertyOptional({ description: 'Motivo do estorno (auditado).' })
  @IsOptional()
  @IsString()
  reason?: string;
}
