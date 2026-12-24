import { headers } from 'next/headers';
import { buildTechnicianManifest } from '@/lib/pwa-tecnico';

/**
 * Spec 044 — manifest do PWA do técnico, coerente por host:
 * slatec abre a raiz; outro host abre /app-tecnico (scope "/" nos dois).
 */
export async function GET() {
  const host = (await headers()).get('host');
  return Response.json(buildTechnicianManifest(host), {
    headers: {
      'Content-Type': 'application/manifest+json',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
