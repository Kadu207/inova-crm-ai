/**
 * Spec 043 — PWA do app do técnico.
 *
 * Host oficial: slatec.inovatitech.com.br (raiz abre o app do técnico via
 * middleware). Em qualquer outro host (ex.: crm.inovatitech.com.br) o app
 * instalado abre /app-tecnico. O scope é sempre "/" para o login
 * (/login, fora de /app-tecnico) continuar dentro do app instalado.
 * app.inovatitech.com.br é outro projeto e não é host do técnico.
 */

export const TECHNICIAN_HOST = 'slatec.inovatitech.com.br';

export function isTechnicianHost(host: string | null | undefined): boolean {
  if (!host) return false;
  return host.split(':')[0].trim().toLowerCase() === TECHNICIAN_HOST;
}

export type TechnicianManifest = {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: string;
  start_url: string;
  scope: string;
  display: string;
  orientation: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
};

export function buildTechnicianManifest(host: string | null | undefined): TechnicianManifest {
  const slatec = isTechnicianHost(host);
  return {
    id: slatec ? '/' : '/app-tecnico',
    name: 'Inova Técnico',
    short_name: 'Técnico',
    description: 'App do técnico da Inova TI — rota do dia e atendimentos em campo',
    lang: 'pt-BR',
    start_url: slatec ? '/' : '/app-tecnico',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#141416',
    theme_color: '#141416',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  };
}
