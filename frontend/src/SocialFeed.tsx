import { useEffect, useState } from 'react';
import { request, type Route, type User } from './api';
import { AuthorStar, ProfileAvatar, SocialLinks } from './Account';
import { budgetLabel } from './discovery';
import './social-feed.css';

type PublicProfile = {
  id: number;
  name: string;
  username: string;
  bio: string;
  avatar: string | null;
  social_links: Record<string, string>;
  starred: boolean;
  followers_count: number;
  following_count: number;
  following: boolean;
};

type SocialPostProps = {
  route: Route;
  user: User | null;
  onOpenRoute: (route: Route) => void;
  onOpenAuthor?: (authorId: number) => void;
  onSignIn: () => void;
  onChanged?: (route: Route) => void | Promise<void>;
  onSave?: (route: Route, saved: boolean) => void | Promise<void>;
};

function PostIcon({ type }: { type: 'heart' | 'bookmark' | 'comment' | 'arrow' }) {
  const paths = {
    heart: <path d="M20.8 4.8a5.4 5.4 0 0 0-7.7 0L12 5.9l-1.1-1.1a5.4 5.4 0 0 0-7.7 7.7l1.1 1.1 7.7 7.6 7.7-7.6 1.1-1.1a5.4 5.4 0 0 0 0-7.7Z"/>,
    bookmark: <path d="M6 3h12v18l-6-4-6 4z"/>,
    comment: <path d="M21 11.5a8.8 8.8 0 0 1-9 8.5c-1.4 0-2.7-.3-3.8-.9L3 21l1.4-5A8.3 8.3 0 0 1 3 11.5 8.8 8.8 0 0 1 12 3a8.8 8.8 0 0 1 9 8.5Z"/>,
    arrow: <path d="M5 12h14m-6-6 6 6-6 6"/>,
  };
  return <svg className="social-icon" aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[type]}</svg>;
}

function SocialPhoto({ route }: { route: Route }) {
  const image = route.category === 'hiking' ? 'hiking' : route.city === 'Париж' ? 'paris' : route.city === 'Казань' ? 'kazan' : route.tags.includes('nightlife') ? 'evening' : route.tags.includes('family') ? 'family' : 'city';
  return <img loading="lazy" src={route.photo || `/images/${image}.jpg`} alt={route.title} onError={event => {
    if (!event.currentTarget.src.endsWith('/images/city.jpg')) event.currentTarget.src = '/images/city.jpg';
    else event.currentTarget.hidden = true;
  }}/>;
}

export function SocialPost({ route, user, onOpenRoute, onOpenAuthor, onSignIn, onChanged, onSave }: SocialPostProps) {
  const [current, setCurrent] = useState(route);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setCurrent(route); }, [route]);

  async function change(action: 'like' | 'save') {
    if (!user) { onSignIn(); return; }
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (action === 'save' && onSave) await onSave(current, !current.saved);
      else {
        const updated = await request<Route>(`/routes/${current.id}/${action === 'like' ? 'like' : 'saved'}`, 'PUT', action === 'like' ? { liked: !current.my_liked } : { saved: !current.saved });
        setCurrent(updated);
        await onChanged?.(updated);
      }
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  const author = <><ProfileAvatar avatar={current.author_avatar} name={current.author_name}/><span className="social-author-text"><strong>{current.author_name} {current.author_starred && <AuthorStar/>}</strong><small>@{current.author_username}</small></span></>;
  const location = [current.city, current.region, current.country].filter(Boolean).join(' · ');
  return <article className="social-post">
    <header className="social-post-header">
      {onOpenAuthor ? <button className="social-author" aria-label={`Профиль ${current.author_name}`} onClick={() => onOpenAuthor(current.owner_id)}>{author}</button> : <div className="social-author">{author}</div>}
      <button className="social-open" onClick={() => onOpenRoute(current)} aria-label={`Открыть маршрут ${current.title}`}><PostIcon type="arrow"/></button>
    </header>
    <button className="social-post-photo" onClick={() => onOpenRoute(current)} aria-label={`Открыть маршрут ${current.title}`}><SocialPhoto route={current}/></button>
    <div className="social-post-content">
      <div className="social-post-actions">
        <button className={`social-action ${current.my_liked ? 'selected' : ''}`} aria-pressed={current.my_liked} aria-label={current.my_liked ? 'Убрать лайк' : 'Поставить лайк'} disabled={busy} onClick={() => void change('like')}><PostIcon type="heart"/> <span>{current.like_count}</span></button>
        <button className="social-action" onClick={() => onOpenRoute(current)}><PostIcon type="comment"/> <span>Отзывы</span></button>
        <button className={`social-action social-save ${current.saved ? 'selected' : ''}`} aria-pressed={current.saved} aria-label={current.saved ? 'Убрать из сохранённых' : 'Сохранить маршрут'} disabled={busy} onClick={() => void change('save')}><PostIcon type="bookmark"/></button>
      </div>
      <button className="social-post-title" onClick={() => onOpenRoute(current)}>{current.title}</button>
      {current.description && <p className="social-caption">{current.description}</p>}
      <div className="social-post-meta">{location && <span>{location}</span>}{current.budget_rub !== null && <span>{budgetLabel(current.budget_rub, 'RUB')}</span>}{current.rating !== null && <span>★ {current.rating.toFixed(1)} ({current.rating_count})</span>}</div>
      {error && <p role="alert" className="error social-post-error">{error}</p>}
    </div>
  </article>;
}

