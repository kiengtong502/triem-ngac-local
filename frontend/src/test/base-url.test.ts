import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiUrl, getApiBase, normalizeApiBase } from '../api/baseUrl';
import { api } from '../api/client';
import { attemptImageUrl, ownerImageUrl } from '../components/QuestionImages';

describe('api baseUrl helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('normalizes empty and trailing-slash API bases', () => {
    expect(normalizeApiBase(undefined)).toBe('');
    expect(normalizeApiBase('')).toBe('');
    expect(normalizeApiBase('   ')).toBe('');
    expect(normalizeApiBase('http://127.0.0.1:8100/')).toBe('http://127.0.0.1:8100');
    expect(normalizeApiBase(' https://api.triemngac.vn/// ')).toBe('https://api.triemngac.vn');
  });

  it('keeps same-origin relative paths when VITE_API_BASE is unset', () => {
    vi.stubEnv('VITE_API_BASE', '');
    expect(getApiBase()).toBe('');
    expect(apiUrl('/api/v1/health')).toBe('/api/v1/health');
    expect(apiUrl('api/v1/health')).toBe('/api/v1/health');
    expect(ownerImageUrl('img-1')).toBe('/api/v1/images/img-1');
    expect(attemptImageUrl('att-1', 'item-2')('img-3')).toBe(
      '/api/v1/attempts/att-1/items/item-2/images/img-3',
    );
  });

  it('prefixes API and image URLs when VITE_API_BASE is set', async () => {
    vi.stubEnv('VITE_API_BASE', 'https://api.example.com///');
    expect(getApiBase()).toBe('https://api.example.com');
    expect(apiUrl('/api/v1/health')).toBe('https://api.example.com/api/v1/health');
    expect(apiUrl('https://other.example.com/x')).toBe('https://other.example.com/x');
    expect(ownerImageUrl('img-1')).toBe('https://api.example.com/api/v1/images/img-1');
    expect(attemptImageUrl('att-1', 'item-2')('img-3')).toBe(
      'https://api.example.com/api/v1/attempts/att-1/items/item-2/images/img-3',
    );

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', database: 'ok' }), { status: 200 }),
    );
    await api('/api/v1/health');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/health',
      expect.objectContaining({ credentials: 'include' }),
    );
  });
});
