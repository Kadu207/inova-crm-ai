import type { Metadata } from 'next';
import { PublicAcceptanceClient } from '@/components/PublicAcceptanceClient';

export const metadata: Metadata = {
  title: 'Ordem de serviço — Inova TI',
  description: 'Confira serviços, valores e aceite sua ordem de serviço da Inova TI.',
  robots: { index: false, follow: false },
};

export default async function AceiteOsPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;
  return <PublicAcceptanceClient kind="os" tenantSlug={tenantSlug} />;
}
