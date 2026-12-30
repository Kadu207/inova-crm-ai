import { redactSecrets } from './memory-sanitizer';

describe('redactSecrets', () => {
  it('redige token Bearer', () => {
    expect(redactSecrets(`use Bearer ${'abc' + 'DEF123456'} para chamar`)).toContain('Bearer [REDACTED]');
  });

  it('redige valores rotulados (senha/token/api_key)', () => {
    const out = redactSecrets(`login com senha: hunter2 e api_key=${'AK' + 'IA12345678'}`);
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('AK' + 'IA12345678');
    expect(out).toContain('[REDACTED]');
  });

  it('redige chaves sk-/ghp_', () => {
    expect(redactSecrets(`key ${'sk' + '-ABCDEFGHIJKL'}`)).toContain('[REDACTED]');
    expect(redactSecrets(`token ${'gh' + 'p_ABCDEFGHIJKL'}`)).toContain('[REDACTED]');
  });

  it('redige JSON com aspas', () => {
    const out = redactSecrets('{"password": "hunter2", "api_key": "abc123"}');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('abc123');
    expect(out).toContain('[REDACTED]');
  });

  it('redige "senha é ..." e "password is ..."', () => {
    expect(redactSecrets('a senha é hunter2 ok')).not.toContain('hunter2');
    expect(redactSecrets('the password is hunter2')).not.toContain('hunter2');
  });

  it('redige JWT', () => {
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'assinatura123456'].join('.');
    const out = redactSecrets(`token ${jwt}`);
    expect(out).not.toContain(jwt);
    expect(out).toContain('[REDACTED:JWT]');
  });

  it('redige chave privada PEM inteira', () => {
    const pem = ['-----BEGIN RSA', 'PRIVATE KEY-----\nMIIabc123\n-----END RSA', 'PRIVATE KEY-----'].join(' ');
    const out = redactSecrets(`chave:\n${pem}\nfim`);
    expect(out).not.toContain('MIIabc123');
    expect(out).toContain('[REDACTED:PRIVATE_KEY]');
  });

  it('redige credencial em URL preservando host', () => {
    const out = redactSecrets('postgres://user:s3cr3t@db.exemplo.com:5432/crm');
    expect(out).not.toContain('s3cr3t');
    expect(out).toContain('db.exemplo.com');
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
