# Segurança em camadas e retenção — CRM Inova TI (spec 041)

Nenhum sistema é "à prova de invasão". O desenho é defesa em profundidade:
cada camada reduz risco, detecta abuso e permite recuperar.

## Camadas
1. **Isolamento por empresa**: RLS forçada no Postgres, API com papel
   restrito (`crm_app`, sem bypass), tenant resolvido no backend, testes de
   acesso negado e escrita cruzada recusada.
2. **API restrita**: JWT curto + refresh rotativo com revogação/reuso,
   lockout, papel efetivo do banco, tokens de serviço com escopo mínimo,
   webhook assinado, rate limit, validação whitelist, headers de segurança,
   CORS fail-closed em produção, `no-store` nas respostas.
3. **Monitoramento**: auditoria de login (sucesso/falha/bloqueio, sem senha),
   detector de rajada 401/403 com alerta no Telegram (bot existente),
   auditoria de ações sensíveis por empresa.
4. **Backup/recuperação**: dump diário atômico com checksum SHA-256,
   permissão 600/700, criptografia GPG opcional com chave do dono, alerta em
   falha, restore-smoke semanal sem tocar produção (checksum + tabelas + RLS).
   **Pendente do dono**: cópia offsite (destino fora da VPS) e chave GPG.
5. **Próximas camadas**: MFA para diretor/gestor, revisão mensal de acessos,
   WAF/CDN na borda, rotação programada de segredos.

## Retenção (padrões atuais, ajustáveis por env sem refazer o sistema)
| Dado | Padrão | Como ajustar |
| --- | --- | --- |
| Registro excluído (soft-delete) | purge após 30 dias | `LGPD_PURGE_RETENTION_DAYS` |
| Sessão expirada/revogada | purge após 30 dias | `RETENTION_REFRESH_TOKEN_DAYS` |
| Auditoria (incl. login) | 730 dias | `RETENTION_AUDIT_LOG_DAYS` |
| Backup local | 30 dias (latest nunca apagado) | `RETENTION_DAYS` |
| Conversa/proposta/OS/foto/assinatura ativos | enquanto a empresa existir | decisão do dono + política de privacidade |

Decisões do dono: prazos finais por tipo (fiscal/contratual/LGPD), destino
offsite do backup, chave de criptografia e MFA.
