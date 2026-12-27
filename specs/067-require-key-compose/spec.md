# Spec 067 — Versionar IDEMPOTENCY_REQUIRE_KEY no compose (só api)

Data: 2026-12-27. Base: main `7ca4a6b3d71e` (PR #85 em produção).

## Problema (evidência)

Em 2026-12-27, com aprovação de Carlos, `IDEMPOTENCY_REQUIRE_KEY=true` foi
ligado em produção (`REQUIRE_KEY_LIGADO_OK`): `.env` da VPS com a variável
e linha de repasse inserida no compose instalado, só no serviço `api`,
após a linha do `CHATWOOT_HMAC_REQUIRED`. Provas na execução: sem chave
400 "Idempotency-Key obrigatória" (fail-closed), com a mesma chave 2×
409/409 sem criar contato/lead/evento/registro, frontend/workers/n8n
intocados, workflows 9|4.

O compose da main não tinha a linha. Sem versionar, o próximo deploy que
sincroniza o compose da main para a VPS removeria o repasse e desligaria
a exigência em silêncio (o `.env` continuaria `true`, mas a api não
receberia a variável) — regressão da spec 061 sem erro visível.

## Escopo

Somente `infrastructure/docker-compose.yml` + esta spec:

1. No serviço `api`, após `CHATWOOT_HMAC_REQUIRED`, repassar
   `IDEMPOTENCY_REQUIRE_KEY: ${IDEMPOTENCY_REQUIRE_KEY:-false}`.
2. Nenhum outro serviço recebe a variável: frontend, workers, n8n e
   n8n-worker ficam sem ela (regra só no backend; quem exige a chave é a
   api, quem envia é o cliente HTTP do frontend — spec 061/PR #85).

Fora de escopo: mudar o valor em produção (segue `true` no `.env` da
VPS, decisão de Carlos), código, migration, workflow e `.env.example`
(a raiz já documenta `IDEMPOTENCY_REQUIRE_KEY=false` desde a fatia 1).

## Por que é seguro

- Default `false`: ambiente sem a variável no `.env` não liga a
  exigência sozinho; ligar continua sendo passo explícito do dono.
- Produção já roda exatamente com esta linha no compose instalado;
  este PR alinha a origem ao que já está provado, sem recreate.
- A variável não é secret; nenhum valor novo entra no repositório.

## Critério de pronto / prova

- Validador por serviço: reprova no compose da main (linha ausente) e
  aprova no corrigido (exatamente 1 linha, só na `api`, padrão
  `${IDEMPOTENCY_REQUIRE_KEY:-false}`, demais serviços sem a chave).
- YAML válido; diff restrito a 1 linha no compose e a esta spec.
- CI do PR verde (Build api+frontend, Quality Gate, Secret scan).
- Merge só com aprovação de Carlos presente; sem deploy novo por este
  PR (produção já está no estado final; o próximo deploy apenas deixa
  de divergir do compose instalado).
