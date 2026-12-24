# Spec 038 — Foto e assinatura desenhada no app do técnico

Fatia seguinte às telas híbridas A/B (`telas.md`): fecha o limite conhecido
"backend registra chave de storage, mas não há rota de upload de campo".
Sem migration nova: `field_photos` e `field_executions.signature_storage_key`
já existem com RLS forçada e política `tenant_isolation` desde a migration
`20261224010000_field_execution_rls`. Sem merge/deploy sem aprovação de Carlos.

## O que entra

### Backend (única fonte de regra)

- `POST /calendar/events/:id/field/photos/upload` (multipart, campo `photo`;
  `kind` BEFORE/DURING/AFTER, `caption` e `takenAt` opcionais):
  - Papéis: SUPER_ADMIN/ADMIN/SUPPORT executam; MANAGER acompanha e é
    recusado (403), SALES/VIEWER recusados. Papel efetivo vem do banco.
  - SUPPORT só no atendimento atribuído a si; outro técnico → 403.
  - Validação real de bytes (JPEG/PNG/WebP pelos bytes iniciais, mesmo padrão
    da foto da OS), MIME declarado conferindo com os bytes, até 8 MB,
    até 50 fotos por atendimento. Arquivo inválido → 400, nada gravado.
  - Arquivo vai para o storage do tenant em
    `{tenantId}/field/{eventId}/photos/{uuid}.{ext}`; a resposta e a listagem
    nunca expõem a chave/caminho — só o caminho da API de download.
  - Auditoria (`field_photo` / upload) na mesma transação do registro.
- `GET /calendar/events/:id/field/photos/:photoId`: download autorizado
  (SUPER_ADMIN/ADMIN/MANAGER/SUPPORT; SUPPORT só o próprio atendimento;
  VIEWER/SALES sem foto). Foto de outro atendimento/tenant → 404 genérico.
  `Cache-Control: private`.
- `POST /calendar/events/:id/field/signature/upload` (multipart, campo
  `signature`, `signatureName` obrigatório): assinatura desenhada em PNG
  (bytes PNG reais, até 2 MB), mesmos papéis/dono do upload de foto.
  Grava nome + chave no storage; concluir continua exigindo checklist
  obrigatório completo + assinatura (nome + desenho) ou justificativa.
- `GET /calendar/events/:id/field/signature`: imagem da assinatura para
  quem pode ler foto; VIEWER/SALES/cliente nunca veem. Sem assinatura → 404.
- `GET /calendar/events/:id/field`: fotos sem `storageKey` (com
  `downloadPath` da API) e execução sem `signatureStorageKey` (com
  `hasSignature`); VIEWER segue sem foto/assinatura.
- Link do cliente (`GET /calendar/public/field/:token`) inalterado: só
  status/horário/técnico — sem notas, foto ou assinatura.
- Rotas legadas por chave (`POST .../field/photos`, `POST .../field/signature`)
  seguem existindo para compatibilidade, com a mesma autorização; a tela nova
  usa só upload.

### Tela (layout A, uma mão; B acompanha)

- Câmera/galeria: `input type=file accept="image/*" capture="environment"`
  com seletor antes/durante/depois e legenda opcional; botão grande.
- Miniaturas das fotos via download autorizado (blob com login), sem URL
  pública nem caminho de storage.
- Canvas de assinatura com toque/mouse (pointer events), limpar e salvar;
  nome de quem assinou obrigatório para salvar. Assinatura já salva aparece
  como imagem para quem pode ver.
- Offline honesto: foto/assinatura não entram na fila de transições (arquivo
  não cabe no `localStorage` com segurança). Sem rede, a tela bloqueia o
  envio com aviso claro e mantém o desenho/arquivo selecionado na tela para
  reenviar quando a conexão voltar — nada é dado como salvo sem o backend
  confirmar. Concluir offline continua exigindo assinatura já registrada no
  backend ou justificativa (regra do backend, sem atalho na tela).

## Fora desta fatia

- Fila offline de arquivos (IndexedDB), PWA instalável, compressão de foto
  no aparelho, exclusão de foto, assinatura em PDF da OS.

## Critérios de aceite e prova

1. Upload válido JPEG/PNG/WebP grava no storage do tenant, registra
   `field_photos`, audita e responde sem chave de storage.
   → `field-photo-upload.spec.ts`.
2. Bytes inválidos, MIME divergente, >8 MB (foto) / >2 MB ou não-PNG
   (assinatura), kind inválido e 51ª foto → 400 sem gravar.
   → `field-photo-upload.spec.ts`.
3. MANAGER/SALES/VIEWER não fazem upload nem baixam foto/assinatura;
   SUPPORT de outro atendimento é recusado; outro tenant não enxerga.
   → `field-photo-upload.spec.ts` + `field-access-denied.spec.ts` (guard).
4. Assinatura desenhada + nome habilita concluir (com checklist completo);
   nome sem desenho não conclui. → `field-photo-upload.spec.ts`.
5. Listagem/detalhe sem caminho de storage; link do cliente sem
   foto/assinatura/notas. → `field-photo-upload.spec.ts`.
6. Tela: helpers de prontidão/offline testados; typecheck, suíte frontend e
   build de produção verdes. → `frontend/lib/field-app.test.ts`.
7. Sem migration nova (tabelas/RLS existentes bastam); suíte backend,
   typecheck e build de produção verdes no commit proposto.
