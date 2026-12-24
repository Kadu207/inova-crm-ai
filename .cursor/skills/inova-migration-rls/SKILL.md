---
name: inova-migration-rls
description: Toda tabela nova nasce isolada por tenant.
---

# Migration com RLS desde o nascimento

1. Especificar tabela, dono e quem lê/escreve.
2. Na mesma migration: tenant_id, índice, ENABLE+FORCE RLS, política de isolamento, grants mínimos.
3. API roda com papel restrito NOBYPASSRLS; migration como dono.
4. Teste em Postgres real: tenant A não lê nem escreve B, sem contexto não lê nada.
5. Migration aditiva sempre que der; rollback documentado.

Critério de pronto: especificação registrada, teste falhando antes e verde depois, evidência real (log/saída/produção), aprovação agrupada com o dono presente.
