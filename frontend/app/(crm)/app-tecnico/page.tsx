import type { Metadata } from 'next';
import { FieldAppClient } from '@/components/FieldAppClient';
import { ServiceWorkerRegister } from '@/components/ServiceWorkerRegister';

// Spec 043 — PWA do técnico (slatec.inovatitech.com.br e /app-tecnico):
// manifest próprio por host; o do CRM (site.webmanifest) não muda.
export const metadata: Metadata = {
  title: 'App do técnico',
  description: 'Rota do dia e atendimentos em campo — Inova TI',
  applicationName: 'Inova Técnico',
  manifest: '/app-tecnico/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'Técnico',
    statusBarStyle: 'black-translucent',
  },
};

export default function AppTecnicoPage() {
  return (
    <>
      <ServiceWorkerRegister />
      <FieldAppClient />
    </>
  );
}
