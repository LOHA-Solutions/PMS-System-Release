import { requestApi } from './apiClient.js';
import { t } from '../i18n/store.js';

function sessionUser(session) {
  if (!session?.user?.id || !session.csrfToken) {
    throw new Error(t('errors.invalidResponse'));
  }
  return session.user;
}

export async function loadSession(signal) {
  try {
    return sessionUser(
      await requestApi('/api/auth/session', { credentials: 'include', signal }),
    );
  } catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
}

export async function login(email, password, remember = false) {
  return sessionUser(
    await requestApi('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      body: { email, password, remember },
    }),
  );
}
