import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
@Injectable()
export class FinanceTelegramNotifier {
  private readonly logger = new Logger(FinanceTelegramNotifier.name);
  constructor(private readonly config: ConfigService) {}
  async notify(text: string): Promise<boolean> {
    try {
      const token = this.config.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
      const chatId = this.config.get<string>('TELEGRAM_BOOKING_NOTIFY_CHAT_ID')?.trim();
      if (!token || !chatId) {
        this.logger.warn('Receivable alert skipped: Telegram not configured');
        return false;
      }
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) {
        this.logger.warn(`Receivable alert failed: HTTP ${r.status}`);
        return false;
      }
      return true;
    } catch (e) {
      this.logger.warn(`Receivable alert failed: ${e instanceof Error ? e.message : 'unknown'}`);
      return false;
    }
  }
}
