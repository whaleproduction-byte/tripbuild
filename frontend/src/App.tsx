import { useState, useEffect, type FormEvent } from 'react';
import Map from './Map';
import { currentSeason, seasonLogo, SeasonalIntro } from './SeasonalIntro';
import TourChat from './TourChat';
import { AuthDialog, Profile, Icon } from './Account';
import PlaceSearch from './PlaceSearch';
import { tags, rates, budgetLabel, distanceBetween, searchable, recommendation, loadPreferences, remember, type Currency } from './discovery';
import { request, type Category, type Route, type RouteInput, type Waypoint, type User } from './api';

const categories: Record<Category, string> = { city: 'Город', hiking: 'Поход', road: 'Автопутешествие' };
const emptyRoute = (): RouteInput => ({ title: '', description: '', category: 'city', waypoints: [], country: '', region: '', city: '', budget_rub: null, tags: [] });
type Theme = 'all' | 'long' | 'sea' | 'budget' | 'hot';
const themes: Record<Theme, string> = { all: 'Все маршруты', long: 'Дальние поездки', sea: 'На море', budget: 'Самые дешёвые', hot: 'Горящие маршруты' };

type Editor = { id?: number; data: RouteInput; status: 'draft' | 'published' };

function distance(points: Waypoint[]) {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const radians = (value: number) => value * Math.PI / 180;
    const x = Math.sin(radians(b.latitude - a.latitude) / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(radians(b.longitude - a.longitude) / 2) ** 2;
    length += 12742 * Math.asin(Math.sqrt(Math.min(1, x)));
  }
  return length.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
}

function matchesTheme(route: Route, theme: Theme) {
  switch (theme) {
    case 'long': return route.waypoints.slice(1).reduce((total, point, index) => total + distanceBetween(route.waypoints[index], point), 0) >= 50;
    case 'sea': return /море|морской|пляж|побережье|сочи|анапа|ялта|геленджик/i.test(searchable(route));
    case 'budget': return route.budget_rub !== null;
    case 'hot': return false;
    default: return true;
  }
}

