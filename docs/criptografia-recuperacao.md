# Criptografia de arquivos e recuperação

## Como funciona

Todo arquivo que passa pelo `StorageService` (foto de OS/campo, assinatura,
anexo de conversa, CSV) é, nesta ordem: **compactado** (foto redimensionada
e re-encodada; texto com gzip) e **criptografado** com envelope
AES-256-GCM — chave de dados aleatória por arquivo, embrulhada pela
chave-mestra que vive só no ambiente do servidor, nunca no banco.

## Ligar (passo do dono, uma vez)

1. Gerar a chave-mestra (32 bytes, base64) fora do chat:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
2. Guardar cópia offline (gerenciador de senhas + papel/cofre). **Sem ela,
   arquivo cifrado não tem recuperação — nem por nós, nem por suporte.**
3. No `infrastructure/.env` da VPS: `STORAGE_ENCRYPTION_MODE=on`,
   `STORAGE_ENCRYPTION_KEY=<base64>`, `STORAGE_ENCRYPTION_KEY_ID=2026-12`.
4. Recriar só a API (compose completo com overlay, `--no-deps`) e testar
   upload/download de uma foto. Modo `on` sem chave válida derruba o boot
   de propósito (fail-closed), nunca grava em claro fingindo cifrar.

## Rotação de chave

1. Nova chave vira `STORAGE_ENCRYPTION_KEY`/`_KEY_ID` novo.
2. A antiga vai para `STORAGE_ENCRYPTION_KEYS_PREVIOUS=2026-12:<base64>`.
3. Arquivo novo usa a nova; arquivo antigo continua legível pela anterior.
4. Só aposentar a anterior depois de re-criptografar ou expirar os objetos.

## Recuperar arquivo fora da API (falha total)

Com a chave-mestra em mãos, em qualquer máquina com Node:

```bash
STORAGE_ENCRYPTION_KEY=<base64> STORAGE_ENCRYPTION_KEY_ID=2026-12 \
  node backend/scripts/storage-crypto-recover.mjs verify <arquivo-cifrado>
STORAGE_ENCRYPTION_KEY=<base64> STORAGE_ENCRYPTION_KEY_ID=2026-12 \
  node backend/scripts/storage-crypto-recover.mjs decrypt <arquivo-cifrado> <saida>
```

`verify` confere integridade (tag GCM + SHA-256) sem gravar nada.
Chave errada ou arquivo adulterado = erro, nunca saída parcial.
Ensaio recomendado: a cada troca de chave e a cada 6 meses, recuperar um
arquivo real de backup e abrir a foto.

## Limites honestos

- Objetos gravados antes de ligar continuam em claro até serem regravados;
  a leitura aceita os dois formatos para não quebrar nada.
- Criptografia de arquivo não substitui RLS, permissão no backend nem
  backup fora da VPS; é uma camada a mais (spec 041).
- Colunas do Postgres não são cifradas por esta spec.
