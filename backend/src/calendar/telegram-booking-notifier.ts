import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SendResult } from '../notifications/notifications.service';

export interface BookingNotification {
  name: string;
  whatsapp: string;
  city: string;
  state: string;
  serviceLabel: string;
  startsAt: Date;
  direct: boolean;
}

const DEFAULT_AGENDA_URL = 'https://crm.inovatitech.com.br/agenda';

/**
 * Notifies Carlos on Telegram when a NEW public booking request lands.
 *
 * Uses the existing @InovaCRMAtendimentoBot. That bot's token today lives
 * only in the Chatwoot inbox (channel_telegram.bot_token; it was passed as
 * TELEGRAM_BOT_TOKEN when the inbox was created — see
 * docs/chatwoot-telegram-setup.md), so the API needs the same token plus
 * Carlos's numeric chat id in its environment:
 *
 *   TELEGRAM_BOT_TOKEN=<same token as the Chatwoot Telegram inbox>
 *   TELEGRAM_BOOKING_NOTIFY_CHAT_ID=<Carlos's numeric Telegram id>
 *   TELEGRAM_BOOKING_AGENDA_URL=<optional, defaults to the CRM agenda>
 *
 * The chat id is the numeric Telegram user id (the same value the CRM
 * stores as contacts.telegram_external_id for Carlos, who already talked
 * to the bot). Without token/chat id this is a logged no-op. It NEVER
 * throws: a Telegram outage must not fail a booking request that already
 * committed. The token is never logged.
 */
@Injectable()
export class TelegramBookingNotifier {
  private readonly logger = new Logger(TelegramBookingNotifier.name);

  constructor(private readonly config: ConfigService) {}

  async notifyNewBookingRequest(input: BookingNotification): Promise<void> {
    await this.sendOutcome(this.buildText(input));
  }

  /** Texto do aviso (o ledger grava p/ retry sem reconstruir o fato). */
  buildText(input: BookingNotification): string {
    const agendaUrl =
      this.config.get<string>('TELEGRAM_BOOKING_AGENDA_URL')?.trim() || DEFAULT_AGENDA_URL;
    const when = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(input.startsAt);
    const text = [
      input.direct
        ? '🗓️ Novo agendamento pela página pública (reserva direta)'
        : '🗓️ Nova solicitação de agendamento pela página pública',
      '',
      `Nome: ${input.name}`,
      `WhatsApp: ${input.whatsapp}`,
      `Cidade/UF: ${input.city}/${input.state}`,
      `Serviço: ${input.serviceLabel}`,
      `Horário pedido: ${when} (Brasília)`,
      '',
      input.direct
        ? `Confira na agenda: ${agendaUrl}`
        : `Confirme ou recuse na agenda: ${agendaUrl}`,
    ].join('\n');
    return text;
  }

  /** Spec 061 fatia 2b: failed = não entregou; unknown = ambíguo, sem reenvio. */
  async sendOutcome(text: string): Promise<SendResult> {
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
    const chatId = this.config.get<string>('TELEGRAM_BOOKING_NOTIFY_CHAT_ID')?.trim();
    if (!token || !chatId) {
      this.logger.warn(
        'Telegram booking notification skipped: TELEGRAM_BOT_TOKEN / TELEGRAM_BOOKING_NOTIFY_CHAT_ID not configured',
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
        // Status only — never log the token or the request URL.
        this.logger.warn(`Telegram booking notification failed: HTTP ${response.status}`);
        return { outcome: 'failed', error: `HTTP ${response.status}` };
      }
      return { outcome: 'sent' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Telegram booking notification failed: ${message}`);
      return { outcome: 'unknown', error: message };
    }
  }
}
