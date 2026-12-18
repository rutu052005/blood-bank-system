import React, { createContext, useContext, useState, useEffect } from 'react';
import { User } from '../types/index.js';
import { api, getToken, removeToken, setToken } from '../services/api.js';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (credentials: { email: string; password: string }) => Promise<void>;
  register: (userData: { name: string; email: string; hospital_id?: string; role?: string; password?: string }) => Promise<void>;
  logout: () => void;
  hasRole: (...roles: string[]) => boolean;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: false,
  login: async () => {},
  register: async () => {},
  logout: () => {},
  hasRole: () => false,
});

function readCachedUser(): User | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = getToken();
    const raw = localStorage.getItem('demo_user');
    if (token && raw) {
      return JSON.parse(raw) as User;
    }
  } catch {}
  return null;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => readCachedUser());
  const [loading, setLoading] = useState<boolean>(() => Boolean(getToken() && !readCachedUser()));

  useEffect(() => {
    const token = getToken();
    if (token && !user) {
      api.getMe()
        .then(userData => setUser(userData))
        .catch(() => removeToken())
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const login = async (credentials: { email: string; password: string }) => {
    const res = await api.login(credentials);
    setToken(res.token);
    setUser(res.user);
  };

  const register = async (userData: { name: string; email: string; hospital_id?: string; role?: string; password?: string }) => {
    const res = await api.register(userData);
    setToken(res.token);
    setUser(res.user);
  };

  const logout = () => {
    removeToken();
    if (typeof window !== 'undefined') {
      localStorage.removeItem('demo_user');
    }
    setUser(null);
  };

  const hasRole = (...roles: string[]) => {
    if (!user) return false;
    return roles.includes(user.role);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, hasRole }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
