import axios from 'axios';

const baseURL = import.meta.env.MODE === 'production'
  ? window.location.origin
  : import.meta.env.VITE_API_URL || 'http://localhost:5000';

const api = axios.create({
  baseURL,
  headers: { 'Content-Type': 'application/json' },
  timeout: 10000
});

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('krikbuzz_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

export function getApiError(error) {
  return error.response?.data?.error?.message || 'Something went wrong. Please try again.';
}

export default api;
