# Spec 041 — Segurança em camadas (isolamento, API, retenção, backup, monitoramento)

Pedido de Carlos (2026-12-24): implementar camada a camada de segurança, isolamento
por empresa e acesso restrito à API, sempre no backend; retenção definida, backup
confiável e acesso controlado/monitorado. Sem promessa de "à prova de invasão":
defesa em profundidade + detecção + recuperação testada.

## Já existia (auditado, não duplicar)
- RLS forçada + `tenant_isolation` nas tabelas, API como `crm_app`
  (NOSUPERUSER/NOBYPASSRLS), migration como dono com re-grant mínimo.
- JWT 15 min + refresh rotativo com revogação e detecção de reuso, lockout
  5 tentativas/15 min, papel efetivo do banco, regra só no backend.
- Tokens de serviço com escopo (API_TOKEN só plataforma, N8N só ingestão),
  webhooks com assinatura, throttler, helmet, ValidationPipe whitelist.
- LGPD purge de soft-delete (30d) via cron; backup.sh diário + restore-smoke.

## Lacunas fechadas nesta entrega
1. **API/borda**: `x-powered-by` desligado; headers explícitos (HSTS em
   produção, nosniff, frame DENY, referrer no-referrer, CORP same-site,
   Cache-Control no-store nas respostas da API); CORS fail-closed em produção
   (origem `*` ou inválida derruba o boot em vez de abrir a API).
2. **Monitoramento/alerta**: detector de rajada de 401/403 por IP+rota
   (janela, limiar e cooldown configuráveis), log estruturado sem segredo e
   alerta no Telegram pelo bot existente (sem secret novo; sem env = no-op).
   Login com sucesso/falha/bloqueio gravado em `audit_logs` (sem senha).
3. **Retenção**: além do soft-delete, purge configurável de refresh tokens
   expirados/revogados (padrão 30d após expirar/revogar) e de audit logs
   (padrão 730d), sempre por tenant via `withTenant` (RLS). Prazos em env,
   alteráveis sem refazer o sistema. Política documentada em
   `docs/seguranca-camadas-retencao.md`.
4. **Backup**: escrita atômica (tmp + rename), `gzip -t`, checksum SHA-256
   ao lado do arquivo, manifesto, retenção sem apagar `latest`, criptografia
   opcional via GPG quando `BACKUP_GPG_RECIPIENT` estiver configurado
   (sem chave inventada), alerta Telegram em falha (bot existente).
   Restore-smoke verifica checksum e mais tabelas/RLS, sem tocar produção.

## Fora de escopo / decisões de Carlos
- Cópia offsite do backup (destino/credencial são dele) e chave GPG.
- Prazos finais de retenção por tipo (conversa/foto/OS/fiscal) — padrões
  propostos no doc, ajustáveis por env/configuração.
- MFA, WAF/CDN e revisão periódica de acessos: próximas camadas.

## Critério de pronto (evidência)
- TDD: testes novos falham antes, verdes depois (headers/CORS, detector,
  auditoria de login, retenção nova).
- Suíte backend completa, typecheck e build de produção verdes.
- Scripts com `bash -n`; backup/restore exercitados localmente com docker
  falso (stub) provando checksum/atômico/falha sem publicar `latest`.
- PR draft, sem merge e sem deploy. Arquivos dos PRs #39/#40 não tocados.
