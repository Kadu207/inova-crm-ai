# Spec 053 — Contraste dos botões ghost no layout A do app do técnico

## Problema (evidência: foto de Carlos, 2026-12-25)
No layout A (claro, fundo `#f4f1ec`), o botão inativo "Layout B" aparece
sem texto visível. Causa: `btn-ghost` usa `text-bone` (claro, pensado para o
tema grafite) sobre fundo claro. O mesmo defeito afeta todos os botões
`btn-ghost` do painel de detalhe quando exibidos no layout A.

## Escopo
- Só apresentação em `frontend/components/FieldAppClient.tsx`.
- Botões ghost no layout A ganham texto/borda escuros; layout B inalterado.
- Sem regra, permissão ou chamada de API nova (backend intocado).

## Critério de pronto
- Teste automatizado prova que nenhum `btn-ghost` cru resta no componente e
  que a variante do layout A usa cor escura de texto.
- Typecheck e build de produção do frontend verdes no CI do PR.