function scrollSection(button: HTMLButtonElement, direction: number) {
  const list = button.closest('.discovery-section')?.querySelector('.discovery-list');
  if (list) list.scrollBy({ left: direction * list.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

function RoutePhoto({ route }: { route: Route }) {
  const image = route.category === 'hiking' ? 'hiking' : route.city === 'Париж' ? 'paris' : route.city === 'Казань' ? 'kazan' : route.tags.includes('nightlife') ? 'evening' : route.tags.includes('family') ? 'family' : 'city';
  return <img className="card-photo" src={`/images/${image}.jpg`} alt="Иллюстрация к маршруту" onError={event => { if (!event.currentTarget.src.endsWith('/images/evening.jpg')) event.currentTarget.src = '/images/evening.jpg'; else event.currentTarget.style.visibility = 'hidden'; }} />;
}

export default function App() {
  const [season] = useState(currentSeason);
  const [user, setUser] = useState<User | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [catalog, setCatalog] = useState<Route[]>([]);
  const [mine, setMine] = useState<Route[]>([]);
  const [savedRoutes, setSavedRoutes] = useState<Route[]>([]);
  const [tab, setTab] = useState<'catalog' | 'mine' | 'saved'>('catalog');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [theme, setTheme] = useState<Theme>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mobileMap, setMobileMap] = useState(false);
  const [collectionFilter, setCollectionFilter] = useState('all');
  const [mobileDetails, setMobileDetails] = useState(false);
  const [buildSignal, setBuildSignal] = useState(0);
  const [sort, setSort] = useState<'recommended' | 'rating' | 'popular' | 'nearby'>('recommended');
  const [preferences, setPreferences] = useState(loadPreferences);
  const [currency, setCurrency] = useState<Currency>('RUB');
  const [budget, setBudget] = useState('');
  const [country, setCountry] = useState('');
  const [region, setRegion] = useState('');
  const [city, setCity] = useState('');
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [location, setLocation] = useState<{ latitude: number; longitude: number }>();
  const [geoMessage, setGeoMessage] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterRoutes = tab === 'catalog' ? catalog : tab === 'saved' ? savedRoutes : mine;

  const routes = filterRoutes.filter(route =>
    (tab !== 'catalog' || matchesTheme(route, theme)) &&
    (collectionFilter === 'all' || (collectionFilter === 'planned' && !!route.planned_date) || (collectionFilter === 'favorite' && !route.planned_date) || route.status === collectionFilter) &&
    (category === 'all' || route.category === category) && searchable(route).includes(search.trim().toLowerCase()) &&
    (!country || route.country === country) && (!region || route.region === region) && (!city || route.city === city) &&
    (!budget || (route.budget_rub !== null && route.budget_rub <= Number(budget) * rates[currency])) &&
    tagFilter.every(tag => route.tags?.includes(tag)));
  if (tab === 'catalog') {
    routes.sort((a, b) => sort === 'rating' ? (b.rating ?? 0) - (a.rating ?? 0) || (b.rating_count ?? 0) - (a.rating_count ?? 0) :
      sort === 'popular' ? (b.popularity ?? 0) - (a.popularity ?? 0) :
      sort === 'nearby' && location ? (a.waypoints[0] ? distanceBetween(location, a.waypoints[0]) : Infinity) - (b.waypoints[0] ? distanceBetween(location, b.waypoints[0]) : Infinity) :
      recommendation(b, preferences, location) - recommendation(a, preferences, location));
  }
  if (tab === 'catalog' && theme === 'budget') routes.sort((a, b) => (a.budget_rub ?? Infinity) - (b.budget_rub ?? Infinity));
  const selected = mobileDetails ? filterRoutes.find(route => route.id === selectedId) : routes.find(route => route.id === selectedId) ?? routes[0];
  const points = editor?.data.waypoints ?? selected?.waypoints ?? [];

  async function refresh(account = user) {
    const [published, personal, saved] = await Promise.all([request<Route[]>('/routes?limit=100'), account ? request<Route[]>(account.role === 'admin' ? '/admin/routes?limit=100' : '/me/routes?limit=100') : Promise.resolve([]), account ? request<Route[]>('/me/saved') : Promise.resolve([])]);
    setCatalog(published);
    setMine(personal);
    setSavedRoutes(saved);
  }
  async function load() {
    setLoading(true);
    setError('');
    try { const account = await request<User | null>('/auth/me'); setUser(account); await refresh(account); } catch { setError('Не удалось загрузить маршруты. Проверьте запуск сервера.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { document.querySelector<HTMLLinkElement>('link[rel=icon]')?.setAttribute('href', seasonLogo(season)); }, [season]);
  useEffect(() => {
    function closePicker(event: PointerEvent) {
      const picker = document.querySelector<HTMLDetailsElement>('.city-picker[open]');
      if (picker && event.target instanceof Node && !picker.contains(event.target)) picker.open = false;
    }
    function onEscape(event: KeyboardEvent) {
      const picker = document.querySelector<HTMLDetailsElement>('.city-picker[open]');
      if (event.key === 'Escape' && picker) { picker.open = false; picker.querySelector('summary')?.focus(); }
    }
    document.addEventListener('pointerdown', closePicker);
    document.addEventListener('keydown', onEscape);
    return () => { document.removeEventListener('pointerdown', closePicker); document.removeEventListener('keydown', onEscape); };
  }, []);

  function resetFilters() {
    setTheme('all'); setCategory('all'); setSearch(''); setCountry(''); setRegion(''); setCity(''); setBudget(''); setTagFilter([]);
  }
  function navigate(next: 'catalog' | 'mine' | 'saved') {
    if (next !== 'catalog' && !user) { setAuthOpen(true); return; }
    setProfileOpen(false); setNotificationsOpen(false);
    setTab(next); setEditor(null); setSelectedId(null); setCategory('all'); setSearch(''); setError(''); setNotice('');
    resetFilters(); setCollectionFilter('all'); setMobileDetails(false); setMobileMap(false);
  }
  function startEdit(route?: Route) {
    if (!user) { setAuthOpen(true); return; }
    setProfileOpen(false);
    setNotificationsOpen(false);
    setEditor(route ? { id: route.id, data: { title: route.title, description: route.description, category: route.category, waypoints: route.waypoints.map(point => ({ ...point })), country: route.country ?? '', region: route.region ?? '', city: route.city ?? '', budget_rub: route.budget_rub ?? null, tags: route.tags ?? [] }, status: route.status } : { data: emptyRoute(), status: 'draft' });
    setError(''); setNotice(''); setMobileMap(false);
  }
  function changeData(data: Partial<RouteInput>) {
    setEditor(old => old ? { ...old, data: { ...old.data, ...data } } : old);
  }
  function updatePoint(index: number, patch: Partial<Waypoint>) {
    setEditor(old => old ? { ...old, data: { ...old.data, waypoints: old.data.waypoints.map((point, i) => i === index ? { ...point, ...patch } : point) } } : old);
  }
  function addPoint(latitude = 56.838, longitude = 60.605) {
    setEditor(old => old ? { ...old, data: { ...old.data, waypoints: [...old.data.waypoints, { name: 'Точка ' + (old.data.waypoints.length + 1), latitude: Math.round(latitude * 1e6) / 1e6, longitude: Math.round(longitude * 1e6) / 1e6, note: '' }] } } : old);
  }
  function movePoint(index: number, delta: number) {
    if (!editor) return;
    const waypoints = [...editor.data.waypoints];
    [waypoints[index], waypoints[index + delta]] = [waypoints[index + delta], waypoints[index]];
    changeData({ waypoints });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || busy) return;
    setError('');
    const { data, id, status } = editor;
    if (!data.title.trim() || !data.waypoints.length || data.waypoints.some(p => !p.name.trim() || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude) || Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180)) {
      setError('Введите название маршрута и хотя бы одну точку с корректными координатами.');
      return;
    }
    setBusy(true);
    try {
      const saved = id ? await request<Route>('/routes/' + id, 'PATCH', { ...data, status }) : await request<Route>('/routes', 'POST', data);
      setTab('mine'); resetFilters(); setCollectionFilter('all'); setSelectedId(saved.id); setEditor(null); setMobileDetails(true);
      setNotice('Маршрут сохранён.'); await refresh();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function action(route: Route, type: 'copy' | 'publish') {
    if (!user) { setAuthOpen(true); return; }
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = type === 'copy' ? await request<Route>('/routes/' + route.id + '/copy', 'POST') : await request<Route>('/routes/' + route.id, 'PATCH', { status: 'published' });
      setTab('mine'); resetFilters(); setCollectionFilter('all'); setSelectedId(saved.id); setMobileDetails(true);
      setNotice(type === 'copy' ? 'Копия сохранена в ваших маршрутах.' : 'Маршрут опубликован в каталоге.');
      await refresh();
      if (type === 'copy') startEdit(saved);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  function chooseRoute(route: Route) {
    setSelectedId(route.id); setNotice(''); setMobileDetails(true); setMobileMap(false);
    if (tab === 'catalog') {
      setPreferences(remember(route.category, search));
      void request<Route>('/routes/' + route.id + '/view', 'POST').then(updated => {
        const replace = (items: Route[]) => items.map(item => item.id === updated.id ? { ...item, popularity: updated.popularity } : item);
        setCatalog(replace); setMine(replace); setSavedRoutes(replace);
      }).catch(() => undefined);
    }
  }
  async function removeRoute(route: Route) {
    if (busy || !user || (user.id !== route.owner_id && user.role !== 'admin')) return;
    if (!window.confirm(`Удалить маршрут «${route.title}»?`)) return;
    setBusy(true); setError('');
    try { await request(`/routes/${route.id}`, 'DELETE'); setMobileDetails(false); setSelectedId(null); await refresh(); setNotice('Маршрут удалён.'); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  function locate() {
    if (!navigator.geolocation) { setGeoMessage('Геолокация недоступна на этом устройстве.'); return; }
    setGeoMessage('Определяем местоположение…');
    navigator.geolocation.getCurrentPosition(position => {
      setLocation({ latitude: position.coords.latitude, longitude: position.coords.longitude }); setSort('nearby'); setGeoMessage('Показываем маршруты рядом с вами.');
    }, () => setGeoMessage('Местоположение недоступно. Разрешите геолокацию или выберите другой порядок.'), { timeout: 10000 });
  }
  async function saveFavorite(route: Route, saved: boolean, plannedDate = route.planned_date ?? null) {
    if (!user) { setAuthOpen(true); return; }
    if (busy) return;
    setBusy(true); setError('');
    try { await request('/routes/' + route.id + '/saved', 'PUT', { saved, planned_date: saved ? plannedDate : null }); await refresh(); if (!saved && tab === 'saved' && selectedId === route.id) { setMobileDetails(false); setSelectedId(null); } setNotice(saved ? 'Сохранено в ваших планах.' : 'Удалено из сохранённых.'); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function rate(route: Route, value: number) {
    if (!user) { setAuthOpen(true); return; }
    if (busy) return;
    setBusy(true); setError('');
    try { await request('/routes/' + route.id + '/rating', 'POST', { value }); await refresh(); setNotice('Оценка сохранена.'); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  const isDetail = !editor && mobileDetails && !!selected;
  const isCollection = !editor && !isDetail && tab !== 'catalog';
  const isCatalog = !editor && !isDetail && !isCollection;
  const showDiscoverSections = isCatalog && !mobileMap && theme === 'all' && category === 'all' && !search.trim() && !city && !region && !country && !budget && !tagFilter.length && sort === 'recommended';
  const sections = showDiscoverSections ? [
    { id: 'recommended', title: 'Рекомендации для вас', items: routes },
    { id: 'long', title: themes.long, items: routes.filter(route => matchesTheme(route, 'long')) },
    { id: 'sea', title: themes.sea, items: routes.filter(route => matchesTheme(route, 'sea')) },
    { id: 'budget', title: themes.budget, items: routes.filter(route => matchesTheme(route, 'budget')).sort((a,b) => (a.budget_rub ?? Infinity) - (b.budget_rub ?? Infinity)).slice(0, 8) },
    { id: 'hot', title: themes.hot, items: [] as Route[] },
  ] : [{ id: 'results', title: '', items: routes }];
  const options = tab === 'saved' ? [
    { value: 'all', title: 'Все', count: savedRoutes.length },
    { value: 'planned', title: 'Запланированные', count: savedRoutes.filter(route => route.planned_date).length },
    { value: 'favorite', title: 'Избранное', count: savedRoutes.filter(route => !route.planned_date).length },
  ] : [
    { value: 'all', title: 'Все', count: mine.length },
    { value: 'published', title: 'Опубликованные', count: mine.filter(route => route.status === 'published').length },
    { value: 'draft', title: 'Черновики', count: mine.filter(route => route.status === 'draft').length },
  ];
  function backToList() { setMobileDetails(false); setMobileMap(false); setNotice(''); }
  return <>
    <SeasonalIntro season={season}/><header className="topbar adventure-nav">
      <a className="brand" href="/" aria-label="TripBuild, главная"><img className="brand-logo" src={seasonLogo(season)} alt=""/><span className="brand-wordmark">TripBuild</span></a>
      <nav aria-label="Основная навигация">
        <button className={tab === 'catalog' && !editor && !profileOpen ? 'nav-active' : ''} onClick={() => navigate('catalog')}><Icon name="home"/>Исследовать</button>
        <button className={tab === 'saved' && !editor && !profileOpen ? 'nav-active' : ''} onClick={() => navigate('saved')}><Icon name="bookmark"/>Сохранённые</button>
        <button className={`create-nav ${editor && !profileOpen ? 'nav-active' : ''}`} onClick={() => startEdit()}><Icon name="plus"/>Создать</button>
        <button className={tab === 'mine' && !editor && !profileOpen ? 'nav-active' : ''} onClick={() => navigate('mine')}><Icon name="users"/>{user?.role === 'admin' ? 'Управление' : 'Мои маршруты'}</button>
      </nav>
      <div className="header-actions"><button className="icon-button" aria-label="Уведомления" aria-expanded={notificationsOpen} onClick={() => user ? setNotificationsOpen(value => !value) : setAuthOpen(true)}><Icon name="bell"/></button><button className="account-button avatar" aria-label={user ? "Личный кабинет" : "Войти или зарегистрироваться"} onClick={() => { setNotificationsOpen(false); if (user) setProfileOpen(value => !value); else setAuthOpen(true); }}><Icon name="user"/></button></div>
    </header>
    {notificationsOpen && user && <aside className="notification-panel"><h3>Запланированные поездки</h3>{savedRoutes.filter(route => route.planned_date && route.planned_date >= new Date().toISOString().slice(0, 10)).map(route => <p key={route.id}>{route.title} · {route.planned_date}</p>)}{!savedRoutes.some(route => route.planned_date && route.planned_date >= new Date().toISOString().slice(0, 10)) && <p>Пока нет предстоящих поездок.</p>}</aside>}
    <main>{profileOpen && user ? <Profile key={user.id} user={user} mine={mine} saved={savedRoutes} onUpdate={account => { setUser(account); void refresh(account).catch(reason => setError((reason as Error).message)); }} onNavigate={navigate} onLogout={async () => { await request('/auth/logout', 'POST'); setUser(null); setProfileOpen(false); setNotificationsOpen(false); navigate('catalog'); await refresh(null); }} /> : <>
      {!isDetail && !isCatalog && <div className="masthead"><div><h1>{editor ? editor.id ? 'Редактировать маршрут' : 'Новый маршрут' : tab === 'saved' ? 'Сохранённые маршруты' : user?.role === 'admin' ? 'Управление маршрутами' : 'Мои маршруты'}</h1><p>{editor ? 'Добавьте места и соберите свой маршрут.' : tab === 'saved' ? 'Избранные и запланированные путешествия.' : 'Управляйте опубликованными маршрутами и черновиками.'}</p></div>{isCollection && tab === 'mine' && <button className="primary" onClick={() => startEdit()}>＋ Новый маршрут</button>}</div>}
      {isCatalog && <div className="explore-heading"><h1 aria-label="Исследуйте мир" className="explore-lettering"><span className="letter-word" aria-hidden="true"><span className="letter-ice">И</span><span className="letter-sun">с</span><span className="letter-leaf">с</span><span className="letter-branch">л</span><span className="letter-pink">е</span><span className="letter-stone">д</span><span className="letter-wave">у</span><span className="letter-snow">й</span><span className="letter-tower">т</span><span className="letter-sun">е</span></span>{" "}<span className="letter-word" aria-hidden="true"><span className="letter-mountain">м</span><span className="letter-wave">и</span><span className="letter-leaf">р</span></span></h1><p>Готовые маршруты от путешественников</p></div>}{isCatalog && <div className="catalog-toolbar"><div className="catalog-location"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 10c0 5-8 10-8 10S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg><details className="city-picker"><summary aria-label="Город в каталоге"><span>{city || 'Все города'}</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div className="city-options">{['', ...[...new Set(catalog.map(route => route.city).filter(Boolean))].sort()].map(value => <button key={value} type="button" aria-pressed={city === value} onClick={event => {setCity(value); setRegion(''); setCountry(''); event.currentTarget.closest('details')?.removeAttribute('open');}}>{value || 'Все города'}{city === value && <span aria-hidden="true">✓</span>}</button>)}</div></details></div><label className="search-label"><span>⌕</span><input aria-label="Поиск маршрутов" placeholder="Найти город или маршрут" value={search} onChange={event => setSearch(event.target.value)} onBlur={() => setPreferences(remember(undefined, search))} onKeyDown={event => { if (event.key === 'Enter') setPreferences(remember(undefined, search)); }} /></label><div className="catalog-switch" aria-label="Режим исследования"><button onClick={() => setMobileMap(false)} aria-pressed={!mobileMap} className={!mobileMap ? 'active' : ''}>Лента</button><button onClick={() => setMobileMap(true)} aria-pressed={mobileMap} className={mobileMap ? 'active' : ''}>Карта</button></div></div>}
      {isCollection && <div className="collection-tabs chips">{options.map(option => <button key={option.value} className={collectionFilter === option.value ? 'active' : ''} onClick={() => setCollectionFilter(option.value)}>{option.title} ({option.count})</button>)}</div>}
      {editor && <div className="mobile-switch"><button onClick={() => setMobileMap(false)} className={!mobileMap ? 'active' : ''}>{editor ? 'Конструктор' : 'Лента'}</button><button onClick={() => setMobileMap(true)} className={mobileMap ? 'active' : ''}>Карта</button></div>}
      <div className={`workspace discovery-workspace ${editor ? 'editor-view' : isDetail ? 'detail-view' : isCollection ? 'collection-view' : 'catalog-view'} ${mobileMap ? 'show-map' : ''} ${isDetail ? 'show-detail' : ''}`}>
        <aside className="sidebar">
          {error && <div className="error" role="alert">{error} {!editor && <button onClick={() => void load()}>Повторить</button>}</div>}
          {notice && <p className="notice" role="status">{notice}</p>}
          {editor ? <form onSubmit={save} className="editor">
            <div className="section-title"><h2>Маршрут</h2><button type="button" className="text-button" onClick={() => setEditor(null)}>Отмена</button></div>
            <label>Название<input required maxLength={120} value={editor.data.title} onChange={e => changeData({ title: e.target.value })} /></label>
            <label>Категория<select value={editor.data.category} onChange={e => changeData({ category: e.target.value as Category })}>{Object.entries(categories).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
            <label>Описание<textarea rows={3} value={editor.data.description} onChange={e => changeData({ description: e.target.value })} /></label>
            <div className="location-editor"><label>Страна<input value={editor.data.country} onChange={e => changeData({ country: e.target.value })} /></label><label>Регион<input value={editor.data.region} onChange={e => changeData({ region: e.target.value })} /></label><label>Город<input value={editor.data.city} onChange={e => changeData({ city: e.target.value })} /></label></div>
            <label>Бюджет на человека, ₽<input type="number" min="0" step="1" value={editor.data.budget_rub ?? ''} onChange={e => changeData({ budget_rub: e.target.value === '' ? null : e.target.valueAsNumber })} placeholder="Не указан" /></label>
            <h3>Интересы</h3><div className="chips editor-tags">{Object.entries(tags).map(([key, label]) => <button type="button" className={editor.data.tags.includes(key) ? 'active' : ''} key={key} onClick={() => changeData({ tags: editor.data.tags.includes(key) ? editor.data.tags.filter(tag => tag !== key) : [...editor.data.tags, key] })}>{label}</button>)}</div>
            <div className="section-title"><h2>Точки маршрута</h2><button type="button" className="secondary" onClick={() => addPoint()}>＋ Точка</button></div>
            <p className="hint">Найдите место, добавьте точку вручную или нажмите на карту.</p>
            <PlaceSearch key={editor.id ?? 'new'} points={editor.data.waypoints} onSelect={point => setEditor(old => old ? { ...old, data: { ...old.data, waypoints: [...old.data.waypoints, point] } } : old)} />
            {editor.data.waypoints.map((point, index) => <fieldset key={index}><legend>Точка {index + 1}</legend>
              <label>Название<input required value={point.name} onChange={e => updatePoint(index, { name: e.target.value })} /></label>
              <div className="coords"><label>Широта<input required type="number" step="any" min="-90" max="90" value={Number.isFinite(point.latitude) ? point.latitude : ''} onChange={e => updatePoint(index, { latitude: e.target.valueAsNumber })} /></label><label>Долгота<input required type="number" step="any" min="-180" max="180" value={Number.isFinite(point.longitude) ? point.longitude : ''} onChange={e => updatePoint(index, { longitude: e.target.valueAsNumber })} /></label></div>
              <label>Заметка<input value={point.note} onChange={e => updatePoint(index, { note: e.target.value })} /></label>
              <div className="point-actions"><button type="button" disabled={!index} onClick={() => movePoint(index, -1)} aria-label="Поднять точку">↑</button><button type="button" disabled={index === editor.data.waypoints.length - 1} onClick={() => movePoint(index, 1)} aria-label="Опустить точку">↓</button><button type="button" onClick={() => changeData({ waypoints: editor.data.waypoints.filter((_, i) => i !== index) })}>Удалить</button></div>
            </fieldset>)}
            <button type="submit" className="primary wide" disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить маршрут'}</button>
          </form> : <>
            {!isDetail && <><div className="filters">{isCatalog ? null : <label className="search-label"><span>⌕</span><input aria-label="Поиск маршрутов" placeholder="Город, место или интерес" value={search} onChange={event => setSearch(event.target.value)} /></label>}
              {isCatalog && <div className="theme-tabs" aria-label="Подборки путешествий">{Object.entries(themes).map(([key,title]) => <button key={key} aria-pressed={theme === key} className={theme === key ? 'active' : ''} onClick={() => setTheme(key as Theme)}><span aria-hidden="true">{({ all: '◉', long: '↗', sea: '≈', budget: '₽', hot: '♨' } as Record<string, string>)[key]}</span>{title}</button>)}</div>}{(!isCatalog || filtersOpen) && <div className="chips type-chips"><button className={category === 'all' ? 'active' : ''} onClick={() => setCategory('all')}>Все</button>{Object.entries(categories).map(([key, name]) => <button key={key} className={category === key ? 'active' : ''} onClick={() => { setCategory(key as Category); setPreferences(remember(key)); }}>{name}</button>)}</div>}
              <div className="discovery-sort">
                {tab === 'catalog' && <label className="sort-control"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h11M4 18h6"/></svg><select aria-label="Сортировка" value={sort} onChange={event => { const next = event.target.value as typeof sort; if (next === 'nearby' && !location) locate(); else setSort(next); }}><option value="recommended">По рекомендациям</option><option value="rating">По рейтингу</option><option value="popular">Популярные</option><option value="nearby">Рядом со мной</option></select></label>}
                <button className="secondary filter-toggle" onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--bg-surface)"/><circle cx="15" cy="17" r="2.5" fill="var(--bg-surface)"/></svg>Фильтры</button>
              </div>
              {geoMessage && <p className="hint" role="status">{geoMessage}</p>}
              {filtersOpen && <div className="filter-extra">
                <label>Страна<select value={country} onChange={e => { setCountry(e.target.value); setRegion(''); setCity(''); }}><option value="">Любая</option>{[...new Set(filterRoutes.map(route => route.country).filter(Boolean))].sort().map(value => <option key={value}>{value}</option>)}</select></label>
                <label>Регион<select value={region} onChange={e => { setRegion(e.target.value); setCity(''); }}><option value="">Любой</option>{[...new Set(filterRoutes.filter(route => !country || route.country === country).map(route => route.region).filter(Boolean))].sort().map(value => <option key={value}>{value}</option>)}</select></label>
                <label>Город<select value={city} onChange={e => setCity(e.target.value)}><option value="">Любой</option>{[...new Set(filterRoutes.filter(route => (!country || route.country === country) && (!region || route.region === region)).map(route => route.city).filter(Boolean))].sort().map(value => <option key={value}>{value}</option>)}</select></label>
                <div className="budget-fields"><label>Бюджет до<input type="number" min="0" value={budget} onChange={e => setBudget(e.target.value)} placeholder="Любой" /></label><label>Валюта<select value={currency} onChange={e => setCurrency(e.target.value as Currency)}>{Object.keys(rates).map(value => <option key={value}>{value}</option>)}</select></label></div>
                <small className="hint">Демонстрационные курсы: 1 EUR = 100 ₽, 1 USD = 90 ₽.</small>
                <div className="chips tag-filters">{Object.entries(tags).map(([key, label]) => <button type="button" key={key} className={tagFilter.includes(key) ? 'active' : ''} onClick={() => setTagFilter(old => old.includes(key) ? old.filter(tag => tag !== key) : [...old, key])}>{label}</button>)}</div>
                <button className="text-button" onClick={resetFilters}>Сбросить фильтры</button>
              </div>}
            </div>
            {loading ? <p className="empty" role="status">Загружаем маршруты…</p> : routes.length === 0 && !showDiscoverSections ? <p className="empty">{theme === 'hot' ? 'Партнёрские акции пока недоступны.' : 'Маршруты не найдены.'}</p> :
              <div className={showDiscoverSections ? 'discovery-sections' : 'route-results'}>{sections.map(section => <section key={section.id} className={showDiscoverSections ? 'discovery-section' : ''}>{showDiscoverSections && <div className="section-heading"><h2>{section.title}</h2><div className="section-actions">{section.id !== 'recommended' && <button className="text-button" onClick={() => {setTheme(section.id as Theme); window.scrollTo({top:0, behavior:'auto'});}}>Смотреть все ↗</button>}{section.items.length > 1 && <><button className="carousel-arrow" aria-label="Предыдущие маршруты" onClick={event => scrollSection(event.currentTarget, -1)}>‹</button><button className="carousel-arrow" aria-label="Следующие маршруты" onClick={event => scrollSection(event.currentTarget, 1)}>›</button></>}</div></div>}{!section.items.length ? <p className="section-empty">{section.id === 'hot' ? 'Здесь появятся маршруты с действующими предложениями партнёров.' : 'В этой подборке пока нет маршрутов.'}</p> : <div className={`route-list discovery-list ${isCollection ? 'collection-grid' : ''}`}>{section.items.map(route => <article key={route.id} className={'discovery-card ' + (isCatalog && mobileMap && selected?.id === route.id ? 'selected' : '')}>
                <div className="card-media"><RoutePhoto route={route} />{isCollection && tab === 'saved' && <span className="card-badge">{route.planned_date ? `Запланировано: ${route.planned_date}` : 'Избранное'}</span>}{isCollection && tab === 'mine' && <span className={`card-badge ${route.status}`}>{route.status === 'published' ? 'Опубликовано' : 'Черновик'}</span>}</div>
                <div className="card-copy"><button className="card-open" onClick={() => chooseRoute(route)}>
                  <strong>{route.title}</strong><span className="route-category">{(isCatalog ? [route.city, route.country] : [route.city, route.region, route.country]).filter(Boolean).join(' · ') || categories[route.category]}</span>{!isCatalog && <span className="card-description">{route.description}</span>}
                  {!isCatalog && <span className="route-author">{route.author_name}</span>}<span className="route-meta">{route.waypoints.length} точек · {distance(route.waypoints)} км по прямой</span>
                  {!isCatalog && <span className="card-tags">{route.tags?.slice(0, 3).map(tag => <span key={tag}>{tags[tag] ?? tag}</span>)}</span>}
                  {route.planned_date && <span className="route-meta">Запланировано на {route.planned_date}</span>}
                </button>
                <div className="card-bottom"><span className="card-rating">★ {route.rating == null ? '—' : route.rating.toFixed(1)} {!isCatalog && <small>({route.rating_count ?? 0}) · {route.popularity ?? 0} просмотров</small>}</span><strong>{budgetLabel(route.budget_rub, currency)}</strong></div>
                <div className="card-actions">{tab === 'mine' ? <><button className="secondary" onClick={() => startEdit(route)}>{route.status === 'draft' ? 'Продолжить' : 'Редактировать'}</button><button className="secondary" disabled={busy} onClick={() => void removeRoute(route)}>Удалить</button></> : route.status === 'published' && <button className={'save-icon ' + (route.saved ? 'is-saved' : '')} disabled={busy} aria-label={route.saved ? 'Удалить из сохранённых' : 'Сохранить маршрут'} onClick={() => void saveFavorite(route, !route.saved)}>{route.saved ? '♥' : '♡'}</button>}<button className="primary card-open-action" onClick={() => chooseRoute(route)}>Открыть маршрут <span aria-hidden="true">↗</span></button></div></div>
              </article>)}</div>}</section>)}</div>}</>}
            {isDetail && selected && <article className="detail"><button className="text-button back-to-list" onClick={backToList}>← К маршрутам</button><div className="eyebrow">{categories[selected.category]} · {selected.author_name}</div><h2>{selected.title}</h2><p>{selected.description || 'Описание отсутствует.'}</p><div className="stats"><div><strong>{selected.waypoints.length}</strong><span>Точек</span></div><div><strong>{distance(selected.waypoints)} км</strong><span>По прямой</span></div><div><strong>{budgetLabel(selected.budget_rub, currency)}</strong><span>Бюджет</span></div></div>
              <button className="primary wide route-build-action" disabled={selected.waypoints.length < 2 || selected.waypoints.length > 10} onClick={() => { setBuildSignal(value => value + 1); document.querySelector('.map-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }}>Построить маршрут</button>
              {selected.status === 'published' && <div className="detail-social">
                <button className="secondary" disabled={busy} onClick={() => void saveFavorite(selected, !selected.saved)}>{selected.saved ? '♥ Сохранён' : '♡ Сохранить'}</button>
                {selected.saved && <label>Дата поездки<input type="date" disabled={busy} value={selected.planned_date ?? ''} onChange={e => void saveFavorite(selected, true, e.target.value || null)} /></label>}
                {selected.saved && selected.planned_date && <button className="text-button" disabled={busy} onClick={() => void saveFavorite(selected, true, null)}>Убрать дату</button>}
                <div className="rating-control"><span>{selected.my_rating ? `Ваша оценка: ${selected.my_rating} из 5` : 'Оценить маршрут'}</span><div className="rating-stars" role="group" aria-label="Ваша оценка маршрута">{[1, 2, 3, 4, 5].map(value => <button key={value} disabled={busy} aria-label={value + ' из 5'} aria-pressed={selected.my_rating === value} onClick={() => void rate(selected, value)}>{value <= (selected.my_rating ?? 0) ? '★' : '☆'}</button>)}</div></div>
              </div>}
              <h3>Остановки</h3><ol className="waypoints">{selected.waypoints.map((point, index) => <li key={index}><span className="waypoint-number">{index + 1}</span><div><strong>{point.name}</strong>{point.note && <p>{point.note}</p>}<small>{point.latitude.toFixed(4)}° · {point.longitude.toFixed(4)}°</small></div></li>)}</ol>
              <div className="detail-actions">{selected.owner_id === user?.id || user?.role === 'admin' ? <><button className="secondary" disabled={busy} onClick={() => startEdit(selected)}>Редактировать</button><button className="secondary" disabled={busy} onClick={() => void removeRoute(selected)}>Удалить</button>{selected.status === 'draft' && <button className="primary" disabled={busy} onClick={() => void action(selected, 'publish')}>Опубликовать</button>}</> : <button className="primary wide" disabled={busy} onClick={() => void action(selected, 'copy')}>＋ Скопировать маршрут</button>}</div>
            </article>}
          </>}
        </aside>
        {!isCollection && (!isCatalog || mobileMap) && <Map key={editor ? `editor-${editor.id ?? 'new'}` : `route-${selected?.id ?? 'none'}`} points={points} defaultMode={(editor?.data.category ?? selected?.category) === 'road' ? 'car' : 'pedestrian'} onAdd={editor ? addPoint : undefined} buildSignal={buildSignal} />}
        {isCatalog && selected && <div className="route-sheet"><strong>{selected.title}</strong><span className="route-meta">★ {selected.rating ?? '—'} · {distance(selected.waypoints)} км по прямой · {budgetLabel(selected.budget_rub, currency)}</span><p>{selected.description}</p><button className="primary wide" onClick={() => chooseRoute(selected)}>Открыть маршрут</button></div>}
      </div>
      <footer>TripBuild · <a href="/images/credits.html" target="_blank" rel="noopener noreferrer">Авторы фотографий</a> <span>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></span></footer>
    </>}</main>
    <nav className="bottom-nav" aria-label="Мобильная навигация"><button className={!editor && tab === 'catalog' ? 'active' : ''} onClick={() => navigate('catalog')}><Icon name="home"/>Обзор</button><button className={!editor && tab === 'saved' ? 'active' : ''} onClick={() => navigate('saved')}><Icon name="bookmark"/>Поездки</button><button className={editor ? 'active' : ''} onClick={() => startEdit()}><Icon name="plus"/>Создать</button><button className={!editor && tab === 'mine' ? 'active' : ''} onClick={() => navigate('mine')}><Icon name="users"/>{user?.role === 'admin' ? 'Админ' : 'Мои'}</button></nav>
    <TourChat />
    {authOpen && <AuthDialog onClose={() => setAuthOpen(false)} onSuccess={account => { setUser(account); setAuthOpen(false); setProfileOpen(true); void refresh(account).catch(reason => setError((reason as Error).message)); }} />}
  </>;
}




