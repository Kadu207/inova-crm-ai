# Spec 072 — Dados do cliente e forma de pagamento na proposta

## Problema (evidência)

`PROP-2026-0001` chegou a `APPROVED` sem cliente/contato e sem endereço; a
tela só oferecia gerar link/PDF. Causa provada no código (main
`b8eaa0e84f4d`): `Proposal.lead/contact/company` opcionais, snapshot só de
endereço, DTO de criação sem cliente, `submit-approval` exigindo só item,
`approve`/`send` só status/validade, PATCH recusado fora de `DRAFT` e
`return` só de `PENDING_APPROVAL`. Sem caminho para completar o cliente de
uma proposta aprovada órfã.

Decisão de Carlos (2026-12-28): campos do cliente PF/PJ, endereço completo,
telefone, WhatsApp e e-mail; e forma de pagamento selecionável (Pix,
dinheiro, débito, crédito com simulação de taxa da máquina, boleto).

## Desenho

### Snapshot do cliente (proposta e OS)

Migration aditiva anulável em `proposals` e `service_orders` (tabelas
existentes com RLS `tenant_isolation` e grants de tabela — colunas herdam
política/grant, sem tabela nova):

- `clientType` (`PF`|`PJ`), `clientName`, `clientDocument`,
  `clientContactName`, `clientPhone`, `clientWhatsapp`, `clientEmail`
  - endereço existente (`clientPostalCode` … `clientState`).
- Pagamento: `paymentMethod` (reusa enum `PaymentMethod` do
  financeiro/OS + novo valor `DEBIT_CARD`), `paymentInstallments`,
  `paymentCardFeePercent`, `paymentFeeBearer` (`CLIENT`|`COMPANY`);
  `paymentTerms` segue como condições em texto livre.
- Backfill seguro: preenche só campos nulos a partir de empresa/contato
  vinculados (direto ou via lead): empresa ⇒ PJ+nome+documento; contato ⇒
  responsável/e-mail/telefone e WhatsApp derivado do
  `whatsappExternalId` quando é telefone; sem empresa, contato ⇒ PF+nome.
  Órfã sem vínculo continua incompleta (não inventa dado).
- Conversão proposta→OS copia snapshot do cliente e do pagamento.

### Regra no backend (frontend só apresenta)

- Validação de formato ao gravar campo informado: CPF/CNPJ por dígitos
  verificadores (CNPJ alfanumérico incluído), e-mail, telefone
  (DDD válido, fixo/celular) e WhatsApp (celular DDD+9). Documento precisa
  casar com PF/PJ quando ambos informados. Rascunho incompleto é aceito.
- Portão em `submit-approval`, `approve` e `send`: 400 listando os campos
  faltantes/inválidos — tipo, nome, documento válido, responsável (PJ),
  telefone **e** WhatsApp (ambos, como Carlos listou), e-mail, endereço
  completo (CEP/logradouro/número — `S/N` aceito —/bairro/cidade/UF;
  complemento opcional) e forma de pagamento. Crédito/débito exigem taxa
  da máquina informada (pode ser 0 explícito); crédito/boleto 1–21
  parcelas, demais 1.
- Simulação calculada no backend (centavos, arredondamento half-up):
  valor base, taxa %, valor da taxa, total do cliente, valor da parcela
  (última absorve o resto), líquido da empresa. Quem absorve a taxa:
  `CLIENT` ⇒ total do cliente = base/(1−taxa) (líquido = base);
  `COMPANY` ⇒ cliente paga a base e líquido = base×(1−taxa). Taxa nunca
  inventada: campo editável só por diretor/gestor (ADMIN/MANAGER/
  SUPER_ADMIN); comercial (SALES) que tentar alterar taxa/quem absorve
  recebe 403. Configuração congela com a aprovação (PATCH pós-aprovação
  não aceita campo comercial) — é o snapshot aprovado/enviado.
- Edição: `DRAFT` completa (cliente+pagamento+comercial). `APPROVED`:
  PATCH só do bloco cliente/vínculos/endereço (e completar pagamento ainda ausente, caso da órfã legada) e só diretor
  (ADMIN/SUPER_ADMIN — recomendação; Carlos pode ampliar depois); campo
  comercial presente ⇒ 409 listando os campos. `PENDING_APPROVAL`/`SENT`+
  cliente travado (409). `return` do diretor aceita `PENDING_APPROVAL` e
  `APPROVED` ⇒ `DRAFT`, limpando `approvedBy/approvedAt/submittedAt`, para
  editar valores e reaprovar.
- PATCH condicional por status (updateMany com status esperado): corrida
  não edita proposta que mudou de estado; auditoria
  `client_data_updated` só com nomes dos campos alterados, nunca valores;
  repetir o mesmo PATCH sem mudança não duplica auditoria.
- DTO aceita `null` para limpar vínculo/campo. Ao vincular
  lead/contato/empresa, o backend deriva o snapshot (prefill) só nos
  campos vazios e não informados explicitamente; valor explícito vence.
- Documento mascarado no backend: lista sempre mascarada; detalhe só
  diretor/gestor/comercial vê completo (VIEWER/SUPPORT/público mascarado),
  inclusive `company.document`. PDF e página pública leem o snapshot com
  fallback para os vínculos legados; simulação pública/PDF mostra total do
  cliente e parcelas (líquido/taxa interna só para comercial; taxa
  repassada ao cliente aparece).

### Idempotência (spec 061)

PATCH de cliente repetido = mesmo estado, sem auditoria dupla (teste de
repetição). `return`/`submit`/`approve`/`send` mantêm claim condicional /
chave de tentativa existentes; repetir `return` já em `DRAFT` ⇒ 409 sem
nova auditoria. Conversão segue idempotente e copia o snapshot uma vez.

## Fora de escopo

- Cadastro PF/PJ em Company/Contact (documento segue livre lá; validação
  vale no snapshot da proposta).
- Tabela de configuração de taxas por tenant/bandeira (taxa é por
  proposta, informada por diretor/gestor; fase futura se Carlos pedir).
- Edição dos dados do cliente direto na OS (OS recebe snapshot da
  conversão; endereço da OS já é editável como hoje).
- Cobrança/boleto/Pix gerados (forma é seleção+simulação, sem gateway).

## Decisões pendentes de Carlos

1. Edição do cliente em `APPROVED` restrita ao diretor (recomendação
   implementada) ou ampliar para gestor/comercial?
2. Telefone e WhatsApp ambos obrigatórios no portão (implementado).
3. Quem absorve a taxa padrão quando não informado: `COMPANY`
   (implementado; diretor/gestor pode trocar por proposta).

## Critério de pronto

- TDD: testes novos falhando antes, verdes depois — portão
  submit/approve/send listando faltantes, CPF/CNPJ (incl. alfanumérico)
  inválidos, WhatsApp sem 9, PATCH `APPROVED` diretor sim / comercial
  403 / campo comercial 409, `PENDING`/`SENT` travado, `return` de
  `APPROVED` limpando aprovação, prefill por vínculo, `null` limpa
  vínculo, máscara VIEWER/lista, simulação crédito/débito com
  arredondamento de centavos e acesso negado à taxa, repetição sem
  auditoria dupla, conversão copiando snapshot.
- Suíte backend relevante + typecheck/lint/build de produção backend e
  frontend verdes local e no CI do PR; migration só aditiva.
- Sem merge/deploy sem Carlos presente. Reteste manual dele: completar
  `PROP-2026-0001` aprovada (diretor edita cliente) e enviar.
