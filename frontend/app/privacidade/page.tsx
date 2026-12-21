import type { Metadata } from 'next';
import Link from 'next/link';
import { PRIVACY_POLICY_VERSION } from '@/lib/public-booking';

export const metadata: Metadata = {
  title: 'Política de Privacidade',
  description: 'Como a Inova TI usa os dados enviados na solicitação de atendimento.',
};

export default function PrivacidadePage() {
  return (
    <main className="mx-auto min-h-dvh w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="font-display text-lg tracking-tight text-bone">
        Inova<span className="font-bold text-flame">TI</span>
      </p>
      <h1 className="mt-4 font-display text-3xl text-bone">Política de Privacidade</h1>
      <p className="mt-2 text-sm text-faint">
        Versão de {PRIVACY_POLICY_VERSION} · Inova TI, Conselheiro Lafaiete - MG
      </p>

      <div className="card-panel mt-6 space-y-5 text-sm leading-relaxed text-smoke">
        <section>
          <h2 className="font-display text-base text-bone">Quais dados coletamos</h2>
          <p className="mt-1">
            Na página de agendamento: nome, WhatsApp, cidade/UF, tipo de serviço e a descrição que
            você escrever. O endereço completo só é pedido na confirmação, se o atendimento for
            presencial.
          </p>
        </section>
        <section>
          <h2 className="font-display text-base text-bone">Para que usamos</h2>
          <p className="mt-1">
            Somente para confirmar o atendimento, falar com você pelo WhatsApp informado, organizar
            a visita do técnico e manter o histórico do serviço prestado. Não vendemos seus dados e
            não usamos para publicidade sem o seu consentimento.
          </p>
        </section>
        <section>
          <h2 className="font-display text-base text-bone">Registro do aceite</h2>
          <p className="mt-1">
            Ao enviar a solicitação, registramos a data e hora do aceite e a versão desta política
            junto ao seu pedido, para comprovar que você foi informado sobre o uso dos dados.
          </p>
        </section>
        <section>
          <h2 className="font-display text-base text-bone">Por quanto tempo guardamos</h2>
          <p className="mt-1">
            Enquanto durar o atendimento e pelo tempo necessário ao histórico comercial e às
            obrigações legais. Solicitações não confirmadas expiram e o horário é liberado; o
            registro do contato pode ser excluído a seu pedido.
          </p>
        </section>
        <section>
          <h2 className="font-display text-base text-bone">Seus direitos</h2>
          <p className="mt-1">
            Você pode pedir acesso, correção ou exclusão dos seus dados, e revogar o consentimento,
            falando com a Inova TI pelo WhatsApp{' '}
            <a href="https://wa.me/5531997840377" className="text-flame underline">
              (31) 99784-0377
            </a>{' '}
            ou pelo site{' '}
            <a href="https://inovatitech.com.br/" className="text-flame underline">
              inovatitech.com.br
            </a>
            .
          </p>
        </section>
        <section>
          <h2 className="font-display text-base text-bone">Cookies</h2>
          <p className="mt-1">
            A página de agendamento não usa cookies de publicidade nem de rastreamento. O site
            institucional pode usar cookies conforme o aviso exibido nele.
          </p>
        </section>
      </div>

      <p className="mt-6 text-sm">
        <Link href="/agendar" className="text-flame underline">
          Voltar para o agendamento
        </Link>
      </p>
    </main>
  );
}
