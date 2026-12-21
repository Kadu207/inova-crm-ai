import type { Metadata } from 'next';
import { PublicBookingClient } from '@/components/PublicBookingClient';

export const metadata: Metadata = {
  title: 'Agendar atendimento',
  description:
    'Veja os horários livres da Inova TI e solicite um atendimento técnico. Confirmamos pelo WhatsApp.',
};

export default function AgendarPage() {
  return (
    <main className="mx-auto min-h-dvh w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
      <header className="mb-8">
        <p className="font-display text-lg tracking-tight text-bone">
          Inova<span className="font-bold text-flame">TI</span>
        </p>
        <h1 className="mt-4 font-display text-3xl text-bone sm:text-4xl">
          Agende seu atendimento técnico
        </h1>
        <p className="mt-2 max-w-2xl text-smoke">
          Escolha um horário livre e conte o que você precisa. A solicitação cai direto na nossa
          agenda e confirmamos com você pelo WhatsApp — sem precisar ligar.
        </p>
      </header>
      <PublicBookingClient />
      <footer className="mt-8 text-center text-sm text-faint">
        Inova TI · Conselheiro Lafaiete - MG ·{' '}
        <a href="https://inovatitech.com.br/" className="text-smoke underline">
          inovatitech.com.br
        </a>
      </footer>
    </main>
  );
}
