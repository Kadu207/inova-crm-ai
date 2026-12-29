import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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

  @ApiProperty()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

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

  @ApiProperty({ description: 'Valor total (R$). Backend usa Decimal(15,2).' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  discount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  interestFine?: number;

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

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  discount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  interestFine?: number;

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
