import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
type Schemas = components['schemas'];
type Auth = {
  user: Schemas['UserView'] | null;
  loading: boolean;
  error: string;
  login: (body: Schemas['LoginRequest']) => Promise<void>;
  register: (body: Schemas['RegisterRequest']) => Promise<void>;
  logout: () => Promise<void>;
};
const Context = createContext<Auth | null>(null);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Schemas['UserView'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<Schemas['UserView']>('/api/v1/auth/me').then(value => { if (active) setUser(value); }).catch((reason: unknown) => {
      if (active && !(reason instanceof ApiError && reason.status === 401)) setError('Không thể kiểm tra tài khoản. Vui lòng tải lại trang.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  async function authenticate(kind: 'login' | 'register', body: Schemas['LoginRequest'] | Schemas['RegisterRequest']) {
    const value = await api<Schemas['UserView']>(`/api/v1/auth/${kind}`, { method: 'POST', body: JSON.stringify(body) });
    setUser(value);
    setError('');
  }
  return <Context.Provider value={{ user, loading, error, login: body => authenticate('login', body), register: body => authenticate('register', body), logout: async () => { await api<void>('/api/v1/auth/logout', { method: 'POST' }); setUser(null); } }}>{children}</Context.Provider>;
}
export function useAuth() {
  const value = useContext(Context);
  if (!value) throw new Error('AuthProvider is required');
  return value;
}
