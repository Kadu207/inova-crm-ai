import { addBusinessMinutes, elapsedBusinessMinutes } from './sla-clock';

/**
 * Spec 040 — relógio do SLA (TDD).
 * Horário comercial America/Sao_Paulo (UTC-3): seg–sex 8h–18h30, sáb 8h30–12h30.
 * Referência: 2026-12-24 é quinta; 25 sex; 26 sáb; 27 dom; 28 seg; 29 ter.
 * Helper `sp` monta o instante a partir do horário de parede de São Paulo.
 */
const sp = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, day, hour + 3, minute));

describe('elapsedBusinessMinutes', () => {
  it('conta minutos dentro do horário comercial no mesmo dia', () => {
    expect(elapsedBusinessMinutes(sp(24, 9), sp(24, 11))).toBe(120);
  });

  it('não conta antes da abertura nem depois do fechamento', () => {
    expect(elapsedBusinessMinutes(sp(24, 6), sp(24, 9))).toBe(60);
    expect(elapsedBusinessMinutes(sp(24, 18), sp(24, 23))).toBe(30);
  });

  it('virada de dia: quinta 17h30 até sexta 9h = 60 + 60', () => {
    expect(elapsedBusinessMinutes(sp(24, 17, 30), sp(25, 9))).toBe(120);
  });

  it('sábado é meio período (8h30–12h30) e domingo não conta', () => {
    // sex 18h -> seg 9h: sex 30 + sáb 240 + dom 0 + seg 60
    expect(elapsedBusinessMinutes(sp(25, 18), sp(28, 9))).toBe(330);
    // sáb 12h -> seg 9h: sáb 30 + seg 60
    expect(elapsedBusinessMinutes(sp(26, 12), sp(28, 9))).toBe(90);
    // sáb depois do fechamento -> seg 8h30: só seg 30
    expect(elapsedBusinessMinutes(sp(26, 13), sp(28, 8, 30))).toBe(30);
  });

  it('bloqueio de empresa pausa o relógio o dia inteiro', () => {
    const blocks = [{ startsAt: sp(28, 0), endsAt: sp(29, 0) }];
    // seg bloqueada; seg 9h -> ter 9h conta só ter 8h–9h
    expect(elapsedBusinessMinutes(sp(28, 9), sp(29, 9), { blocks })).toBe(60);
  });

  it('bloqueio parcial pausa só o intervalo do bloqueio', () => {
    const blocks = [{ startsAt: sp(24, 10), endsAt: sp(24, 12) }];
    expect(elapsedBusinessMinutes(sp(24, 9), sp(24, 13), { blocks })).toBe(120);
  });

  it('pausa aguardando cliente não conta', () => {
    const pauses = [{ startsAt: sp(24, 10), endsAt: sp(24, 12) }];
    expect(elapsedBusinessMinutes(sp(24, 9), sp(24, 13), { pauses })).toBe(120);
  });

  it('pausa atravessando a noite só desconta o tempo útil', () => {
    const pauses = [{ startsAt: sp(24, 17), endsAt: sp(25, 10) }];
    // qui 16h -> sex 11h sem pausa: qui 150 + sex 180 = 330
    // pausa útil: qui 17h–18h30 (90) + sex 8h–10h (120) = 210 -> sobra 120
    expect(elapsedBusinessMinutes(sp(24, 16), sp(25, 11), { pauses })).toBe(120);
  });

  it('plantão (afterHours) corre 24h, mas pausa continua pausando', () => {
    expect(elapsedBusinessMinutes(sp(26, 13), sp(27, 13), { afterHours: true })).toBe(1440);
    const pauses = [{ startsAt: sp(26, 20), endsAt: sp(27, 8) }];
    expect(elapsedBusinessMinutes(sp(26, 13), sp(27, 13), { afterHours: true, pauses })).toBe(720);
  });

  it('intervalo vazio ou invertido é zero', () => {
    expect(elapsedBusinessMinutes(sp(24, 9), sp(24, 9))).toBe(0);
    expect(elapsedBusinessMinutes(sp(24, 11), sp(24, 9))).toBe(0);
  });
});

describe('addBusinessMinutes (prazo projetado)', () => {
  it('dentro do mesmo dia', () => {
    expect(addBusinessMinutes(sp(24, 9), 120).getTime()).toBe(sp(24, 11).getTime());
  });

  it('abertura fora do horário começa a contar na abertura seguinte', () => {
    // qui 20h + 60min úteis = sex 9h
    expect(addBusinessMinutes(sp(24, 20), 60).getTime()).toBe(sp(25, 9).getTime());
    // dom 10h + 30 = seg 8h30
    expect(addBusinessMinutes(sp(27, 10), 30).getTime()).toBe(sp(28, 8, 30).getTime());
  });

  it('cruza sexta, sábado meio período e fim de semana', () => {
    // sex 17h30 + 120: sex 60, sáb 8h30 + 60 = sáb 9h30
    expect(addBusinessMinutes(sp(25, 17, 30), 120).getTime()).toBe(sp(26, 9, 30).getTime());
    // sex 17h30 + 360: sex 60 + sáb 240 + seg 60 = seg 9h
    expect(addBusinessMinutes(sp(25, 17, 30), 360).getTime()).toBe(sp(28, 9).getTime());
  });

  it('pula bloqueio de empresa conhecido', () => {
    const blocks = [{ startsAt: sp(26, 0), endsAt: sp(27, 0) }];
    // sex 17h30 + 120 com sábado bloqueado: sex 60 + seg 60 = seg 9h
    expect(addBusinessMinutes(sp(25, 17, 30), 120, { blocks }).getTime()).toBe(sp(28, 9).getTime());
  });

  it('pula pausa conhecida', () => {
    const pauses = [{ startsAt: sp(24, 10), endsAt: sp(24, 12) }];
    expect(addBusinessMinutes(sp(24, 9), 120, { pauses }).getTime()).toBe(sp(24, 13).getTime());
  });

  it('plantão soma minutos corridos', () => {
    expect(addBusinessMinutes(sp(26, 13), 90, { afterHours: true }).getTime()).toBe(
      sp(26, 14, 30).getTime(),
    );
  });
});
