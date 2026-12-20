import { describe, expect, it } from 'vitest';
import { buildAgendaHref, parseAgendaLinkContext } from './agenda-link';

describe('buildAgendaHref', () => {
  it('monta link com conversa, lead, título e cliente', () => {
    const href = buildAgendaHref({
      conversationId: 'conv-1',
      leadId: 'lead-1',
      title: 'Atendimento — Maria',
      client: 'Maria · 31999990000',
    });
    expect(href.startsWith('/agenda?')).toBe(true);
    expect(parseAgendaLinkContext(href.slice('/agenda'.length))).toEqual({
      conversationId: 'conv-1',
      leadId: 'lead-1',
      title: 'Atendimento — Maria',
      client: 'Maria · 31999990000',
    });
  });

  it('omite campos vazios e cai para /agenda sem contexto', () => {
    expect(buildAgendaHref({ leadId: 'lead-1', title: '  ', client: null })).toBe(
      '/agenda?leadId=lead-1',
    );
    expect(buildAgendaHref({})).toBe('/agenda');
  });
});
