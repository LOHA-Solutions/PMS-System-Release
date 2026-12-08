// Public build-time URLs. Keep the API origin shared with the landingpage login.
export const apiBaseUrl = (
  import.meta.env?.VITE_API_BASE_URL?.trim() ||
  (import.meta.env?.DEV ? '' : 'https://api.example.com')
)
  .trim()
  .replace(/\/+$/, '')
const landingBase = (
  import.meta.env?.VITE_LANDINGPAGE_URL?.trim() ||
  (import.meta.env?.DEV ? 'http://127.0.0.1:5174' : 'https://example.com')
).replace(/\/+$/, '')
export const landingPageUrl = (path = '/') => `${landingBase}${path}`

export function loginEntryUrl(origin, search = '') {
  const target = new URL(landingPageUrl('/id/login'), origin)
  if (target.origin === origin) return null
  const next = new URLSearchParams(search).get('next')
  if (next) target.searchParams.set('next', next)
  return target.href
}
