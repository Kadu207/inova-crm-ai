import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SendResult } from '../notifications/notifications.service';
@Injectable()
export class FinanceTelegramNotifier {
  private readonly logger = new Logger(FinanceTelegramNotifier.name);
  constructor(private readonly config: ConfigService) {}
  async notify(text: string): Promise<boolean> {
    return (await this.sendOutcome(text)).outcome === 'sent';
  }

  /** Spec 061 fatia 2b: failed = não entregou; unknown = ambíguo, sem reenvio. */
  async sendOutcome(text: string): Promise<SendResult> {
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
    const chatId = this.config.get<string>('TELEGRAM_BOOKING_NOTIFY_CHAT_ID')?.trim();
    if (!token || !chatId) {
      this.logger.warn('Receivable alert skipped: Telegram not configured');
      return { outcome: 'failed', error: 'telegram-not-configured' };
    }
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) {
        this.logger.warn(`Receivable alert failed: HTTP ${r.status}`);
        return { outcome: 'failed', error: `HTTP ${r.status}` };
      }
      return { outcome: 'sent' };
    } catch (e) {
      const message = e instanceof Error ? e.message : 'unknown';
      this.logger.warn(`Receivable alert failed: ${message}`);
      return { outcome: 'unknown', error: message };
    }
  }
}
