import { IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ChartAccountType } from '../../generated/prisma/client';

export class CreateFinanceChartAccountDto {
  @ApiProperty({ description: 'Código único por tenant, ex.: 3.1.01' })
  @IsString()
  @IsNotEmpty()
  code!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ enum: ChartAccountType })
  @IsEnum(ChartAccountType)
  type!: ChartAccountType;

  @ApiPropertyOptional({ description: 'Conta-pai na hierarquia.' })
  @IsOptional()
  @IsString()
  parentId?: string;
}

export class UpdateFinanceChartAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ApiPropertyOptional({ description: 'Mudar conta-pai; null para raiz.' })
  @IsOptional()
  @IsString()
  parentId?: string | null;

  @ApiPropertyOptional({ description: 'Inativar/reativar (usada não se exclui).' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
