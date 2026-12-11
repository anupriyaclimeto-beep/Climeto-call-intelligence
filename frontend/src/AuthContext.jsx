import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4200';
const TOKEN_KEY = 'climeto_auth_token';

const AuthContext = createContext({
  user: null,
  token: '',
  loading: true,
  isManager: false,
  login: async () => {},
  logout: () => {},
});

// Patch global fetch once so all API calls to API_BASE automatically carry the Bearer token
let fetchPatched = false;
function installAuthFetchInterceptor() {
  if (fetchPatched || typeof window === 'undefined' || !window.fetch) return;
  fetchPatched = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const token = localStorage.getItem(TOKEN_KEY) || '';
    if (token && (url.startsWith(API_BASE) || url.includes('/api/'))) {
      const headers = new Headers(init.headers || (typeof input !== 'string' ? input.headers : undefined) || {});
      if (!headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      return originalFetch(input, { ...init, headers });
    }
    return originalFetch(input, init);
  };
}

installAuthFetchInterceptor();

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  });
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const logout = useCallback(() => {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      // ignore
    }
    setToken('');
    setUser(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function verify() {
      if (!token) {
        setUser(null);
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        const res = await fetch(`${API_BASE}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          if (!cancelled) logout();
          return;
        }
        const json = await res.json();
        if (!cancelled) {
          setUser(json.data?.user || null);
        }
      } catch {
        if (!cancelled) logout();
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    verify();
    return () => {
      cancelled = true;
    };
  }, [token, logout]);

  const login = useCallback(async (email, password) => {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(json.message || 'Sign in failed');
    }
    const nextToken = json.data?.token || '';
    const nextUser = json.data?.user || null;
    try {
      localStorage.setItem(TOKEN_KEY, nextToken);
    } catch {
      // ignore
    }
    setToken(nextToken);
    setUser(nextUser);
    return nextUser;
  }, []);

  const isManager = useMemo(() => {
    const r = String(user?.role || '').toLowerCase();
    return r === 'admin' || r === 'manager';
  }, [user]);

  const value = useMemo(
    () => ({ user, token, loading, isManager, login, logout }),
    [user, token, loading, isManager, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

