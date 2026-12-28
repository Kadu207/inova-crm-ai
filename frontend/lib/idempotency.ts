/**
 * Idempotency-Key por tentativa no frontend (spec 061, fatias 1 e 2b/3).
 *
 * A regra continua só no backend: aqui a chave nasce junto da intenção
 * (rota + payload), é reutilizada no retry/clique duplo da mesma
 * tentativa e troca quando a ação é intencionalmente nova — payload
 * editado, tentativa anterior concluída com sucesso ou tentativa
 * abandonada expirada. Sem isso, gerar a chave no clique derrotaria a
 * proteção: cada retry pareceria uma criação nova para o backend.
 *
 * A tentativa persiste no sessionStorage da aba (sobrevive a reload,
 * morre ao fechar a aba) guardando só um hash da assinatura — nunca o
 * payload, que pode conter PII (ex.: booking público). Outra aba ou
 * outro aparelho gera chave própria; nesses casos quem segura a
 * duplicidade é o backend (lock/transação/guarda de estado da fatia 1).
 */

/**
 * Rotas POST que aceitam a chave no backend (spec 061). Só operações
 * ligadas no backend entram aqui. Reenvio com token (fatia 5) leva a
 * chave: o replay não devolve o token cru, mas também não rotaciona o
 * link já entregue — a tela avisa e um novo clique gera link novo.
 */
const IDEMPOTENT_ATTEMPT_ROUTES: RegExp[] = [
  /^\/invoices\/[^/]+\/(payments|pay|reopen|charge)$/,
  /^\/payments$/,
  /^\/service-orders$/,
  /^\/calendar\/events$/,
  /^\/calendar\/events\/[^/]+\/(confirm|reject)$/,
  /^\/calendar\/public\/booking-requests$/,
  // Fatia 2b/3: criações classe C/D com claim no backend.
  /^\/(leads|contacts|companies|opportunities|proposals|contracts|tasks|products|services|custom-fields|pipelines|conversations|invoices|users|webhook-subscriptions)$/,
  /^\/pipelines\/[^/]+\/stages$/,
  /^\/pipelines\/[^/]+\/blueprint\/transitions$/,
  /^\/sla\/tickets$/,
  /^\/ai\/agents\/[^/]+\/run$/,
  /^\/bulk\/(import|export)$/,
  /^\/service-orders\/[^/]+\/(entries|photos)$/,
  // Fatia 3b: assist-async deduplica no outbox pela chave da tentativa.
  /^\/ai\/conversations\/[^/]+\/assist-async$/,
  // Fatia 5: reenvio com token de proposta/OS e link do cliente.
  /^\/proposals\/[^/]+\/send$/,
  /^\/service-orders\/[^/]+\/send-acceptance$/,
  /^\/calendar\/events\/[^/]+\/field\/client-link$/,
];

export function isIdempotentAttemptRoute(method: string, path: string): boolean {
  if (method.toUpperCase() !== 'POST') return false;
  const clean = path
    .split('?')[0]
    .replace(/^\/api\/v1/, '')
    .replace(/^\/v1/, '');
  const normalized = clean.startsWith('/') ? clean : `/${clean}`;
  return IDEMPOTENT_ATTEMPT_ROUTES.some((route) => route.test(normalized));
}

/** UUID v4 da tentativa (formato validado pelo backend). */
export function newIdempotencyKey(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/**
 * Assinatura da intenção: mesma rota + mesmo payload = mesma tentativa.
 * Editar qualquer campo muda a assinatura e, portanto, a chave.
 */
export function attemptSignature(method: string, path: string, body: unknown): string {
  return `${method.toUpperCase()} ${path.split('?')[0]} ${canonical(body ?? {})}`;
}

/** Hash não-criptográfico (cyrb53 duplo) só para não persistir payload/PII. */
function hashSignature(signature: string): string {
  const cyrb53 = (seed: number): number => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < signature.length; i += 1) {
      const ch = signature.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  };
  return `${cyrb53(0).toString(16)}-${cyrb53(1).toString(16)}-${signature.length}`;
}

export type AttemptStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export type AttemptRegistry = {
  /** Chave da tentativa: reutiliza a existente ou cria uma nova. */
  keyFor: (signature: string) => string;
  /** Sucesso: encerra a tentativa; a próxima ação igual é intenção nova. */
  complete: (signature: string) => void;
};

type AttemptEntry = { key: string; createdAt: number };

const STORAGE_KEY = 'inova-idempotency-attempts';
/**
 * Janela de retry da mesma tentativa. Depois dela, repetir o mesmo
 * payload é tratado como intenção nova (ex.: cobrar de novo mais tarde)
 * e ganha chave nova — a tentativa abandonada não bloqueia a ação.
 */
export const ATTEMPT_TTL_MS = 15 * 60 * 1000;

export function createAttemptRegistry(
  options: {
    storage?: AttemptStorage | null;
    now?: () => number;
    newKey?: () => string;
    ttlMs?: number;
  } = {},
): AttemptRegistry {
  const storage = options.storage ?? null;
  const now = options.now ?? (() => Date.now());
  const newKey = options.newKey ?? newIdempotencyKey;
  const ttlMs = options.ttlMs ?? ATTEMPT_TTL_MS;
  const entries = new Map<string, AttemptEntry>();

  function load(): void {
    if (!storage) return;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, AttemptEntry>;
      for (const [hash, entry] of Object.entries(parsed)) {
        if (entry && typeof entry.key === 'string' && typeof entry.createdAt === 'number') {
          entries.set(hash, entry);
        }
      }
    } catch {
      /* storage indisponível/corrompido: segue só em memória */
    }
  }

  function prune(): void {
    const cutoff = now() - ttlMs;
    for (const [hash, entry] of entries) {
      if (entry.createdAt < cutoff) entries.delete(hash);
    }
  }

  function persist(): void {
    if (!storage) return;
    try {
      if (entries.size === 0) storage.removeItem(STORAGE_KEY);
      else storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      /* quota/modo privado: a chave em memória ainda cobre o retry */
    }
  }

  load();

  return {
    keyFor(signature) {
      load();
      prune();
      const hash = hashSignature(signature);
      const existing = entries.get(hash);
      if (existing) {
        persist();
        return existing.key;
      }
      const entry: AttemptEntry = { key: newKey(), createdAt: now() };
      entries.set(hash, entry);
      persist();
      return entry.key;
    },
    complete(signature) {
      load();
      entries.delete(hashSignature(signature));
      prune();
      persist();
    },
  };
}

function sessionStorageOrNull(): AttemptStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Registro único da aba, compartilhado por CRM, slatec e página pública. */
export const attemptRegistry: AttemptRegistry = createAttemptRegistry({
  storage: sessionStorageOrNull(),
});
