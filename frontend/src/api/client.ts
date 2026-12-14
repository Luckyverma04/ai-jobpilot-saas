const API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.trim() || '/api/v1';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(
  path: string,
  decode: (data: unknown, status: number) => T | undefined,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(API_BASE_URL.replace(/\/$/, '') + path, {
    credentials: 'include',
    ...init,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (payload && typeof payload === 'object' && 'success' in payload) {
    if (payload.success === true && 'data' in payload) {
      const result = decode(payload.data, response.status);
      if (result !== undefined) return result;
    }
    if (payload.success === false && 'error' in payload) {
      const error = payload.error;
      if (error && typeof error === 'object' && 'code' in error && 'message' in error &&
          typeof error.code === 'string' && typeof error.message === 'string') {
        throw new ApiClientError(response.status, error.code, error.message);
      }
    }
  }
  throw new ApiClientError(response.status, 'INVALID_RESPONSE', 'Unexpected API response');
}
