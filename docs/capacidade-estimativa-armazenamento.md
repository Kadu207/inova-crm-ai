# Estimativa de armazenamento — colaboradores × tempo

Estimativa de planejamento (não é medição de produção). Gráfico e CSV
acompanham a entrega desta spec; os números abaixo são a fonte do gráfico.

## Premissas (por técnico/mês)

| Item                              | Premissa      |      Bruto | Guardado (compactado) |
| --------------------------------- | ------------- | ---------: | --------------------: |
| Ordens de serviço                 | 55 OS/mês     |          — |                     — |
| Fotos                             | 4/OS × 3,2 MB |     704 MB |  92 MB (0,42 MB/foto) |
| PDF proposta/OS                   | 55 × 0,18 MB  |     9,9 MB |                9,9 MB |
| Anexos de conversa                | 30 × 0,8 MB   |      24 MB |                 18 MB |
| Banco (texto, auditoria, índices) | —             |     5,5 MB |                5,5 MB |
| **Total por técnico/mês**         |               | **743 MB** |     **126 MB (−83%)** |

Colaborador médio = 70% da intensidade de campo + banco: **~90 MB/mês
guardados** (522 MB sem compactação). Foto é o item dominante: quem manda
no custo é foto, não o banco. Criptografia adiciona <1 KB por arquivo
(cabeçalho do envelope), desprezível nesta escala.

## Cenários (acumulado, com compactação)

| Colaboradores | GB/mês |   1 ano |  3 anos |  5 anos |  10 anos | 5 anos sem compactação | 5 anos + backup ×3 |
| ------------: | -----: | ------: | ------: | ------: | -------: | ---------------------: | -----------------: |
|             2 |   0,18 |  2,1 GB |  6,3 GB | 10,5 GB |    21 GB |                  61 GB |            31,5 GB |
|             5 |   0,44 |  5,3 GB | 15,8 GB | 26,3 GB |  52,6 GB |                 153 GB |            78,8 GB |
|            10 |   0,88 | 10,5 GB | 31,5 GB | 52,6 GB |   105 GB |                 306 GB |             158 GB |
|            25 |   2,19 | 26,3 GB | 78,8 GB |  131 GB |   263 GB |                 765 GB |             394 GB |
|            50 |   4,38 | 52,6 GB |  158 GB |  263 GB |   526 GB |               1.529 GB |             788 GB |
|           100 |   8,76 |  105 GB |  315 GB |  526 GB | 1.051 GB |               3.059 GB |           1.577 GB |

## Leitura prática

- **Inova TI hoje (2 técnicos):** ~10 GB em 5 anos, ~32 GB com backup ×3.
  Cabe folgado na VPS atual por anos; o gargalo nunca será disco.
- **Empresa cliente típica (5–10 colaboradores):** 26–53 GB em 5 anos.
  Limite de plano sugerido: 50 GB (Essencial) / 200 GB (Profissional),
  com excedente cobrado por GB — margem alta, custo real baixo.
- **100 colaboradores (vários clientes somados):** ~0,53 TB em 5 anos,
  ~1,6 TB com backup. É escala de storage de objetos (MinIO/S3), não de
  disco de VPS: migrar arquivos para bucket dedicado antes de ~200 GB.
- Sensibilidade: dobrar fotos/OS dobra quase tudo. Retenção (spec 041)
  corta a cauda: expurgar foto de OS antiga conforme política achata a
  curva depois do prazo escolhido.
- Revisar premissas com medição real após 60 dias de uso (contagem de
  fotos/OS e tamanho médio guardado) e atualizar esta tabela.
