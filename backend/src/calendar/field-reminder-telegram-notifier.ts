import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type ReminderSendResult =
  { ok: true } | { ok: false; skipped: 'no-token' } | { ok: false; error: string };

/**
 * Spec 043 — lembrete do técnico pelo bot já existente
 * (@InovaCRMAtendimentoBot), reusando TELEGRAM_BOT_TOKEN (specs 036/040).
 * Nenhum secret novo. O destino é o chat id configurado pelo gestor para
 * aquele técnico — nunca o chat de aviso de agendamento. Sem token é
 * no-op logado (skipped); nunca lança e nunca imprime o token.
 */
@Injectable()
export class FieldReminderTelegramNotifier {
  private readonly logger = new Logger(FieldReminderTelegramNotifier.name);

  constructor(private readonly config: ConfigService) {}

  async sendReminder(chatId: string, text: string): Promise<ReminderSendResult> {
    try {
      const token = this.config.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
      if (!token) {
        this.logger.warn('Field reminder skipped: TELEGRAM_BOT_TOKEN not configured');
        return { ok: false, skipped: 'no-token' };
      }
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        // Status only — never log the token or the request URL.
        this.logger.warn(`Field reminder failed: HTTP ${response.status}`);
        return { ok: false, error: `HTTP ${response.status}` };
      }
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Field reminder failed: ${message}`);
      return { ok: false, error: message };
    }
  }
}
