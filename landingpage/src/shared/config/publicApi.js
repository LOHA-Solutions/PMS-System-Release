import { getIntlLocale } from '../i18n/store.js';
import { requestApi } from './apiClient.js';

export async function loadPublicPlans(signal) {
  return requestApi('/api/public/plans', { signal });
}

export async function sendPublicContact(body) {
  return requestApi('/api/public/contact', {
    method: 'POST',
    body,
  });
}

export function money(value, currency = 'VND') {
  const match = String(value ?? 0).match(/^(-?)(\d+)(?:\.(\d{0,4}))?$/);
  if (!match)
    return (
      Number(value).toLocaleString(getIntlLocale(), {
        minimumFractionDigits: currency === 'VND' ? 0 : 2,
        maximumFractionDigits: 4,
      }) +
      ' ' +
      (currency === 'VND' ? '₫' : currency)
    );
  const fraction = (match[3] || '')
    .replace(/0+$/, '')
    .padEnd(currency === 'VND' ? 0 : 2, '0');
  const separator = new Intl.NumberFormat(getIntlLocale())
    .formatToParts(1.1)
    .find((part) => part.type === 'decimal').value;
  return (
    match[1] +
    BigInt(match[2]).toLocaleString(getIntlLocale()) +
    (fraction ? separator + fraction : '') +
    ' ' +
    (currency === 'VND' ? '₫' : currency)
  );
}
