import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { request, type RouteInput } from './api';

type LocationFields = Pick<RouteInput, 'country' | 'region' | 'city'>;
type Kind = keyof LocationFields;
type Suggestion = LocationFields & { id: string; name: string };
const labels: Record<Kind, string> = { country: 'Страна', region: 'Регион', city: 'Населённый пункт' };

export default function LocationPicker({ value, onChange }: { value: LocationFields; onChange: (value: Partial<LocationFields>) => void }) {
  const id = useId();
  const [active, setActive] = useState<Kind | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [highlighted, setHighlighted] = useState(-1);
  const [message, setMessage] = useState('');
  const query = active ? value[active].trim() : '';

  useEffect(() => {
    setSuggestions([]); setHighlighted(-1);
    if (!active || query.length < 2) { setMessage('Введите хотя бы два символа.'); return; }
    setMessage('Поиск…');
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({ kind: active, q: query });
      if (active !== 'country' && value.country) params.set('country', value.country);
      if (active === 'city' && value.region) params.set('region', value.region);
      try {
        const found = await request<Suggestion[]>(`/locations?${params}`, 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setSuggestions(found);
        setMessage(found.length ? '' : 'Совпадений нет. Уточните название или введите вручную.');
      } catch {
        if (!controller.signal.aborted) setMessage('Поиск временно недоступен. Можно заполнить вручную.');
      }
    }, 550);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, query, value.country, value.region]);

  function type(kind: Kind, text: string) {
    setActive(kind); setSuggestions([]); setHighlighted(-1);
    if (kind === 'country') onChange({ country: text, region: '', city: '' });
    else if (kind === 'region') onChange({ region: text, city: '' });
    else onChange({ city: text });
  }

  function choose(kind: Kind, suggestion: Suggestion) {
    if (kind === 'country') onChange({ country: suggestion.country, region: '', city: '' });
    else if (kind === 'region') onChange({ country: suggestion.country, region: suggestion.region, city: '' });
    else onChange({ country: suggestion.country, region: suggestion.region, city: suggestion.city });
    setActive(null); setSuggestions([]); setHighlighted(-1);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>, kind: Kind) {
    if (event.key === 'Escape') { setActive(null); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (active !== kind) { setActive(kind); return; }
      setHighlighted(index => Math.max(0, Math.min(suggestions.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
    }
    if (event.key === 'Enter' && active === kind) {
      event.preventDefault();
      if (suggestions[highlighted]) choose(kind, suggestions[highlighted]);
      else setActive(null);
    }
  }

  return <div className="location-editor" aria-label="География маршрута">
    {(Object.keys(labels) as Kind[]).map(kind => <div className={`location-field location-${kind}`} key={kind}>
      <label htmlFor={`${id}-${kind}`}>{labels[kind]}</label>
      <input id={`${id}-${kind}`} role="combobox" aria-autocomplete="list" aria-expanded={active === kind}
        aria-controls={active === kind ? `${id}-options` : undefined} aria-activedescendant={active === kind && highlighted >= 0 && suggestions[highlighted] ? `${id}-option-${highlighted}` : undefined}
        autoComplete="off" value={value[kind]} maxLength={120} placeholder={kind === 'city' ? 'Город, посёлок, деревня' : `Введите название`}
        onFocus={() => setActive(kind)} onBlur={() => setActive(current => current === kind ? null : current)}
        onChange={event => type(kind, event.target.value)} onKeyDown={event => handleKey(event, kind)}/>
      {active === kind && <div className="location-dropdown">
        {message && <p className="hint" role="status">{message}</p>}
        <div id={`${id}-options`} role="listbox" aria-label={`Варианты: ${labels[kind]}`}>
          {suggestions.map((item, index) => <div id={`${id}-option-${index}`} role="option" aria-selected={highlighted === index} key={`${item.id}-${index}`} className={highlighted === index ? 'location-option active' : 'location-option'}
            onPointerDown={event => event.preventDefault()} onClick={() => choose(kind, item)}>
            <strong>{item.name}</strong><small>{(kind === 'city' ? [item.region, item.country] : kind === 'region' ? [item.country] : []).filter(Boolean).join(' · ')}</small>
          </div>)}
        </div>
      </div>}
    </div>)}
    <small className="hint location-attribution">Поиск Photon · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></small>
  </div>;
}
