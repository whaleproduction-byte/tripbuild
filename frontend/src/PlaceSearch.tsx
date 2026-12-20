import { useState } from 'react';
import { request, type Waypoint } from './api';

type Place = { id: string | number; name: string; address: string; latitude: number; longitude: number };

export default function PlaceSearch({ points, onSelect }: { points: Waypoint[]; onSelect: (point: Waypoint) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  async function search() {
    if (loading || query.trim().length < 2) return;
    setLoading(true); setMessage(''); setResults([]);
    const params = new URLSearchParams({ q: query.trim() });
    const focus = points.at(-1);
    if (focus && Number.isFinite(focus.latitude) && Number.isFinite(focus.longitude) && Math.abs(focus.latitude) <= 90 && Math.abs(focus.longitude) <= 180) {
      params.set('latitude', String(focus.latitude)); params.set('longitude', String(focus.longitude));
    }
    try {
      const found = await request<Place[]>('/places?' + params.toString());
      setResults(found);
      if (!found.length) setMessage('Ничего не найдено. Уточните название или город.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Поиск недоступен.'); }
    finally { setLoading(false); }
  }
  return <section className="place-search" aria-label="Поиск мест">
    <label>Найти место по названию<input value={query} maxLength={150} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void search(); } }} placeholder="Кафе, музей, достопримечательность" /></label>
    <button className="secondary wide" type="button" disabled={loading || query.trim().length < 2} onClick={() => void search()}>{loading ? 'Поиск…' : 'Найти место'}</button>
    {message && <p role="status" className="hint">{message}</p>}
    {results.length > 0 && <ul className="place-results">{results.map(place => <li key={place.id}>
      <div><strong>{place.name}</strong><p>{place.address}</p></div>
      <button className="secondary" type="button" onClick={() => { onSelect({ name: place.name, note: place.address, latitude: place.latitude, longitude: place.longitude }); setResults([]); setMessage('Остановка добавлена.'); }}>＋ Добавить</button>
    </li>)}</ul>}
    <p className="hint">Поиск Photon · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></p>
  </section>;
}
