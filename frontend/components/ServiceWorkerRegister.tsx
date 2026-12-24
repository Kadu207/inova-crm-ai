'use client';

/**
 * Spec 044 — registra o service worker do app do técnico (só nesta tela).
 * O SW cacheia apenas casca estática pública; API/login/dado do cliente
 * nunca entram no cache (ver public/tecnico-sw.js).
 */

import { useEffect } from 'react';

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker
      .register('/tecnico-sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => {
        /* PWA é melhoria progressiva: sem SW o app continua funcionando */
      });
  }, []);
  return null;
}