export function AuthorProfile({ authorId, user, onClose, onOpenRoute, onSignIn }: {
  authorId: number;
  user: User | null;
  onClose: () => void;
  onOpenRoute: (route: Route) => void;
  onSignIn: () => void;
}) {
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setProfile(null); setRoutes([]); setLoading(true); setMore(false); setError('');
    void Promise.all([
      request<PublicProfile>(`/profiles/${authorId}`, 'GET', undefined, controller.signal),
      request<Route[]>(`/profiles/${authorId}/routes?limit=100`, 'GET', undefined, controller.signal),
    ]).then(([author, posts]) => {
      if (controller.signal.aborted) return;
      setProfile(author); setRoutes(posts); setMore(posts.length === 100);
    }).catch(reason => {
      if (!controller.signal.aborted) setError((reason as Error).message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [authorId, user?.id]);

  async function follow() {
    if (!user) { onSignIn(); return; }
    if (!profile || busy) return;
    setBusy(true); setError('');
    try { setProfile(await request<PublicProfile>(`/profiles/${authorId}/follow`, 'PUT', { following: !profile.following })); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  async function loadMore() {
    if (loading) return;
    setLoading(true); setError('');
    try {
      const additional = await request<Route[]>(`/profiles/${authorId}/routes?limit=100&offset=${routes.length}`);
      setRoutes(old => [...old, ...additional.filter(route => !old.some(item => item.id === route.id))]);
      setMore(additional.length === 100);
    } catch (reason) { setError((reason as Error).message); }
    finally { setLoading(false); }
  }

  return <section className="social-profile-page">
    <button className="secondary social-back" onClick={onClose}>← Назад к маршрутам</button>
    {loading && !profile && <p role="status">Загрузка профиля…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {profile && <>
      <header className="social-profile-header">
        <ProfileAvatar avatar={profile.avatar} name={profile.name}/>
        <div className="social-profile-identity"><h1>{profile.name} {profile.starred && <AuthorStar/>}</h1><p>@{profile.username}</p>{profile.bio && <p className="social-profile-bio">{profile.bio}</p>}<SocialLinks links={profile.social_links}/></div>
        <div className="social-profile-stats"><span><strong>{profile.followers_count}</strong> подписчиков</span><span><strong>{profile.following_count}</strong> подписок</span></div>
        {user?.id !== profile.id && <button className={profile.following ? 'secondary' : 'primary'} disabled={busy} aria-pressed={profile.following} onClick={() => void follow()}>{profile.following ? 'Вы подписаны' : 'Подписаться'}</button>}
      </header>
      <h2 className="social-profile-heading">Маршруты автора</h2>
      {!routes.length && !loading && <p className="hint">Пока нет опубликованных маршрутов.</p>}
      <div className="social-posts">{routes.map(route => <SocialPost key={route.id} route={route} user={user} onOpenRoute={onOpenRoute} onSignIn={onSignIn} onChanged={updated => setRoutes(old => old.map(item => item.id === updated.id ? updated : item))}/>)}</div>
      {more && <button className="secondary social-more" disabled={loading} onClick={() => void loadMore()}>{loading ? 'Загрузка…' : 'Ещё маршруты'}</button>}
    </>}
  </section>;
}

export function AdminPeople() {
  const [people, setPeople] = useState<User[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  async function load(append = false) {
    setLoading(true); setError('');
    try {
      const page = await request<User[]>(`/admin/users?limit=100&offset=${append ? people.length : 0}`);
      setPeople(old => append ? [...old, ...page.filter(item => !old.some(person => person.id === item.id))] : page);
      setMore(page.length === 100);
    } catch (reason) { setError((reason as Error).message); }
    finally { setLoading(false); }
  }

  async function update(person: User, changes: { email_verified?: boolean; starred?: boolean }) {
    setBusy(person.id); setError('');
    try {
      const updated = await request<User>(`/admin/users/${person.id}`, 'PATCH', changes);
      setPeople(old => old.map(item => item.id === updated.id ? updated : item));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(null); }
  }

  const filtered = people.filter(person => [person.name, person.username, person.email, person.organization_name].filter(Boolean).join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="community-panel social-admin-people">
    <button className="secondary" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) void load(); }}>Пользователи и звёздочки {open ? '−' : '+'}</button>
    {open && <>
      <label>Поиск пользователей<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Имя, никнейм или электронная почта"/></label>
      <p className="hint">Пока автоматическая отправка кодов не подключена, доступ к созданию маршрутов можно предоставить вручную.</p>
      {loading && <p role="status">Загрузка…</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!loading && !filtered.length && <p>Пользователи не найдены.</p>}
      {filtered.map(person => <div key={person.id} className="social-admin-person">
        <div className="social-admin-identity"><ProfileAvatar avatar={person.avatar} name={person.name}/><div><strong>{person.name} {person.starred && <AuthorStar/>}</strong><small>@{person.username} · {person.email}</small><small>{person.email_verified ? 'Почта подтверждена' : 'Почта не подтверждена'}</small></div></div>
        <div className="social-admin-actions">
          {person.role !== 'admin' && <button className="secondary" disabled={busy !== null} onClick={() => void update(person, { email_verified: !person.email_verified })}>{person.email_verified ? 'Отозвать подтверждение' : 'Подтвердить вручную'}</button>}
          <button className={person.starred ? 'secondary' : 'primary'} disabled={busy !== null} onClick={() => void update(person, { starred: !person.starred })}>{person.starred ? 'Убрать звёздочку' : 'Выдать звёздочку'}</button>
        </div>
      </div>)}
      {more && <button className="secondary" disabled={loading} onClick={() => void load(true)}>Ещё пользователи</button>}
    </>}
  </section>;
}
