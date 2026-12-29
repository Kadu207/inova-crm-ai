# Spec 070 — Contraste do seletor de técnico no layout B do app do técnico

## Problema (evidência: print de Carlos, 2026-12-28 01:56 -03)

No layout B (painel grafite) do slatec, ao abrir o seletor "Selecione o
técnico…" do lembrete Telegram, os nomes (Admin Inova TI, Nicolas Henrique)
aparecem quase invisíveis: fonte muito clara sobre o fundo branco da lista
nativa do navegador.

Causa: o `<select>` usa `bg-transparent` e herda a cor de texto clara do
tema grafite (`text-bone`), sem declarar `color-scheme`. Sem isso, o
Chrome/Edge no Windows desenha a lista suspensa nativa em tema claro
(fundo branco) e as `<option>` herdam o texto claro — contraste quase zero.
O estado fechado parece certo; o defeito só aparece com a lista aberta.

## Escopo

- Só apresentação em `frontend/components/FieldAppClient.tsx`.
- Seletor de técnico ganha fundo, cor de texto e `color-scheme` explícitos
  por layout: B grafite (`color-scheme: dark`, texto claro sobre fundo
  escuro) e A claro (`color-scheme: light`, texto escuro sobre branco),
  inclusive nas `<option>`, para a lista nativa acompanhar o layout.
- Sem regra, permissão ou chamada de API nova (backend intocado).
- Fora de escopo: demais `<select>` do CRM (mesma classe de defeito pode
  existir; tratar em spec própria se Carlos relatar).

## Critério de pronto

- Teste automatizado (TDD, falhando antes) prova `color-scheme` por layout,
  cores explícitas no select/option e ausência de `bg-transparent` no seletor.
- Typecheck, lint e build de produção do frontend verdes no CI do PR.
- Reteste visual de Carlos no slatec layout B (e A) com a lista aberta.
