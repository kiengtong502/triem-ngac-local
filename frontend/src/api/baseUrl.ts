export function normalizeApiBase(value?: string | null): string {
  if (!value) return '';
  return value.trim().replace(/\/+$/, '');
}

export function getApiBase(): string {
  const raw = import.meta.env?.VITE_API_BASE;
  return normalizeApiBase(typeof raw === 'string' ? raw : '');
}

export function apiUrl(path: string, base?: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedBase = normalizeApiBase(base !== undefined ? base : getApiBase());
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return normalizedBase ? `${normalizedBase}${normalizedPath}` : normalizedPath;
}
