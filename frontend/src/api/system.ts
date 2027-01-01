import { api, ApiError } from './client';
import { apiUrl } from './baseUrl';
import type { UpdateCheckResponse } from './types';

export type { UpdateCheckResponse };

export const DEFAULT_APP_VERSION = '0.1.0';

export type AuthMode = 'local' | 'multi_user';

export interface SystemStorageStatus {
  auth_mode: AuthMode;
  database_dialect: string;
  database_file_name: string | null;
  database_size_bytes: number;
  banks_count: number;
  questions_count: number;
  exams_count: number;
  attempts_count: number;
  status: 'ok';
}

export const LOCAL_USER_EMAIL = 'local@triemngac.local';

export function fetchSystemStorage(): Promise<SystemStorageStatus> {
  return api<SystemStorageStatus>('/api/v1/system/storage');
}

export function fetchUpdateCheck(options?: { force?: boolean }): Promise<UpdateCheckResponse> {
  const query = options?.force ? '?force=true' : '';
  return api<UpdateCheckResponse>(`/api/v1/system/update-check${query}`);
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const rounded = idx === 0 ? Math.round(value).toString() : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${rounded.replace('.', ',')} ${units[idx]}`;
}

export async function downloadDatabaseBackup(): Promise<string> {
  let response: Response;
  try {
    response = await fetch(apiUrl('/api/v1/system/backup'), { credentials: 'include' });
  } catch {
    throw new ApiError('network_error', 'Không thể kết nối máy chủ để tải bản sao.');
  }
  if (!response || !response.ok) {
    const body = await response?.json().catch(() => null);
    throw new ApiError(
      typeof body?.code === 'string' ? body.code : 'backup_failed',
      typeof body?.message === 'string' ? body.message : 'Không thể tạo bản sao dữ liệu. Vui lòng thử lại.',
      body?.details ?? null,
      response?.status,
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^";]+)"?/i);
  const today = new Date().toISOString().slice(0, 10);
  const filename = match?.[1] || `triem-ngac-backup-${today}.db`;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
  return filename;
}
