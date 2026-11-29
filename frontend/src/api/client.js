// Central Axios instance. Base URL comes from VITE_API_BASE_URL (default /api).
import axios from 'axios';

const TOKEN_KEY = 'ccms_token';

export function getToken() {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable (private mode) - session lasts until reload */
  }
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  timeout: 30000,
});

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// A 401 on any call except login means the session ended: tell the AuthContext.
api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401 && !err.config?.url?.includes('/auth/login')) {
      window.dispatchEvent(new Event('ccms:unauthorized'));
    }
    return Promise.reject(err);
  },
);

// Human-readable message for any API error (server message when it sent one).
export function errorMessage(err) {
  if (err?.response?.data?.error) return err.response.data.error;
  if (err?.code === 'ECONNABORTED') return 'The request took too long. Please try again.';
  if (err?.response) return `Request failed (HTTP ${err.response.status}).`;
  return 'Cannot reach the CCMS server. Check that the backend is running.';
}

export default api;
