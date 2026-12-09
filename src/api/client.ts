// Authenticated API client using strictly in-memory Bearer token (never localStorage/sessionStorage)

let inMemoryBearerToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryBearerToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryBearerToken;
}

export function setUnauthorizedHandler(cb: () => void): void {
  onUnauthorizedCallback = cb;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (inMemoryBearerToken) {
    headers.set('Authorization', `Bearer ${inMemoryBearerToken}`);
  }
  if (
    init.body &&
    typeof init.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(path, { ...init, headers });
  if (resp.status === 401 && inMemoryBearerToken && !path.startsWith('/api/auth/')) {
    onUnauthorizedCallback?.();
  }
  return resp;
}

export async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const resp = await apiFetch(path, init);
  const text = await resp.text();
  let parsed: (T & { error?: string }) | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as T & { error?: string };
    } catch {
      parsed = null;
    }
  }
  if (!resp.ok) {
    throw new Error(parsed?.error || `Request failed (${resp.status})`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Unexpected response from server (${resp.status}). Please try again.`);
  }
  return parsed;
}
