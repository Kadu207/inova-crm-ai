import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsMoneyString } from '../finance-money';
import { PaymentMethod } from '../../generated/prisma/client';

/** Taxa %: string decimal de 2 casas, 0..100 (ex.: "2.99"); nunca number/float. */
export const PERCENT_STRING_REGEX = /^\d{1,3}\.\d{2}$/;

const PERCENT_MESSAGE = 'feePercent deve ser string decimal de 2 casas (ex.: "2.99"), 0..100';

export class CreateCardFeeRuleDto {
  @ApiProperty({ description: 'Bandeira (ex.: "Visa", "Mastercard", "Elo").' })
  @IsString()
  @IsNotEmpty()
  brand!: string;

  @ApiProperty({ enum: PaymentMethod, description: 'CREDIT_CARD ou DEBIT_CARD.' })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @ApiProperty({ description: 'Nº de parcelas (1 para débito/à vista).' })
  @IsInt()
  @Min(1)
  installments!: number;

  @ApiProperty({ description: 'Taxa %: string decimal de 2 casas (ex.: "2.99").', type: String })
  @Matches(PERCENT_STRING_REGEX, { message: PERCENT_MESSAGE })
  feePercent!: string;

  @ApiProperty({ description: 'Dias corridos até o recebimento.' })
  @IsInt()
  @Min(0)
  settlementDays!: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateCardFeeRuleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  brand?: string;

  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  installments?: number;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @Matches(PERCENT_STRING_REGEX, { message: PERCENT_MESSAGE })
  feePercent?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  settlementDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class SimulateCardFeeDto {
  @ApiProperty({ description: 'Bandeira.' })
  @IsString()
  @IsNotEmpty()
  brand!: string;

  @ApiProperty({ enum: PaymentMethod, description: 'CREDIT_CARD ou DEBIT_CARD.' })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @ApiProperty({ description: 'Nº de parcelas.' })
  @IsInt()
  @Min(1)
  installments!: number;

  @ApiProperty({ description: 'Valor bruto: string decimal de 2 casas.', type: String })
  @IsMoneyString()
  amount!: string;
}

export class ListCardFeeRulesQueryDto {
  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  brand?: string;

  @ApiPropertyOptional({ description: 'true/false — filtra ativas.' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
