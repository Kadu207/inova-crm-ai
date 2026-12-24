# Spec 042 — Capacidade, compactação, criptografia e recuperação de arquivos

Pedido de Carlos (2026-12-24): estimativa de tamanho por colaboradores/tempo
com gráfico, plano estratégico de vendas/monetização, compactação para
reduzir espaço e criptografia com forma de descriptografar em caso de falha.

## Escopo

1. **Estimativa** (`docs/capacidade-estimativa-armazenamento.md`): premissas
   explícitas, cenários 2–100 colaboradores, horizontes 1/3/5/10 anos,
   com/sem compactação e custo de backup. Gráfico entregue junto (PNG/CSV).
2. **Vendas** (`docs/plano-vendas-monetizacao.md`): posicionamento, planos,
   preço-âncora, pilotos, canais, métricas e ordem de execução. Documento
   estratégico; nenhuma cobrança é implementada nesta spec.
3. **Compactação no backend** (`StorageService`, única porta de arquivo):
   - Foto JPEG/PNG/WebP acima de 512 KB: redimensiona para no máximo
     1920 px no maior lado e re-encoda no mesmo formato (JPEG/WebP q80,
     PNG otimizado), preservando extensão/contentType. Assinatura
     (chave contendo `signature`) nunca é redimensionada nem perde alfa.
   - Texto/CSV/JSON: gzip nível 9 quando reduz o tamanho.
   - Se compactar não reduzir, guarda o original. Falha de compactação
     nunca perde o arquivo: guarda o original e registra aviso.
4. **Criptografia em repouso** (envelope AES-256-GCM):
   - Ordem obrigatória: compactar primeiro, criptografar depois.
   - Chave-mestra fora do banco: `STORAGE_ENCRYPTION_KEY` (base64, 32 bytes)
     - `STORAGE_ENCRYPTION_KEY_ID`. Chave de dados aleatória por objeto,
       embrulhada pela mestra; cabeçalho versionado `INOVAENC1` com keyId,
       IVs, tags, contentType, tamanhos e SHA-256 do conteúdo original.
   - `STORAGE_ENCRYPTION_MODE=on` sem chave válida = boot falha (fail-closed).
     Padrão `off` só para compatibilidade até o dono configurar a chave;
     ligar é passo de deploy documentado, nunca silencioso.
   - Leitura transparente: objeto legado sem cabeçalho continua legível;
     objeto cifrado com chave anterior (`STORAGE_ENCRYPTION_KEYS_PREVIOUS`,
     formato `id:base64,id2:base64`) continua legível após rotação.
   - Integridade: tag GCM + SHA-256 conferidos na leitura; adulteração ou
     chave errada = erro controlado, nunca conteúdo parcial.
5. **Recuperação** (`docs/criptografia-recuperacao.md` +
   `backend/scripts/storage-crypto-recover.mjs`): descriptografar arquivo
   avulso fora da API (verify/decrypt/encrypt), rotação de chave, custódia
   offline da chave-mestra e ensaio de recuperação. Sem a chave-mestra,
   arquivo cifrado é irrecuperável por desenho — isso é dito ao dono.

## Fora de escopo

- Criptografia de colunas do Postgres (banco segue com RLS + papel restrito;
  disco/volume cifrado é camada de infraestrutura do provedor/VPS).
- Re-criptografar retroativamente objetos antigos (script de migração é
  fatia posterior; leitura legada garante transição sem quebra).
- Cobrança/planos no código (plano comercial é documento nesta spec).

## Critérios de pronto (prova)

- TDD: testes novos falham antes, verdes depois.
- Foto grande reduz ≥50% mantendo formato legível; assinatura intacta.
- Round-trip cifrado: disco/MinIO só vê bytes cifrados; leitura devolve o
  original byte a byte; chave anterior lê; chave errada/adulteração falha.
- Modo `on` sem chave válida falha na construção do serviço.
- Script de recuperação descriptografa objeto gerado pelo serviço.
- Suíte backend completa, typecheck e build de produção verdes.
- Nenhuma tabela nova (sem migration); permissão continua nas rotas que já
  chamam o storage — regra só no backend, frontend intocado.
