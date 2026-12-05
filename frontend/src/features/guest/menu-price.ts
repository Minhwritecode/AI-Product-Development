import type { GuestLanguage } from './GuestChrome';

const currencies = new Map<string, Intl.NumberFormat>();

export function formatMenuPrice(price: number | string, currency: string, language: GuestLanguage) {
  const key = `${language}:${currency}`;
  let formatter = currencies.get(key);

  if (!formatter) {
    formatter = new Intl.NumberFormat(language, { style: 'currency', currency });
    currencies.set(key, formatter);
  }

  return formatter.format(Number(price));
}
