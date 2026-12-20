import type { Route, Waypoint } from './api';

export const tags: Record<string, string> = {
  gastronomy: 'Гастротуры', alcohol: 'С алкоголем', alcohol_free: 'Без алкоголя',
  nightlife: 'Клубы и ночная жизнь', hiking: 'Походы', sports: 'Спорт', family: 'С семьёй',
  culture: 'Культура', nature: 'Природа', history: 'История', architecture: 'Архитектура',
  museums: 'Музеи', shopping: 'Шопинг', photography: 'Фотография',
};
export const rates = { RUB: 1, EUR: 100, USD: 90 };
export type Currency = keyof typeof rates;
export function budgetLabel(budget: number | null, currency: Currency) {
  if (budget === null || budget === undefined) return 'Бюджет не указан';
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency, maximumFractionDigits: 0 }).format(budget / rates[currency]);
}
export function distanceBetween(a: Pick<Waypoint, 'latitude' | 'longitude'>, b: Pick<Waypoint, 'latitude' | 'longitude'>) {
  const radians = (value: number) => value * Math.PI / 180;
  const x = Math.sin(radians(b.latitude - a.latitude) / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(radians(b.longitude - a.longitude) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, x)));
}
type Preferences = { categories: Record<string, number>; queries: string[] };
const preferenceKey = 'tripbuild-preferences';
export function loadPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null');
    if (saved && saved.categories && typeof saved.categories === 'object' && !Array.isArray(saved.categories) &&
      Object.values(saved.categories).every(value => typeof value === 'number' && Number.isFinite(value)) &&
      Array.isArray(saved.queries) && saved.queries.every((query: unknown) => typeof query === 'string')) return saved;
  } catch { /* Local storage is optional. */ }
  return { categories: {}, queries: [] };
}
export function remember(category?: string, query?: string) {
  const previous = loadPreferences();
  if (category && category !== 'all') previous.categories[category] = Math.min(20, (previous.categories[category] ?? 0) + 1);
  if (query?.trim()) previous.queries = [...new Set([query.trim().toLowerCase(), ...previous.queries])].slice(0, 10);
  try { localStorage.setItem(preferenceKey, JSON.stringify(previous)); } catch { /* Local storage is optional. */ }
  return previous;
}
export function searchable(route: Route) {
  return [route.title, route.description, route.city, route.region, route.country, ...(route.tags ?? []).map(tag => tags[tag] ?? tag)].join(' ').toLowerCase();
}
export function recommendation(route: Route, preferences: Preferences, location?: { latitude: number; longitude: number }) {
  const prior = preferences.categories[route.category] ?? 0;
  const terms = preferences.queries.filter(value => searchable(route).includes(value)).length;
  const nearby = location && route.waypoints[0] ? 5 / (1 + distanceBetween(location, route.waypoints[0]) / 50) : 0;
  return prior * 3 + terms * 4 + nearby + (route.rating ?? 0) + Math.log1p(route.popularity ?? 0);
}
