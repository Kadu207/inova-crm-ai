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
