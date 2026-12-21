import { TelegramBookingNotifier } from './telegram-booking-notifier';

describe('TelegramBookingNotifier', () => {
  const input = {
    name: 'Maria Silva',
    whatsapp: '5531999990000',
    city: 'Conselheiro Lafaiete',
    state: 'MG',
    serviceLabel: 'Visita técnica',
    startsAt: new Date('2026-12-22T13:00:00.000Z'),
    direct: false,
  };
  const configWith = (values: Record<string, string | undefined>) => ({
    get: jest.fn((key: string) => values[key]),
  });
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('sends name, WhatsApp, city/UF, service, time and agenda link to the configured chat', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as never;
    const notifier = new TelegramBookingNotifier(
      configWith({
        TELEGRAM_BOT_TOKEN: 'test-token',
        TELEGRAM_BOOKING_NOTIFY_CHAT_ID: '123456789',
      }) as never,
    );

    await notifier.notifyNewBookingRequest(input);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.telegram.org/bottest-token/sendMessage');
    const body = JSON.parse(init.body);
    expect(body.chat_id).toBe('123456789');
    expect(body.text).toContain('Maria Silva');
    expect(body.text).toContain('5531999990000');
    expect(body.text).toContain('Conselheiro Lafaiete/MG');
    expect(body.text).toContain('Visita técnica');
    expect(body.text).toContain('22/12/2026');
    expect(body.text).toContain('10:00');
    expect(body.text).toContain('https://crm.inovatitech.com.br/agenda');
  });

  it('is a no-op when token or chat id is not configured', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    const notifier = new TelegramBookingNotifier(configWith({}) as never);

    await expect(notifier.notifyNewBookingRequest(input)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws when Telegram is unreachable or rejects', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down')) as never;
    const notifier = new TelegramBookingNotifier(
      configWith({
        TELEGRAM_BOT_TOKEN: 'test-token',
        TELEGRAM_BOOKING_NOTIFY_CHAT_ID: '123456789',
      }) as never,
    );

    await expect(notifier.notifyNewBookingRequest(input)).resolves.toBeUndefined();

    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 }) as never;
    await expect(notifier.notifyNewBookingRequest(input)).resolves.toBeUndefined();
  });
});
