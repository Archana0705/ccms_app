import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import api, { getToken, setToken } from '../api/client';

const AuthContext = createContext(null);

export const ROLE_LABEL = {
  CCMS_CELL: 'Administrator (CCMS Cell)',
  DEPUTY_SECRETARY: 'Deputy Secretary',
  DEPT_ADMIN: 'Nodal Officer',
  SECTION_ASO: 'Section ASO',
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(!!getToken()); // restoring a saved session
  const [sessionExpired, setSessionExpired] = useState(false);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
  }, []);

  // Restore session from a saved token.
  useEffect(() => {
    if (!getToken()) return;
    api.get('/auth/me')
      .then((res) => setUser(res.data))
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, []);

  // Any 401 from the API ends the session.
  useEffect(() => {
    const onUnauthorized = () => {
      if (getToken()) setSessionExpired(true);
      logout();
    };
    window.addEventListener('ccms:unauthorized', onUnauthorized);
    return () => window.removeEventListener('ccms:unauthorized', onUnauthorized);
  }, [logout]);

  const login = useCallback(async (userId, otp) => {
    const res = await api.post('/auth/login', { user_id: userId, otp });
    setToken(res.data.token);
    const me = await api.get('/auth/me');
    setUser(me.data);
    setSessionExpired(false);
    return me.data;
  }, []);

  const value = { user, checking, login, logout, sessionExpired, hasRole: (...roles) => !!user && roles.includes(user.role) };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
