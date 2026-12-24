import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../api/client';
import { LOCAL_USER_EMAIL, type AuthMode } from '../../api/system';
import type { components } from '../../api/types';

type Schemas = components['schemas'];
type Auth = {
  user: Schemas['UserView'] | null;
  authMode: AuthMode | null;
  loading: boolean;
  error: string;
  refresh: () => Promise<void>;
  setAuthMode: (mode: AuthMode) => void;
  login: (body: Schemas['LoginRequest']) => Promise<void>;
  register: (body: Schemas['RegisterRequest']) => Promise<void>;
  logout: () => Promise<void>;
};

const Context = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Schemas['UserView'] | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);

  const loadAccount = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError('');
    try {
      const value = await api<Schemas['UserView']>('/api/v1/auth/me');
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      setUser(value);
      setError('');
      if (value.email === LOCAL_USER_EMAIL) {
        setAuthMode('local');
      }
    } catch (reason: unknown) {
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      if (reason instanceof ApiError && reason.status === 401) {
        setUser(null);
        setError('');
        setAuthMode('multi_user');
      } else {
        setError('Không thể kiểm tra tài khoản. Vui lòng thử lại.');
      }
    } finally {
      if (mountedRef.current && reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadAccount();
    return () => {
      mountedRef.current = false;
    };
  }, [loadAccount]);

  async function authenticate(kind: 'login' | 'register', body: Schemas['LoginRequest'] | Schemas['RegisterRequest']) {
    const value = await api<Schemas['UserView']>(`/api/v1/auth/${kind}`, { method: 'POST', body: JSON.stringify(body) });
    setUser(value);
    setError('');
  }

  return (
    <Context.Provider
      value={{
        user,
        authMode,
        loading,
        error,
        refresh: loadAccount,
        setAuthMode,
        login: (body) => authenticate('login', body),
        register: (body) => authenticate('register', body),
        logout: async () => {
          await api<void>('/api/v1/auth/logout', { method: 'POST' });
          setUser(null);
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useOptionalAuth() {
  return useContext(Context);
}

export function useAuth() {
  const value = useContext(Context);
  if (!value) throw new Error('AuthProvider is required');
  return value;
}
