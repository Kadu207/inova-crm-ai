import {
  ArrayMinSize,
  IsArray,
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
import {
  FinanceDirection,
  FinanceEntryStatus,
  FinanceRecurrence,
} from '../../generated/prisma/client';

export class FinanceInstallmentInput {
  @ApiProperty()
  @IsInt()
  @Min(1)
  number!: number;

  @ApiProperty({
    description: 'Valor da parcela: string decimal de 2 casas; nunca number',
    type: String,
  })
  @IsMoneyString()
  amount!: string;

  @ApiProperty()
  @IsDateString()
  dueDate!: string;
}

export class CreateFinanceEntryDto {
  @ApiProperty({ enum: FinanceDirection })
  @IsEnum(FinanceDirection)
  direction!: FinanceDirection;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  description!: string;

  @ApiProperty({ description: 'Categoria do plano de contas (id).' })
  @IsString()
  @IsNotEmpty()
  chartAccountId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  costCenterId?: string;

  @ApiPropertyOptional({ description: 'Conta/caixa prevista (id).' })
  @IsOptional()
  @IsString()
  accountId?: string;

  @ApiPropertyOptional({ description: 'Cliente/fornecedor (company id).' })
  @IsOptional()
  @IsString()
  companyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactId?: string;

  @ApiProperty({
    description: 'Valor total: string decimal de 2 casas (ex.: "1234.56"); nunca number/float',
    type: String,
  })
  @IsMoneyString()
  amount!: string;

  @ApiPropertyOptional({ description: 'Desconto: string decimal de 2 casas', type: String })
  @IsOptional()
  @IsMoneyString()
  discount?: string;

  @ApiPropertyOptional({ description: 'Juros/multa: string decimal de 2 casas', type: String })
  @IsOptional()
  @IsMoneyString()
  interestFine?: string;

  @ApiProperty({ description: 'Competência (ISO).' })
  @IsDateString()
  competenceDate!: string;

  @ApiProperty({ description: 'Vencimento (ISO).' })
  @IsDateString()
  dueDate!: string;

  @ApiPropertyOptional({ enum: FinanceRecurrence, default: FinanceRecurrence.NONE })
  @IsOptional()
  @IsEnum(FinanceRecurrence)
  recurrence?: FinanceRecurrence;

  @ApiPropertyOptional({
    type: [FinanceInstallmentInput],
    description: 'Parcelas (quando recurrence=INSTALLMENTS); a soma deve bater com amount.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => FinanceInstallmentInput)
  installments?: FinanceInstallmentInput[];
}

export class UpdateFinanceEntryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  chartAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  costCenterId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  accountId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactId?: string | null;

  @ApiPropertyOptional({
    description:
      'Novo valor total: string decimal de 2 casas. Em lançamento parcelado, as parcelas ' +
      'abertas são reconciliadas proporcionalmente (resto na última) na mesma transação.',
    type: String,
  })
  @IsOptional()
  @IsMoneyString()
  amount?: string;

  @ApiPropertyOptional({ description: 'Desconto: string decimal de 2 casas', type: String })
  @IsOptional()
  @IsMoneyString()
  discount?: string;

  @ApiPropertyOptional({ description: 'Juros/multa: string decimal de 2 casas', type: String })
  @IsOptional()
  @IsMoneyString()
  interestFine?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  competenceDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;
}

export class ListFinanceEntriesQueryDto {
  @ApiPropertyOptional({ enum: FinanceDirection })
  @IsOptional()
  @IsEnum(FinanceDirection)
  direction?: FinanceDirection;

  @ApiPropertyOptional({ enum: FinanceEntryStatus })
  @IsOptional()
  @IsEnum(FinanceEntryStatus)
  status?: FinanceEntryStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  chartAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  costCenterId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Vencimento a partir de (ISO).' })
  @IsOptional()
  @IsDateString()
  dueFrom?: string;

  @ApiPropertyOptional({ description: 'Vencimento até (ISO).' })
  @IsOptional()
  @IsDateString()
  dueTo?: string;
}
