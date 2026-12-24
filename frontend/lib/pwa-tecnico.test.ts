import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTechnicianManifest, isTechnicianHost } from './pwa-tecnico';

/**
 * Spec 044 — PWA do técnico: manifest coerente em slatec e em
 * /app-tecnico, service worker sem cache de API/dado sensível.
 */
describe('manifest do técnico (spec 044)', () => {
  it('em slatec a raiz é o app: id/start_url/scope = /', () => {
    const manifest = buildTechnicianManifest('slatec.inovatitech.com.br');
    expect(manifest.id).toBe('/');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.name).toContain('Técnico');
  });

  it('em outro host abre /app-tecnico com scope / (login dentro do app)', () => {
    const manifest = buildTechnicianManifest('crm.inovatitech.com.br');
    expect(manifest.id).toBe('/app-tecnico');
    expect(manifest.start_url).toBe('/app-tecnico');
    expect(manifest.scope).toBe('/');
  });

  it('ícones instaláveis 192/512 maskable e tema grafite', () => {
    const manifest = buildTechnicianManifest('slatec.inovatitech.com.br:443');
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    expect(manifest.icons.every((icon) => icon.purpose?.includes('maskable'))).toBe(true);
    expect(manifest.theme_color).toBe('#141416');
  });

  it('só slatec é host do técnico (app.* é outro projeto)', () => {
    expect(isTechnicianHost('slatec.inovatitech.com.br')).toBe(true);
    expect(isTechnicianHost('slatec.inovatitech.com.br:443')).toBe(true);
    expect(isTechnicianHost('app.inovatitech.com.br')).toBe(false);
    expect(isTechnicianHost('crm.inovatitech.com.br')).toBe(false);
    expect(isTechnicianHost(null)).toBe(false);
  });
});

describe('service worker do técnico (spec 044)', () => {
  const sw = readFileSync(path.join(__dirname, '..', 'public', 'tecnico-sw.js'), 'utf8');

  it('nunca cacheia API, login nem requisição autenticada/cross-origin', () => {
    expect(sw).toContain('/api/');
    expect(sw).toContain("method !== 'GET'");
    expect(sw).toContain('url.origin !== self.location.origin');
    // Só casca estática pública entra no cache.
    expect(sw).toContain('/_next/static/');
    expect(sw).not.toMatch(/cache\.put\([^)]*request\)\s*;\s*return response/);
  });

  it('cache versionado com limpeza dos antigos e ativação imediata', () => {
    expect(sw).toContain('skipWaiting');
    expect(sw).toContain('clients.claim');
    expect(sw).toContain('caches.delete');
  });
});
