import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api from '../services/api';

const AuthContext = createContext(null);
const TOKEN_KEY = 'krikbuzz_token';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) {
      setLoading(false);
      return;
    }
    api.get('/api/auth/me')
      .then(({ data }) => setUser(data.user))
      .catch(() => {
        sessionStorage.removeItem(TOKEN_KEY);
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const acceptAuthentication = useCallback(({ token, user: authenticatedUser }) => {
    sessionStorage.setItem(TOKEN_KEY, token);
    setUser(authenticatedUser);
    return authenticatedUser;
  }, []);

  const login = useCallback(async (credentials) => {
    const { data } = await api.post('/api/auth/login', credentials);
    return acceptAuthentication(data);
  }, [acceptAuthentication]);

  const signup = useCallback(async (details) => {
    const { data } = await api.post('/api/auth/signup', details);
    return acceptAuthentication(data);
  }, [acceptAuthentication]);

  const logout = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, loading, login, signup, logout }), [
    user, loading, login, signup, logout
  ]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
