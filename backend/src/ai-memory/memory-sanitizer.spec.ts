import { redactSecrets } from './memory-sanitizer';

describe('redactSecrets', () => {
  it('redige token Bearer', () => {
    expect(redactSecrets('use Bearer abcDEF123456 para chamar')).toContain('Bearer [REDACTED]');
  });

  it('redige valores rotulados (senha/token/api_key)', () => {
    const out = redactSecrets('login com senha: hunter2 e api_key=AKIA12345678');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('AKIA12345678');
    expect(out).toContain('[REDACTED]');
  });

  it('redige chaves sk-/ghp_', () => {
    expect(redactSecrets('key sk-ABCDEFGHIJKL')).toContain('[REDACTED]');
    expect(redactSecrets('token ghp_ABCDEFGHIJKL')).toContain('[REDACTED]');
  });

  it('preserva texto comum sem segredo', () => {
    const txt = 'Cliente prefere contato por WhatsApp à tarde.';
    expect(redactSecrets(txt)).toBe(txt);
  });

  it('trata vazio/nulo', () => {
    expect(redactSecrets('')).toBe('');
    expect(redactSecrets(null)).toBe('');
    expect(redactSecrets(undefined)).toBe('');
  });
});
