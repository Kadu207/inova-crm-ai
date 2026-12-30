import { cosineSimilarity, rerankBySimilarity, toVector } from './embedding.util';

describe('toVector', () => {
  it('aceita array de números', () => {
    expect(toVector([0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3]);
  });
  it('rejeita não-array, array vazio e array com não-número', () => {
    expect(toVector(null)).toBeNull();
    expect(toVector('x')).toBeNull();
    expect(toVector([])).toBeNull();
    expect(toVector([1, 'a', 2])).toBeNull();
    expect(toVector([1, NaN])).toBeNull();
  });
});

describe('cosineSimilarity', () => {
  it('vetores idênticos → 1', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6);
  });
  it('vetores ortogonais → 0', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
  });
  it('tamanhos diferentes ou vetor nulo → 0', () => {
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('rerankBySimilarity', () => {
  const base = { importance: 0, lastReinforcedAt: null, createdAt: new Date('2026-01-01') };
  it('ordena por similaridade desc e joga itens sem embedding para o fim', () => {
    const items = [
      { id: 'orto', embedding: [0, 1], ...base },
      {
        id: 'sem',
        embedding: null,
        importance: 90,
        lastReinforcedAt: null,
        createdAt: new Date('2026-01-01'),
      },
      { id: 'igual', embedding: [1, 0], ...base },
    ];
    const out = rerankBySimilarity(items, [1, 0], 3).map((i) => i.id);
    expect(out).toEqual(['igual', 'orto', 'sem']);
  });
  it('empate de similaridade desempata por importância', () => {
    const items = [
      {
        id: 'baixa',
        embedding: [1, 0],
        importance: 10,
        lastReinforcedAt: null,
        createdAt: new Date('2026-01-01'),
      },
      {
        id: 'alta',
        embedding: [1, 0],
        importance: 80,
        lastReinforcedAt: null,
        createdAt: new Date('2026-01-01'),
      },
    ];
    expect(rerankBySimilarity(items, [1, 0], 2).map((i) => i.id)).toEqual(['alta', 'baixa']);
  });
  it('respeita o take', () => {
    const items = [
      { id: 'a', embedding: [1, 0], ...base },
      { id: 'b', embedding: [0, 1], ...base },
    ];
    expect(rerankBySimilarity(items, [1, 0], 1).map((i) => i.id)).toEqual(['a']);
  });
});
