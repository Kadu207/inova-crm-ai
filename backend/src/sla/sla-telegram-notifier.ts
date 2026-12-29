import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SendResult } from '../notifications/notifications.service';

/**
 * Spec 040 — alertas de SLA no Telegram pelo bot já existente
 * (@InovaCRMAtendimentoBot), reusando as mesmas variáveis da notificação
 * de agendamento: TELEGRAM_BOT_TOKEN e TELEGRAM_BOOKING_NOTIFY_CHAT_ID.
 * Nenhum secret novo. Sem as variáveis é no-op logado; nunca lança e
 * nunca imprime o token (só o status HTTP em caso de falha).
 */
@Injectable()
export class SlaTelegramNotifier {
  private readonly logger = new Logger(SlaTelegramNotifier.name);

  constructor(private readonly config: ConfigService) {}

  async notifySlaAlert(text: string): Promise<boolean> {
    return (await this.sendOutcome(text)).outcome === 'sent';
  }

  /**
   * Spec 061 fatia 2b: outcome classificado p/ o ledger — HTTP não-ok é
   * `failed` (não entregou, pode reenviar); rede/timeout é `unknown`
   * (pode ter entregue, nunca reenvia automaticamente).
   */
  async sendOutcome(text: string): Promise<SendResult> {
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
    const chatId = this.config.get<string>('TELEGRAM_BOOKING_NOTIFY_CHAT_ID')?.trim();
    if (!token || !chatId) {
      this.logger.warn(
        'SLA Telegram alert skipped: TELEGRAM_BOT_TOKEN / TELEGRAM_BOOKING_NOTIFY_CHAT_ID not configured',
      );
      return { outcome: 'failed', error: 'telegram-not-configured' };
    }
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        this.logger.warn(`SLA Telegram alert failed: HTTP ${response.status}`);
        return { outcome: 'failed', error: `HTTP ${response.status}` };
      }
      return { outcome: 'sent' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`SLA Telegram alert failed: ${message}`);
      return { outcome: 'unknown', error: message };
    }
  }
}
