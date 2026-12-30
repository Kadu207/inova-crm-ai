/**
 * Spec 075 fatia 3 — utilidades vetoriais (puras, sem dependência de banco).
 * A similaridade é calculada no backend sobre o `embedding` (jsonb) já guardado,
 * sem exigir pgvector — que fica como otimização de escala opcional.
 */

/** Converte o valor jsonb guardado em vetor de floats, ou `null` se inválido. */
export function toVector(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const v of value) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    out.push(v);
  }
  return out.length > 0 ? out : null;
}

/** Cosseno entre dois vetores; 0 para tamanhos diferentes ou vetor nulo. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export interface RankableItem {
  embedding: unknown;
  importance: number;
  lastReinforcedAt: Date | null;
  createdAt: Date;
}

/**
 * Reclassifica por cosseno × importância × recência e corta no top-K. Itens sem
 * embedding válido recebem similaridade -1 (vão para o fim, mas ainda ordenados por
 * importância/recência), de modo que o resultado nunca fica pior que o textual.
 */
export function rerankBySimilarity<T extends RankableItem>(
  items: T[],
  queryVec: number[],
  take: number,
): T[] {
  const scored = items.map((item) => {
    const vec = toVector(item.embedding);
    const sim = vec ? cosineSimilarity(queryVec, vec) : -1;
    return { item, sim };
  });
  scored.sort((x, y) => {
    if (y.sim !== x.sim) return y.sim - x.sim;
    if (y.item.importance !== x.item.importance) return y.item.importance - x.item.importance;
    const xr = x.item.lastReinforcedAt?.getTime() ?? 0;
    const yr = y.item.lastReinforcedAt?.getTime() ?? 0;
    if (yr !== xr) return yr - xr;
    return y.item.createdAt.getTime() - x.item.createdAt.getTime();
  });
  return scored.slice(0, Math.max(take, 0)).map((s) => s.item);
}
