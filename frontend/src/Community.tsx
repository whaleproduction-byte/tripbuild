import { useEffect, useState, type FormEvent } from 'react';
import { request, type Route, type RouteComment, type User } from './api';
import { preparePhoto } from './photos';
import GlassSelect from './GlassSelect';
import { AuthorStar } from './Account';

export const moderationLabels: Record<Route['moderation_status'], string> = {
  draft: 'Черновик', pending: 'На проверке', approved: 'Опубликовано', rejected: 'На доработке',
};

export function ModerationPanel({ route, onDone }: { route: Route; onDone: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function decide(decision: 'approve' | 'reject') {
    if (busy) return;
    if (decision === 'reject' && !note.trim()) { setError('Укажите причину возврата.'); return; }
    setBusy(true); setError('');
    try {
      await request(`/admin/routes/${route.id}/moderation`, 'POST', { decision, revision: route.revision, note });
      await onDone();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="community-panel"><h3>Модерация маршрута</h3>
    <label>Комментарий автору<textarea rows={3} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} placeholder="Причина возврата или замечания"/></label>
    <div className="community-actions"><button className="primary" disabled={busy} onClick={() => void decide('approve')}>Одобрить и опубликовать</button><button className="secondary" disabled={busy} onClick={() => void decide('reject')}>Вернуть на доработку</button></div>
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

export function OrganizationTariffs() {
  const [organizations, setOrganizations] = useState<User[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true); setError('');
    try { setOrganizations(await request<User[]>('/admin/organizations')); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function update(account: User, value: string) {
    setBusy(true); setError('');
    try {
      const updated = await request<User>(`/admin/organizations/${account.id}`, 'PATCH', { route_limit: Number(value) });
      setOrganizations(old => old.map(item => item.id === updated.id ? updated : item));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="community-panel tariff-panel"><button className="secondary" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) void load(); }}>Тарифы организаций {open ? '−' : '+'}</button>
    {open && <><p className="hint">Лимит включает черновики, копии и опубликованные маршруты.</p>{busy && <p role="status">Загрузка…</p>}
      {!busy && !organizations.length && <p>Пока нет зарегистрированных организаций.</p>}
      {organizations.map(account => <div key={account.id} className="tariff-row"><div><strong>{account.organization_name}</strong><small>{account.email}</small></div><GlassSelect label={`Тариф ${account.organization_name}`} value={String(account.route_limit)} options={[25,100,500].map(limit => ({ value: String(limit), label: `${limit} маршрутов` }))} onChange={value => { if (!busy) void update(account, value); }}/></div>)}
      {error && <p className="error" role="alert">{error}</p>}</>}
  </section>;
}

export function RouteComments({ route, user, onSignIn, onOpenAuthor }: { route: Route; user: User | null; onSignIn: () => void; onOpenAuthor: (authorId: number) => void }) {
  const [comments, setComments] = useState<RouteComment[]>([]);
  const [message, setMessage] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const endpoint = `/routes/${route.id}/comments`;
  async function load(append = false) {
    setLoading(true); setError('');
    try {
      const page = await request<RouteComment[]>(`${endpoint}?limit=20&offset=${append ? comments.length : 0}`);
      setComments(old => append ? [...old, ...page.filter(item => !old.some(comment => comment.id === item.id))] : page);
      setMore(page.length === 20);
    } catch (reason) { setError((reason as Error).message); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [route.id, user?.id]);
  async function attach(files: File[]) {
    setBusy(true); setError('');
    try {
      if (files.length + photos.length > 3) throw new Error('Можно прикрепить до трёх фотографий.');
      const prepared = await Promise.all(files.map(preparePhoto));
      setPhotos(old => [...old, ...prepared]);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy || !message.trim()) return;
    setBusy(true); setError('');
    try {
      await request<RouteComment>(endpoint, 'POST', { text: message, photos });
      setMessage(''); setPhotos([]); await load();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function remove(comment: RouteComment) {
    if (busy || !window.confirm('Удалить комментарий?')) return;
    setBusy(true); setError('');
    try { await request(`${endpoint}/${comment.id}`, 'DELETE'); await load(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="community-panel route-comments"><h3>Комментарии</h3>
    {route.status === 'published' && (user ? <form onSubmit={submit}>
      <label>Ваш отзыв<textarea required maxLength={2000} rows={3} value={message} onChange={event => setMessage(event.target.value)} placeholder="Расскажите о поездке"/></label>
      <label>Фотографии маршрута<input type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={busy || photos.length >= 3} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void attach(files); }}/></label>
      <div className="comment-photos">{photos.map((photo, index) => <div key={index}><img src={photo} alt={`Фото ${index + 1}`}/><button type="button" className="secondary" onClick={() => setPhotos(old => old.filter((_, position) => position !== index))}>Убрать</button></div>)}</div>
      <button className="primary" disabled={busy || !message.trim()}>Отправить отзыв</button>
    </form> : <button className="secondary" onClick={onSignIn}>Войти, чтобы оставить отзыв</button>)}
    {error && <p className="error" role="alert">{error}</p>}
    {loading && <p role="status">Загрузка комментариев…</p>}
    {!loading && !comments.length && <p className="hint">Комментариев пока нет.</p>}
    {comments.map(comment => <article className="route-comment" key={comment.id}><header><button type="button" className="comment-author route-author-link" onClick={() => onOpenAuthor(comment.user_id)}>{comment.author_avatar && <img src={comment.author_avatar} alt=""/>}<span>{comment.author_name}{comment.author_starred && <AuthorStar/>}</span></button><small>{new Date(comment.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('ru-RU')}</small></header><p>{comment.text}</p><div className="comment-photos">{comment.photos.map((photo, index) => <img loading="lazy" src={photo} key={index} alt={`Фото из путешествия ${index + 1}`}/>)}</div>{(user?.role === 'admin' || user?.id === comment.user_id) && <button className="text-button" disabled={busy} onClick={() => void remove(comment)}>Удалить комментарий</button>}</article>)}
    {more && <button className="secondary" disabled={loading} onClick={() => void load(true)}>Ещё комментарии</button>}
  </section>;
}
