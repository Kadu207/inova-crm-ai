import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, catchError, throwError } from 'rxjs';

/**
 * Spec 041 — monitoramento de acesso: rajada de 401/403 por IP+rota gera
 * log estruturado e alerta no Telegram (bot existente, sem secret novo).
 * Nunca registra senha, token ou corpo da requisição.
 */
export interface SecurityEvent {
  ip: string;
  route: string;
  status: number;
  at: number;
}

export interface SecurityAlert {
  ip: string;
  route: string;
  count: number;
  windowMs: number;
}

export interface DetectorOptions {
  threshold: number;
  windowMs: number;
  cooldownMs: number;
}

export class SecurityEventDetector {
  private readonly hits = new Map<string, number[]>();
  private readonly lastAlert = new Map<string, number>();

  constructor(
    private readonly options: DetectorOptions,
    private readonly onAlert: (alert: SecurityAlert) => void,
  ) {}

  record(event: SecurityEvent): void {
    if (event.status !== 401 && event.status !== 403) return;
    const key = `${event.ip}|${event.route}`;
    const cutoff = event.at - this.options.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    list.push(event.at);
    this.hits.set(key, list);
    if (list.length < this.options.threshold) return;
    const last = this.lastAlert.get(key) ?? 0;
    if (event.at - last < this.options.cooldownMs) return;
    this.lastAlert.set(key, event.at);
    this.onAlert({
      ip: event.ip,
      route: event.route,
      count: list.length,
      windowMs: this.options.windowMs,
    });
  }
}

function envInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

/** Alerta Telegram reusando o bot da agenda; sem env é no-op. Nunca lança. */
export async function sendSecurityTelegramAlert(alert: SecurityAlert): Promise<void> {
  const logger = new Logger('SecurityMonitor');
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_BOOKING_NOTIFY_CHAT_ID?.trim();
  const text = [
    '🛡️ Alerta de segurança — CRM Inova TI',
    '',
    `${alert.count} respostas 401/403 em ${Math.round(alert.windowMs / 1000)}s`,
    `IP: ${alert.ip}`,
    `Rota: ${alert.route}`,
    '',
    'Confira usuários/auditoria no CRM. Nenhum dado sensível foi incluído.',
  ].join('\n');
  logger.warn(`security_burst ip=${alert.ip} route="${alert.route}" count=${alert.count}`);
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
  } catch {
    logger.warn('security alert telegram delivery failed');
  }
}

@Injectable()
export class SecurityMonitorInterceptor implements NestInterceptor {
  private readonly detector = new SecurityEventDetector(
    {
      threshold: envInt('SECURITY_ALERT_THRESHOLD', 20),
      windowMs: envInt('SECURITY_ALERT_WINDOW_MS', 60_000),
      cooldownMs: envInt('SECURITY_ALERT_COOLDOWN_MS', 15 * 60_000),
    },
    (alert) => void sendSecurityTelegramAlert(alert),
  );

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<{
      ip?: string;
      method?: string;
      originalUrl?: string;
      url?: string;
      headers?: Record<string, string | string[] | undefined>;
    }>();
    return next.handle().pipe(
      catchError((err: unknown) => {
        const status = err instanceof HttpException ? err.getStatus() : 500;
        const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
        this.detector.record({
          ip: req.ip ?? 'unknown',
          route: `${(req.method ?? '').toUpperCase()} ${path}`,
          status,
          at: Date.now(),
        });
        return throwError(() => err);
      }),
    );
  }
}
