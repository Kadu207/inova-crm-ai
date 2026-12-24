# Spec 045 — CORS do slatec (origens extras aditivas)

## Problema (evidência)

Em 2026-12-24, após o deploy do SHA `61320051f69d`, o login em
`https://slatec.inovatitech.com.br/login` falhou no navegador com
"Failed to fetch" (duas tentativas, sem indicação de credencial errada).
Causa provada no código: o bloco de deploy gravou
`CORS_ORIGINS_EXTRA=https://slatec.inovatitech.com.br` no `.env` da VPS,
mas a API só lia `CORS_ORIGINS` (`backend/src/main.ts` →
`parseCorsOrigins`) e o compose nem repassava a variável extra ao
container. A origem do slatec nunca entrou na lista permitida, então o
preflight do navegador para `api-crm` era recusado.
Correção posterior (spec 046): a página que abria no slatec era a de
outro projeto (registro A para o IP da VPS, fora do túnel), então o
"Failed to fetch" observado era do login da agenda. O defeito de CORS
desta spec é real e bloquearia o login do CRM no slatec assim que o
roteamento fosse corrigido; por isso as duas correções andam juntas.

## Escopo

- Backend passa a aceitar `CORS_ORIGINS_EXTRA` como lista **aditiva**:
  origens extras são somadas às de `CORS_ORIGINS`, com deduplicação,
  mantendo a ordem (base primeiro).
- A mesma validação fail-closed da spec 041 vale para a lista extra em
  produção: `*`, origem inválida ou `http` fora de localhost derrubam o
  boot, com erro nomeando a variável de origem.
- Compose repassa `CORS_ORIGINS_EXTRA` (padrão vazio) ao container da
  API; `.env.example` (infra e backend) documentam a variável.
- Doc do slatec (`docs/pwa-tecnico-slatec.md`) atualizada: vale anexar a
  origem em `CORS_ORIGINS` **ou** usar `CORS_ORIGINS_EXTRA`.

## Fora de escopo

- `app.inovatitech.com.br` é outro projeto (PWA de agenda de Carlos):
  nenhum arquivo, host, DNS ou configuração dele é tocado, e ele **não**
  entra na lista de origens da API do CRM.
- Sem migration, sem tabela nova, sem mudança de frontend, sem secret
  novo, sem relaxar CORS (nada de curinga).
- A correção imediata em produção (antes do merge) é operacional:
  anexar a origem do slatec ao `CORS_ORIGINS` existente no `.env` da VPS
  e recriar só a API com o compose completo; esta spec impede a
  recorrência do erro de variável.

## Critério de pronto (evidência)

- TDD: teste novo de merge/dedupe/fail-closed da lista extra falha antes
  e passa depois.
- Suíte backend completa, typecheck e build de produção verdes.
- YAML do compose válido; Quality Gate e Secret scan do PR verdes.
- Pós-deploy: preflight com `Origin: https://slatec.inovatitech.com.br`
  responde com `Access-Control-Allow-Origin` dessa origem, origem do CRM
  continua permitida e origem não listada continua sem o header.
