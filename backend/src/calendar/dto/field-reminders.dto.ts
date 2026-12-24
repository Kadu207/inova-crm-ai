import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** Spec 044 — configuração do lembrete Telegram do técnico (só gestor). */
export class UpsertFieldReminderConfigDto {
  @ApiPropertyOptional({ description: 'Liga/desliga o lembrete deste técnico' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: 'Antecedência do lembrete em minutos (5–1440)' })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440)
  leadMinutes?: number;

  @ApiPropertyOptional({
    description: 'Id numérico do chat do técnico no Telegram (null limpa o destino)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  telegramChatId?: string | null;
}
