import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Spec 053: btn-ghost usa text-bone (claro p/ tema grafite); no layout A
// (fundo claro) o texto sumia — foto de Carlos em 2026-12-25.
const source = readFileSync(join(__dirname, 'FieldAppClient.tsx'), 'utf8');

describe('contraste dos botões ghost no layout A (spec 053)', () => {
  it('variante do layout A usa texto escuro', () => {
    expect(source).toContain("layout === 'A'");
    expect(source).toMatch(/ghostButton[\s\S]*?text-\[#1b1b1d\]/);
  });

  it('nenhum btn-ghost cru resta no componente', () => {
    const bare = source.match(/className=(?:"btn-ghost|\{[^}]*'btn-ghost')/g) ?? [];
    // A única ocorrência permitida é a definição de ghostButton (layout B).
    expect(bare).toHaveLength(0);
    expect(source.match(/'btn-ghost'/g)).toHaveLength(1);
  });
});

// Spec 070: select bg-transparent herdava texto claro do tema grafite e a
// lista nativa abria branca no Chrome/Windows — nomes dos técnicos quase
// invisíveis no layout B (print de Carlos em 2026-12-28).
describe('contraste do seletor de técnico (spec 070)', () => {
  it('declara color-scheme por layout p/ a lista nativa acompanhar', () => {
    expect(source).toContain('[color-scheme:dark]');
    expect(source).toContain('[color-scheme:light]');
  });

  it('select e option têm fundo e texto explícitos nos dois layouts', () => {
    expect(source).toMatch(/technicianSelectClass[\s\S]*?bg-\[#232326\][\s\S]*?text-\[#f4f1ec\]/);
    expect(source).toMatch(/technicianSelectClass[\s\S]*?bg-white[\s\S]*?text-\[#1b1b1d\]/);
    expect(source).toMatch(/technicianOptionClass[\s\S]*?bg-\[#232326\][\s\S]*?text-\[#f4f1ec\]/);
    expect(source).toMatch(/technicianOptionClass[\s\S]*?bg-white[\s\S]*?text-\[#1b1b1d\]/);
  });

  it('seletor usa as classes por layout, sem bg-transparent', () => {
    expect(source).toContain('className={technicianSelectClass}');
    expect(source).toContain('className={technicianOptionClass}');
    const selectBlock = source.match(/<select[\s\S]*?<\/select>/)?.[0] ?? '';
    expect(selectBlock).not.toContain('bg-transparent');
  });
});
