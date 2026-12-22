# Segurança de autenticação e sessões

## O que muda
- Access JWT curto: padrão 15 minutos (`JWT_EXPIRES_IN=15m`).
- Refresh token opaco de 7 dias (`REFRESH_TOKEN_TTL_DAYS=7`), guardado no banco só como SHA-256, rotacionado a cada uso. Reuso de refresh revogado revoga todas as sessões do usuário e incrementa `tokenVersion`.
- Toda requisição autenticada revalida no backend: usuário ativo, tenant não suspenso/cancelado, `tokenVersion` igual e papel atual do banco.
- Desativar usuário ou trocar papel incrementa `tokenVersion` e revoga refresh tokens: acesso corta na próxima requisição.
- Troca da própria senha (`POST /auth/change-password`) exige senha atual, revoga outras sessões e emite sessão nova.
- Logout com refresh revoga aquela sessão; sem refresh, revoga todas.
- Lockout: 5 senhas erradas bloqueiam login por 15 minutos, com resposta genérica.
- `TRUST_PROXY=1` em produção para throttle/lockout enxergarem IP real atrás do proxy. Ajustar se houver mais hops confiáveis.

## Deploy
1. No `infrastructure/.env` da VPS, garantir sem imprimir valores:
   `JWT_EXPIRES_IN=15m`, `REFRESH_TOKEN_TTL_DAYS=7`, `TRUST_PROXY=1`.
   Se `JWT_EXPIRES_IN=7d` ficar no `.env`, ele sobrescreve o padrão novo.
2. Sincronizar `infrastructure/docker-compose.yml` para a VPS com backup.
3. Deploy normal das imagens; o load roda a migration `20261222190000_auth_refresh_revocation` como dono e re-concede DML ao `crm_app`.
4. Recriar só `api` e `frontend` pelo fluxo normal de deploy, com os dois composes, `--profile apps` e `--no-deps` quando for recriação manual.
5. Validar: login novo, aguardar/ forçar 401 e confirmar refresh automático, trocar senha, desativar usuário de teste e confirmar 401 imediato, 5 senhas erradas e confirmar bloqueio.

## Efeito esperado
Tokens antigos de 7 dias não têm `tokenVersion` e são recusados: todo mundo faz login uma vez após o deploy.
