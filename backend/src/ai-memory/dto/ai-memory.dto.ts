import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MemoryKind, MemoryScope, MemoryStatus } from '../../generated/prisma/client';

/** Limite de tamanho do conteúdo de memória (RNF-06). */
export const MEMORY_CONTENT_MAX = 8000;

export class UpsertAiMemoryDto {
  @ApiProperty({ enum: MemoryScope })
  @IsEnum(MemoryScope)
  scope!: MemoryScope;

  @ApiPropertyOptional({ description: 'Id do sujeito (cliente/empresa/lead/usuário/conversa).' })
  @IsOptional()
  @IsString()
  subjectId?: string;

  @ApiProperty({ enum: MemoryKind })
  @IsEnum(MemoryKind)
  kind!: MemoryKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string;

  @ApiProperty({ description: 'Texto da memória (sanitizado; sem segredo).' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MEMORY_CONTENT_MAX)
  content!: string;

  @ApiPropertyOptional({ description: 'Relevância 0–100 (ranqueamento).' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  importance?: number;

  @ApiPropertyOptional({ description: 'CONVERSATION/AI_SUGGESTION/MANUAL/SYSTEM/IMPORT.' })
  @IsOptional()
  @IsString()
  sourceType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  sourceId?: string;

  @ApiPropertyOptional({ description: 'Chave de deduplicação idempotente por tenant.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  dedupeKey?: string;

  @ApiPropertyOptional({ description: 'Dado pessoal? default true (LGPD).' })
  @IsOptional()
  @IsBoolean()
  pii?: boolean;

  @ApiPropertyOptional({
    description:
      'Expiração opcional; omitir = 12 meses (b3) p/ dado pessoal; acima do teto é limitado no backend.',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class UpdateAiMemoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MEMORY_CONTENT_MAX)
  content?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  importance?: number;

  @ApiPropertyOptional({
    enum: MemoryStatus,
    description:
      'ARCHIVED arquiva; FORGOTTEN = forget LGPD (zera conteúdo/título/embedding, terminal).',
  })
  @IsOptional()
  @IsEnum(MemoryStatus)
  status?: MemoryStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class ListAiMemoryQueryDto {
  @ApiPropertyOptional({ enum: MemoryScope })
  @IsOptional()
  @IsEnum(MemoryScope)
  scope?: MemoryScope;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  subjectId?: string;

  @ApiPropertyOptional({ enum: MemoryKind })
  @IsOptional()
  @IsEnum(MemoryKind)
  kind?: MemoryKind;

  @ApiPropertyOptional({ enum: MemoryStatus })
  @IsOptional()
  @IsEnum(MemoryStatus)
  status?: MemoryStatus;

  @ApiPropertyOptional({ description: 'Busca textual (FTS português).' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  q?: string;

  @ApiPropertyOptional({ description: 'Máximo de itens (1–100).' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ContextAiMemoryQueryDto {
  @ApiProperty({ enum: MemoryScope })
  @IsEnum(MemoryScope)
  scope!: MemoryScope;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  subjectId?: string;

  @ApiPropertyOptional({ description: 'Busca textual opcional para priorizar.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  q?: string;

  @ApiPropertyOptional({ description: 'Top-K (1–50).' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class ForgetAiMemoryDto {
  @ApiProperty({ enum: MemoryScope })
  @IsEnum(MemoryScope)
  scope!: MemoryScope;

  @ApiProperty({ description: 'Titular cujo dado será esquecido (LGPD).' })
  @IsString()
  @IsNotEmpty()
  subjectId!: string;
}

export class BackfillEmbeddingsDto {
  @ApiPropertyOptional({
    description: 'Máximo de memórias a reprocessar nesta execução (1–2000; default 200).',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2000)
  max?: number;
}
