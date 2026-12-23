import { useEffect, useRef, useState, type FormEvent } from 'react';
import './manager.css';
import { currentSeason, seasonLogo } from './SeasonalIntro';

type Telegram = { initData: string; ready: () => void; expand: () => void };
type Tour = { request_id: string; destination: string; brief: string; manager: string | null; manager_id: number | null; closed: boolean; updated_at?: string };
type Detail = Tour & { history: { role: 'user' | 'assistant'; content: string }[]; messages: { id: number; role: 'user' | 'manager'; content: string }[] };
type Filter = 'new' | 'active' | 'closed';
const filters: { key: Filter; label: string }[] = [{key:'new',label:'Новые'}, {key:'active',label:'В работе'}, {key:'closed',label:'Завершённые'}];
const getTelegram = () => (window as Window & { Telegram?: { WebApp?: Telegram } }).Telegram?.WebApp;
const status = (tour: Tour): Filter => tour.closed ? 'closed' : tour.manager ? 'active' : 'new';
async function api<T>(path = '', method = 'GET', body?: object): Promise<T> {
  const initData = getTelegram()?.initData;
  const headers: Record<string,string> = {};
  if (initData) headers.Authorization = 'tma ' + initData;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/v1/manager/tours' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('Войдите как администратор TripBuild или откройте приложение из Telegram.');
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.detail === 'string' ? data.detail : 'Не удалось выполнить запрос. Попробуйте ещё раз.');
  }
  return response.status === 204 ? undefined as T : response.json();
}
export default function ManagerApp() {
  const [sdkReady, setSdkReady] = useState(false);
  const [tours, setTours] = useState<Tour[]>([]);
  const [filter, setFilter] = useState<Filter>('new');
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [mobileThread, setMobileThread] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const active = useRef('');
  const locked = useRef(false);
  useEffect(() => {
    const finish = () => {
      getTelegram()?.ready();
      getTelegram()?.expand();
      setSdkReady(true);
    };
    if (getTelegram()) { finish(); return; }
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-web-app.js';
    script.onload = finish;
    script.onerror = finish;
    document.head.append(script);
    const timeout = setTimeout(finish, 3500);
    return () => { clearTimeout(timeout); script.onload = null; script.onerror = null; };
  }, []);
  useEffect(() => {
    if (!sdkReady) return;
    let valid = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await api<Tour[]>();
        if (valid) { setTours(data); setError(''); }
      } catch (reason) { if (valid) setError((reason as Error).message); }
      finally { if (valid) { setLoading(false); timer = setTimeout(poll, 4000); } }
    }
    void poll();
    return () => { valid = false; clearTimeout(timer); };
  }, [sdkReady]);
  useEffect(() => {
    if (!selected || !sdkReady) return;
    let valid = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await api<Detail>('/' + selected);
        if (valid && !locked.current) setDetail(data);
      } catch (reason) { if (valid) setActionError((reason as Error).message); }
      finally { if (valid) timer = setTimeout(poll, 3500); }
    }
    void poll();
    return () => { valid = false; clearTimeout(timer); };
  }, [selected, sdkReady]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }); }, [detail?.request_id, detail?.messages?.length]);
  function select(tour: Tour) {
    active.current = tour.request_id;
    setSelected(tour.request_id); setDetail(null); setDraft(''); setActionError(''); setMobileThread(true);
  }
  async function act(action: 'claim' | 'message' | 'close') {
    if (!selected || locked.current) return;
    const target = selected;
    locked.current = true; setBusy(true); setActionError('');
    try {
      await api('/' + target + '/' + action, 'POST', action === 'message' ? { content: draft.trim() } : undefined);
      const [updated, list] = await Promise.all([api<Detail>('/' + target), api<Tour[]>()]);
      setTours(list);
      if (active.current === target) {
        setDetail(updated); setFilter(status(updated));
        if (action === 'message') setDraft('');
      }
    } catch (reason) { setActionError((reason as Error).message); }
    finally { locked.current = false; setBusy(false); }
  }
  function send(event: FormEvent) { event.preventDefault(); if (draft.trim() && detail?.manager && !detail.closed) void act('message'); }
  const visible = tours.filter(tour => status(tour) === filter);
  return <main className="manager-app">
    <header className="manager-header"><div className="manager-brand"><img src={seasonLogo(currentSeason())} alt=""/><span>TripBuild</span></div><div><h1>Заявки на туры</h1><p>Рабочее место организатора</p></div><a href="/">На сайт</a></header>
    <div className={'manager-workspace ' + (mobileThread ? 'show-thread' : '')}>
      <aside className="manager-inbox">
        <h2>Входящие</h2>
        <div className="manager-filters" aria-label="Статус заявки">{filters.map(item => <button key={item.key} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>{item.label}<span>{tours.filter(tour => status(tour) === item.key).length}</span></button>)}</div>
        {loading && <p className="manager-empty">Загружаем заявки…</p>}
        {error && <p role="alert" className="manager-error">{error}</p>}
        {!loading && !error && !visible.length && <p className="manager-empty">Заявок в этой категории пока нет.</p>}
        <div className="manager-list">{visible.map(tour => <button key={tour.request_id} className={'manager-card ' + (selected === tour.request_id ? 'active' : '')} onClick={() => select(tour)}>
          <div className="manager-card-top"><strong>{tour.destination || 'Индивидуальный тур'}</strong><span>#{tour.request_id.slice(-8)}</span></div>
          <p>{tour.brief}</p><small>{tour.closed ? 'Завершена' : tour.manager || 'Новая заявка'}</small>
        </button>)}</div>
      </aside>
      <section className="manager-thread" aria-label="Переписка">
        {!selected ? <div className="manager-placeholder"><h2>Выберите заявку</h2><p>Здесь появится переписка, бриф и действия менеджера.</p></div> : !detail ? <div className="manager-placeholder"><button className="text-button manager-back" onClick={() => setMobileThread(false)}>← Входящие</button><p>{actionError || 'Загружаем переписку…'}</p></div> : <>
          <header className="manager-thread-header"><button className="text-button manager-back" onClick={() => setMobileThread(false)}>← Входящие</button><div><h2>{detail.destination || 'Индивидуальный тур'}</h2><p>#{detail.request_id.slice(-8)} · {detail.closed ? 'Завершена' : detail.manager || 'Ожидает специалиста'}</p></div>
            {!detail.closed && (!detail.manager ? <button className="primary" disabled={busy} onClick={() => void act('claim')}>Взять заявку</button> : <button className="secondary" disabled={busy} onClick={() => void act('close')}>Завершить</button>)}</header>
          <div className="manager-history">
            <section className="manager-brief"><h3>Бриф поездки</h3><p>{detail.brief}</p></section>
            <h3 className="manager-divider">Диалог с ИИ-помощником</h3>
            {detail.history?.map((message, index) => <div key={index} className={'manager-message ' + (message.role === 'user' ? 'customer' : 'assistant')}><strong>{message.role === 'user' ? 'Путешественник' : 'ИИ-помощник'}</strong><p>{message.content}</p></div>)}
            <h3 className="manager-divider">Переписка с менеджером</h3>
            {detail.messages?.length ? detail.messages.map(message => <div key={message.id} className={'manager-message ' + (message.role === 'user' ? 'customer' : 'manager')}><strong>{message.role === 'user' ? 'Путешественник' : detail.manager || 'Менеджер'}</strong><p>{message.content}</p></div>) : <p className="manager-empty">Сообщений пока нет.</p>}
            <div ref={bottom}/>
          </div>
          <form className="manager-composer" onSubmit={send} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); event.currentTarget.requestSubmit(); } }}>
            {actionError && <p role="alert" className="manager-error">{actionError}</p>}
            <label htmlFor="manager-message">{detail.closed ? 'Заявка завершена' : detail.manager ? 'Ответ путешественнику' : 'Возьмите заявку, чтобы ответить'}</label>
            <div><textarea id="manager-message" rows={2} maxLength={1500} placeholder="Напишите сообщение…" value={draft} onChange={event => setDraft(event.target.value)} disabled={busy || detail.closed || !detail.manager}/><button type="submit" className="primary" disabled={busy || detail.closed || !detail.manager || !draft.trim()}>Отправить</button></div>
          </form>
        </>}
      </section>
    </div>
  </main>;
}
