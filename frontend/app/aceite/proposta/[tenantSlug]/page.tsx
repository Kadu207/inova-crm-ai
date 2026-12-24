import type { Metadata } from 'next';
import { PublicAcceptanceClient } from '@/components/PublicAcceptanceClient';

export const metadata: Metadata = {
  title: 'Proposta comercial — Inova TI',
  description: 'Confira itens, valores e condições e aceite sua proposta da Inova TI.',
  robots: { index: false, follow: false },
};

export default async function AceitePropostaPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;
  return <PublicAcceptanceClient kind="proposta" tenantSlug={tenantSlug} />;
}
