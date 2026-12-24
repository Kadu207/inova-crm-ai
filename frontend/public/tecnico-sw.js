/**
 * Spec 043 — service worker do app do técnico (PWA slatec / /app-tecnico).
 *
 * Segurança: NUNCA cacheia API, login nem dado do cliente. Só casca
 * estática pública (assets com hash em /_next/static/, ícones, manifest).
 * Navegação é network-first; sem rede, mostra página offline estática
 * embutida aqui — sem nenhum dado de atendimento.
 */
const CACHE_NAME = 'inova-tecnico-v1';
const STATIC_PREFIXES = ['/_next/static/', '/icons/'];
const STATIC_FILES = [
  '/app-tecnico/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/favicon.svg',
  '/favicon-32x32.png',
  '/favicon-16x16.png',
];

const OFFLINE_HTML = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inova Técnico — sem conexão</title></head>
<body style="font-family:system-ui,sans-serif;background:#141416;color:#f4f1ec;padding:2rem">
<h1 style="font-size:1.25rem">Sem conexão</h1>
<p>O app do técnico precisa de rede para carregar seus atendimentos.
Verifique a conexão e tente de novo. Ações já registradas offline serão
enviadas quando a rede voltar.</p>
</body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

function isCacheableStatic(url) {
  return (
    STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix)) ||
    STATIC_FILES.includes(url.pathname)
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Fora do cache, sempre rede: escrita, outra origem (API), API e login.
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/login')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          }),
      ),
    );
    return;
  }

  if (!isCacheableStatic(url)) {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    })(),
  );
});
