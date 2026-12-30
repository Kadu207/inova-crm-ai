import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsDateString,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsSignedMoneyString } from '../finance-money';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FinanceAccountKind } from '../../generated/prisma/client';

export class CreateFinanceAccountDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ enum: FinanceAccountKind })
  @IsEnum(FinanceAccountKind)
  kind!: FinanceAccountKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  bank?: string;

  @ApiPropertyOptional({
    description: 'Agência mascarada (ex.: "****1234"); número completo é mascarado no backend',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(/^[\d*•.\- ]+$/, { message: 'agencyMasked deve vir mascarada (ex.: "****1234")' })
  agencyMasked?: string;

  @ApiPropertyOptional({
    description: 'Conta mascarada (ex.: "****5678"); número completo é mascarado no backend',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(/^[\d*•.\- ]+$/, { message: 'accountMasked deve vir mascarada (ex.: "****5678")' })
  accountMasked?: string;

  @ApiPropertyOptional({
    description: 'Saldo inicial como string decimal de 2 casas (ex.: "1000.00"); nunca number',
    type: String,
  })
  @IsOptional()
  @IsSignedMoneyString()
  openingBalance?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  openingBalanceDate?: string;

  @ApiPropertyOptional({ default: 'BRL' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  responsibleUserId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  location?: string;
}

export class UpdateFinanceAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  bank?: string;

  @ApiPropertyOptional({ description: 'Agência mascarada (ex.: "****1234")' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(/^[\d*•.\- ]+$/, { message: 'agencyMasked deve vir mascarada (ex.: "****1234")' })
  agencyMasked?: string | null;

  @ApiPropertyOptional({ description: 'Conta mascarada (ex.: "****5678")' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(/^[\d*•.\- ]+$/, { message: 'accountMasked deve vir mascarada (ex.: "****5678")' })
  accountMasked?: string | null;

  @ApiPropertyOptional({
    description: 'Saldo inicial como string decimal de 2 casas; nunca number',
    type: String,
  })
  @IsOptional()
  @IsSignedMoneyString()
  openingBalance?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  openingBalanceDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  responsibleUserId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  location?: string;

  @ApiPropertyOptional({ description: 'Inativar/reativar (nunca exclui).' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
