import { getLocale, t } from '../i18n/store.js';
import { translateApiMessage } from '../i18n/core.js';
import { apiUrl } from './urls.js';

export async function requestApi(
  path,
  { method = 'GET', body, signal, credentials = 'omit' } = {},
) {
  let response;
  try {
    response = await fetch(apiUrl(path), {
      method,
      signal,
      credentials,
      headers: {
        Accept: 'application/json',
        'Accept-Language': getLocale(),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(t('errors.serviceUnavailable'), { cause: error });
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(
      translateApiMessage(getLocale(), result?.error?.message) ||
        t('errors.serviceUnavailable'),
    );
    Object.assign(error, {
      status: response.status,
      code: result?.error?.code,
    });
    throw error;
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error(t('errors.invalidResponse'));
  }
  return result;
}
