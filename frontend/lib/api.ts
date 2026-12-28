import {
  clearSession,
  getAccessToken,
  getRefreshToken,
  getSession,
  getTenantId,
  setSession,
} from '@/lib/auth';
import { attemptRegistry, attemptSignature, isIdempotentAttemptRoute } from '@/lib/idempotency';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:9401';

export type ApiError = {
  status: number;
  message: string;
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string;
  tenantId?: string;
  auth?: boolean;
  _retried?: boolean;
  /**
   * Chave da tentativa (spec 061). Nas rotas da fatia 1 o cliente gera e
   * reutiliza automaticamente no retry/clique duplo; informe só quando o
   * formulário já tiver a chave da própria intenção.
   */
  idempotencyKey?: string;
};

function normalizePath(path: string): string {
  if (path.startsWith('/api/')) return path;
  if (path.startsWith('/v1/')) return `/api${path}`;
  if (path.startsWith('/')) return `/api/v1${path}`;
  return `/api/v1/${path}`;
}

let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const session = getSession();
    const refreshToken = getRefreshToken();
    if (!session || !refreshToken) return false;
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ tenantSlug: session.tenantSlug, refreshToken }),
        cache: 'no-store',
      });
      if (!response.ok) {
        clearSession();
        return false;
      }
      const data = (await response.json()) as AuthResponse;
      setSession(data);
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

const attemptsInFlight = new Map<string, Promise<ApiResult<unknown>>>();

/**
 * Cliente HTTP único de CRM, slatec e página pública. Nas rotas da
 * fatia 1 (spec 061) anexa `Idempotency-Key` por tentativa: clique
 * duplo simultâneo vira uma requisição só, retry após falha reutiliza
 * a mesma chave e, após sucesso ou edição do payload, a próxima ação
 * ganha chave nova. Regra/permissão continuam só no backend.
 */
export async function apiFetch<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const method = options.method ?? 'GET';
  if (options.idempotencyKey || !isIdempotentAttemptRoute(method, path)) {
    return performFetch<T>(path, options);
  }
  const signature = attemptSignature(method, path, options.body);
  const inFlight = attemptsInFlight.get(signature);
  if (inFlight) return inFlight as Promise<ApiResult<T>>;
  const idempotencyKey = attemptRegistry.keyFor(signature);
  const promise = performFetch<T>(path, { ...options, idempotencyKey }).then((result) => {
    if (result.ok) attemptRegistry.complete(signature);
    return result;
  });
  attemptsInFlight.set(signature, promise as Promise<ApiResult<unknown>>);
  try {
    return await promise;
  } finally {
    if (attemptsInFlight.get(signature) === (promise as Promise<ApiResult<unknown>>)) {
      attemptsInFlight.delete(signature);
    }
  }
}

