import { describe, expect, it } from 'vitest';
import { auditActionLabel, auditSourceLabel, buildAuditQuery } from './auditoria';

describe('auditoria helpers (spec 051)', () => {
  it('rotula ação e origem CRM/slatec/sistema', () => {
    expect(auditActionLabel('CREATE')).toBe('Criação');
    expect(auditActionLabel('LOGIN')).toBe('Login');
    expect(auditSourceLabel({ source: 'slatec' })).toBe('Slatec (técnico)');
    expect(auditSourceLabel({ source: 'crm' })).toBe('CRM');
    expect(auditSourceLabel(null)).toBe('Sistema');
    expect(auditSourceLabel({ result: 'success' })).toBe('Sistema');
  });

  it('monta query com filtros e período', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    const query = buildAuditQuery(
      {
        source: 'slatec',
        action: 'UPDATE',
        period: '7d',
        search: ' nicolas ',
        page: 2,
        pageSize: 20,
      },
      now,
    );
    expect(query).toContain('/audit?');
    expect(query).toContain('source=slatec');
    expect(query).toContain('action=UPDATE');
    expect(query).toContain('search=nicolas');
    expect(query).toContain('page=2');
    expect(query).toContain(`from=${encodeURIComponent('2026-12-18T12:00:00.000Z')}`);
  });

  it('omite filtros vazios', () => {
    const query = buildAuditQuery({
      source: 'all',
      action: '',
      period: 'all',
      search: '  ',
      page: 1,
      pageSize: 20,
    });
    expect(query).toBe('/audit?page=1&pageSize=20');
  });
});
