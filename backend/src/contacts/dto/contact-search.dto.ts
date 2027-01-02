import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { SEARCH_CONTEXTS, SearchContext } from '../contact-search-access';

/**
 * Spec 076 Fatia 1 — query da Busca Global (§6.1). `context` obrigatório
 * (ausente/inválido → 400); `fields` validado em profundidade no service
 * (token fora do enum → 400); `q` curto/vazio é 200 com `data:[]` (no service),
 * por isso é opcional aqui; `limit` é saneado/clampado no service.
 */
export class ContactSearchQueryDto {
  @ApiPropertyOptional({ description: 'Termo cru de busca' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiProperty({ enum: SEARCH_CONTEXTS, description: 'Módulo chamador (obrigatório)' })
  @IsIn([...SEARCH_CONTEXTS])
  context!: SearchContext;

  @ApiPropertyOptional({ description: 'CSV ⊆ name,document,email,phone,instagram' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  fields?: string;

  @ApiPropertyOptional({ description: 'Padrão 10, mín 1, máx 25 (acima clampa)', default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;
}
