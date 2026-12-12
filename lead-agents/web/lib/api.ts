/**
 * The API runs on port 4000 of the same machine that serves this dashboard. Without an explicit
 * NEXT_PUBLIC_API_URL the browser uses the host it opened the page from (localhost, or the PC's
 * network IP from another computer), so a changed IP address needs no configuration.
 */
function resolveApiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured) return configured.replace(/\/$/, '');
  if (typeof window !== 'undefined') return `${window.location.protocol}//${window.location.hostname}:4000`;
  return 'http://localhost:4000';
}

export const API_URL = resolveApiUrl();

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Sent with every request; the API refuses state-changing requests without it (CSRF guard). */
const CLIENT_HEADERS = { 'x-requested-with': 'lead-agents' };

/** Send the browser to the sign-in page, coming back here afterwards. */
export function redirectToLogin() {
  if (typeof window === 'undefined' || window.location.pathname === '/login') return;
  const next = window.location.pathname + window.location.search + window.location.hash;
  window.location.replace(`/login?next=${encodeURIComponent(next)}`);
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...CLIENT_HEADERS, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
    cache: 'no-store',
  });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  // Signed out, or the session expired: everything else on the page is stale too.
  if (response.status === 401 && !path.startsWith('/api/auth/')) redirectToLogin();
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }
  return data as T;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
}

export const auth = {
  me: () => api<{ user: SessionUser }>('/api/auth/me'),
  login: (email: string, password: string, remember: boolean) =>
    api<{ user: SessionUser; expiresAt: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password, remember }) }),
  logout: () => api<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
};

export const post = <T>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