async function performFetch<T>(path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
  const { method = 'GET', body, token, tenantId, auth = true, _retried = false } = options;

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }

    const bearer = token ?? (auth ? getAccessToken() : null);
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }

    const tenant = tenantId ?? (auth ? getTenantId() : null);
    if (tenant) {
      headers['x-tenant-id'] = tenant;
    }

    const response = await fetch(`${API_BASE}${normalizePath(path)}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });

    if (response.status === 401 && auth && !token && !_retried && (await refreshSession())) {
      return performFetch<T>(path, { ...options, _retried: true });
    }

    if (!response.ok) {
      let message = response.statusText;
      try {
        const payload = (await response.json()) as {
          message?: string | string[] | { message?: string; code?: string };
        };
        if (Array.isArray(payload.message)) {
          message = payload.message.join(', ');
        } else if (typeof payload.message === 'string') {
          message = payload.message;
        } else if (payload.message && typeof payload.message === 'object') {
          message = payload.message.message ?? payload.message.code ?? message;
        }
      } catch {
        message = (await response.text().catch(() => message)) || message;
      }
      return {
        ok: false,
        error: {
          status: response.status,
          message: message || 'Request failed',
        },
      };
    }

    if (response.status === 204) {
      return { ok: true, data: undefined as T };
    }

    const text = await response.text();
    if (!text) {
      return { ok: true, data: undefined as T };
    }

    try {
      const data = JSON.parse(text) as T;
      return { ok: true, data };
    } catch {
      return {
        ok: false,
        error: { status: response.status, message: 'Invalid JSON response' },
      };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    return { ok: false, error: { status: 0, message } };
  }
}

export function getApiBaseUrl(): string {
  return API_BASE;
}

export type AuthResponse = {
  accessToken: string;
  refreshToken: string;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  userId: string;
  userName: string;
  email: string;
  role: string;
};

export async function loginRequest(input: {
  email: string;
  password: string;
  tenantSlug: string;
}): Promise<ApiResult<AuthResponse>> {
  return apiFetch<AuthResponse>('/auth/login', {
    method: 'POST',
    body: input,
    auth: false,
  });
}

export type ListEnvelope<T> = {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
};

/** Normalize list API responses: array (legacy) or { data, meta }. */
export function unwrapList<T>(payload: T[] | ListEnvelope<T> | null | undefined): T[] {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  return [];
}

export async function fetchListStub<T>(resource: string): Promise<ApiResult<T[]>> {
  const result = await apiFetch<{ items: T[] } | ListEnvelope<T> | T[]>(`/${resource}`);
  if (!result.ok) {
    return result;
  }
  const data = result.data;
  if (Array.isArray(data)) {
    return { ok: true, data };
  }
  if ('data' in data && Array.isArray(data.data)) {
    return { ok: true, data: data.data };
  }
  if ('items' in data && Array.isArray(data.items)) {
    return { ok: true, data: data.items };
  }
  return { ok: true, data: [] };
}

/** Download text/CSV from API (bulk export). */
export async function apiDownloadText(
  path: string,
  options: { token?: string; tenantId?: string } = {},
): Promise<ApiResult<string>> {
  try {
    const headers: Record<string, string> = {
      Accept: 'text/csv, text/plain, */*',
    };
    const bearer = options.token ?? getAccessToken();
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const tenant = options.tenantId ?? getTenantId();
    if (tenant) headers['x-tenant-id'] = tenant;

    const response = await fetch(`${API_BASE}${normalizePath(path)}`, {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
    if (!response.ok) {
      let message = response.statusText;
      try {
        const payload = (await response.json()) as {
          message?: string | string[];
        };
        if (Array.isArray(payload.message)) message = payload.message.join(', ');
        else if (payload.message) message = payload.message;
      } catch {
        /* ignore */
      }
      return {
        ok: false,
        error: {
          status: response.status,
          message: message || 'Download failed',
        },
      };
    }
    return { ok: true, data: await response.text() };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    return { ok: false, error: { status: 0, message } };
  }
}

/** Baixa arquivo binário (PDF/foto) com login; devolve Blob para salvar/exibir. */
export async function apiDownloadBlob(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; auth?: boolean } = {},
): Promise<ApiResult<Blob>> {
  const { method = 'GET', body, auth = true } = options;
  try {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const bearer = getAccessToken();
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      const tenant = getTenantId();
      if (tenant) headers['x-tenant-id'] = tenant;
    }
    const response = await fetch(`${API_BASE}${normalizePath(path)}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!response.ok) {
      let message = response.statusText;
      try {
        const payload = (await response.json()) as {
          message?: string | string[];
        };
        message = Array.isArray(payload.message)
          ? payload.message.join(', ')
          : (payload.message ?? message);
      } catch {
        /* mantém statusText */
      }
      return { ok: false, error: { status: response.status, message } };
    }
    return { ok: true, data: await response.blob() };
  } catch (err) {
    return {
      ok: false,
      error: {
        status: 0,
        message: err instanceof Error ? err.message : 'Network error',
      },
    };
  }
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * Upload multipart com login (foto da OS). Nas rotas ligadas (spec 061
 * fatia 2b/3) leva a chave da tentativa: a assinatura usa rota + nome/
 * tamanho/tipo dos arquivos (nunca o conteúdo), então retry do mesmo
 * upload reutiliza a chave e o backend sobrescreve o mesmo objeto em
 * vez de anexar a foto de novo; trocar o arquivo gera chave nova.
 */
export async function apiUploadForm<T>(path: string, form: FormData): Promise<ApiResult<T>> {
  const signature = isIdempotentAttemptRoute('POST', path)
    ? attemptSignature(
        'POST',
        path,
        [...form.entries()].map(([name, value]) =>
          value instanceof File
            ? { name, file: value.name, size: value.size, type: value.type }
            : { name, value: String(value) },
        ),
      )
    : null;
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (signature) headers['Idempotency-Key'] = attemptRegistry.keyFor(signature);
    const bearer = getAccessToken();
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const tenant = getTenantId();
    if (tenant) headers['x-tenant-id'] = tenant;
    const response = await fetch(`${API_BASE}${normalizePath(path)}`, {
      method: 'POST',
      headers,
      body: form,
      cache: 'no-store',
    });
    if (!response.ok) {
      let message = response.statusText;
      try {
        const payload = (await response.json()) as {
          message?: string | string[];
        };
        message = Array.isArray(payload.message)
          ? payload.message.join(', ')
          : (payload.message ?? message);
      } catch {
        /* mantém statusText */
      }
      return { ok: false, error: { status: response.status, message } };
    }
    const data = (await response.json()) as T;
    if (signature) attemptRegistry.complete(signature);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: {
        status: 0,
        message: err instanceof Error ? err.message : 'Network error',
      },
    };
  }
}
