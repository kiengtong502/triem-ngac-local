import { apiUrl } from './baseUrl';

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: unknown = null,
    public status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  if (!isFormData && typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(apiUrl(path), { ...init, headers, credentials: 'include' });
  } catch {
    throw new ApiError('network_error', 'Không thể kết nối máy chủ. Vui lòng thử lại.');
  }

  if (!response) {
    throw new ApiError('network_error', 'Không thể kết nối máy chủ. Vui lòng thử lại.');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(
      typeof body?.code === 'string' ? body.code : 'request_failed',
      typeof body?.message === 'string' ? body.message : 'Yêu cầu thất bại. Vui lòng thử lại.',
      body?.details ?? null,
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

