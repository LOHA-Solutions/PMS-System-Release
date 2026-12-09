// Public build-time URLs. Production uses separate marketing, API and PMS origins.
export const apiBaseUrl = (
  import.meta.env?.VITE_API_BASE_URL?.trim() ||
  (import.meta.env?.DEV ? '' : 'https://api.example.com')
)
  .trim()
  .replace(/\/+$/, '');
export const apiUrl = (path) => `${apiBaseUrl}${path}`;

const pmsBase = (
  import.meta.env?.VITE_PMS_URL?.trim() ||
  (import.meta.env?.DEV ? 'http://127.0.0.1:5173' : 'https://id.lohapms.com')
)
  .trim()
  .replace(/\/+$/, '');
export const pmsUrl = (path = '/id') => `${pmsBase}${path}`;
