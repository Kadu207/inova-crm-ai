import { parseCorsOrigins, securityHeaders } from './security-policy';
import { SecurityEventDetector } from './security-monitor';

describe('security-policy (spec 041)', () => {
  it('headers: no-store, nosniff, frame deny, referrer; HSTS só em produção', () => {
    const prod = securityHeaders('production');
    expect(prod['Cache-Control']).toContain('no-store');
    expect(prod['X-Content-Type-Options']).toBe('nosniff');
    expect(prod['X-Frame-Options']).toBe('DENY');
    expect(prod['Referrer-Policy']).toBe('no-referrer');
    expect(prod['Strict-Transport-Security']).toContain('max-age=');
    expect(securityHeaders('development')['Strict-Transport-Security']).toBeUndefined();
  });

  it('CORS fail-closed em produção: wildcard ou origem inválida lança', () => {
    expect(() => parseCorsOrigins('*', 'production')).toThrow();
    expect(() => parseCorsOrigins('https://crm.exemplo.com,*', 'production')).toThrow();
    expect(() => parseCorsOrigins('nao-e-url', 'production')).toThrow();
    expect(
      parseCorsOrigins('https://crm.exemplo.com, https://app.exemplo.com', 'production'),
    ).toEqual(['https://crm.exemplo.com', 'https://app.exemplo.com']);
    expect(parseCorsOrigins('', 'production')).toEqual([]);
  });

  it('CORS_ORIGINS_EXTRA soma origens (slatec) com dedupe, fail-closed igual', () => {
    expect(
      parseCorsOrigins(
        'https://crm.inovatitech.com.br',
        'production',
        'https://slatec.inovatitech.com.br',
      ),
    ).toEqual(['https://crm.inovatitech.com.br', 'https://slatec.inovatitech.com.br']);
    // duplicada entre base e extra entra uma vez só, ordem da base primeiro
    expect(
      parseCorsOrigins(
        'https://crm.inovatitech.com.br,https://slatec.inovatitech.com.br',
        'production',
        'https://slatec.inovatitech.com.br',
      ),
    ).toEqual(['https://crm.inovatitech.com.br', 'https://slatec.inovatitech.com.br']);
    // extra vazia/ausente não muda nada
    expect(parseCorsOrigins('https://crm.inovatitech.com.br', 'production', '')).toEqual([
      'https://crm.inovatitech.com.br',
    ]);
    expect(parseCorsOrigins('https://crm.inovatitech.com.br', 'production')).toEqual([
      'https://crm.inovatitech.com.br',
    ]);
    // fail-closed também na lista extra, erro nomeia a variável
    expect(() => parseCorsOrigins('https://crm.inovatitech.com.br', 'production', '*')).toThrow(
      /CORS_ORIGINS_EXTRA/,
    );
    expect(() =>
      parseCorsOrigins('https://crm.inovatitech.com.br', 'production', 'nao-e-url'),
    ).toThrow(/CORS_ORIGINS_EXTRA/);
    expect(() =>
      parseCorsOrigins('https://crm.inovatitech.com.br', 'production', 'http://exemplo.com'),
    ).toThrow(/CORS_ORIGINS_EXTRA/);
  });
});

describe('SecurityEventDetector (spec 041)', () => {
  it('alerta uma vez ao atingir o limiar e respeita cooldown', () => {
    const alerts: string[] = [];
    const detector = new SecurityEventDetector(
      { threshold: 3, windowMs: 60_000, cooldownMs: 300_000 },
      (a) => alerts.push(`${a.ip}:${a.route}:${a.count}`),
    );
    const t0 = 1_000_000;
    detector.record({ ip: '1.2.3.4', route: 'POST /auth/login', status: 401, at: t0 });
    detector.record({ ip: '1.2.3.4', route: 'POST /auth/login', status: 401, at: t0 + 1000 });
    expect(alerts).toHaveLength(0);
    detector.record({ ip: '1.2.3.4', route: 'POST /auth/login', status: 403, at: t0 + 2000 });
    expect(alerts).toEqual(['1.2.3.4:POST /auth/login:3']);
    detector.record({ ip: '1.2.3.4', route: 'POST /auth/login', status: 401, at: t0 + 3000 });
    expect(alerts).toHaveLength(1); // cooldown
    // status de sucesso não conta; IP diferente é outra chave
    detector.record({ ip: '5.6.7.8', route: 'POST /auth/login', status: 200, at: t0 });
    detector.record({ ip: '5.6.7.8', route: 'POST /auth/login', status: 401, at: t0 });
    expect(alerts).toHaveLength(1);
    // depois do cooldown + janela, volta a alertar
    const t1 = t0 + 400_000;
    for (let i = 0; i < 3; i++) {
      detector.record({ ip: '1.2.3.4', route: 'POST /auth/login', status: 401, at: t1 + i });
    }
    expect(alerts).toHaveLength(2);
  });
});
