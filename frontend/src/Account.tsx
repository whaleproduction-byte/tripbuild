import { useState, useEffect, type FormEvent } from 'react';
import { request, type User, type Route } from './api';
import { currentSeason, seasonLogo } from './SeasonalIntro';
import { preparePhoto } from './photos';
import './profile-social.css';

export function Icon({ name }: { name: 'home' | 'bookmark' | 'plus' | 'users' | 'bell' | 'user' | 'all' | 'long' | 'sea' | 'budget' | 'hot' }) {
  const paths = { all: <><circle cx="12" cy="12" r="9"/><path d="m15 9-2 4-4 2 2-4z"/></>, long: <path d="M4 19 20 5M10 5h10v10"/>, sea: <path d="M3 9c3-4 6 4 9 0s6 4 9 0M3 15c3-4 6 4 9 0s6 4 9 0"/>, budget: <path d="M8 20V4h5a5 5 0 0 1 0 10H6m0 3h10"/>, hot: <path d="M12 3c1 5 6 6 6 12a6 6 0 1 1-12 0c0-3 2-6 4-7 0 3 2 4 2 4z"/>, home: <><path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/></>, bookmark: <path d="M6 3h12v18l-6-4-6 4z"/>, plus: <><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></>, users: <><circle cx="10" cy="8" r="3"/><path d="M3 20v-2a7 7 0 0 1 14 0v2M17 5a3 3 0 0 1 0 6M21 20v-2a6 6 0 0 0-3-5"/></>, bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>, user: <><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></> };
  return <svg className="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function AuthDialog({ onClose, onSuccess }: { onClose: () => void; onSuccess: (user: User) => void }) {
  const [register, setRegister] = useState(false);
  const [accountType, setAccountType] = useState<User['account_type']>('individual');
  const [organizationName, setOrganizationName] = useState('');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') onClose(); }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [onClose]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { onSuccess(await request<User>(register ? '/auth/register' : '/auth/login', 'POST', register ? { name, username, email, password, account_type: accountType, organization_name: accountType === "organization" ? organizationName : null } : { email, password })); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="auth-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="auth-title" className="auth-dialog">
    <div className="auth-header"><div className="auth-brand"><img src={seasonLogo(currentSeason())} alt=""/><h2 id="auth-title">{register ? 'Создать аккаунт' : 'Войти в TripBuild'}</h2></div><button className="icon-button" type="button" aria-label="Закрыть" onClick={onClose}>×</button></div>
    <div className="auth-tabs"><button type="button" className={!register ? 'active' : ''} onClick={() => {setRegister(false); setError('');}}>Вход</button><button type="button" className={register ? 'active' : ''} onClick={() => {setRegister(true); setError('');}}>Регистрация</button></div>
    <form className="auth-form" onSubmit={submit}>
      {register && <><div className="auth-tabs" aria-label="Тип аккаунта"><button type="button" aria-pressed={accountType === "individual"} className={accountType === "individual" ? "active" : ""} onClick={() => setAccountType("individual")}>Физлицо</button><button type="button" aria-pressed={accountType === "organization"} className={accountType === "organization" ? "active" : ""} onClick={() => setAccountType("organization")}>Организация</button></div><p className="hint">{accountType === "individual" ? "До 5 собственных маршрутов." : "Стартовый тариф — 25 маршрутов. Доступны тарифы 100 и 500 через администратора."}</p>{accountType === "organization" && <label>Название организации<input required maxLength={120} value={organizationName} onChange={event => setOrganizationName(event.target.value)} autoComplete="organization"/></label>}</>}{register && <label>Имя<input value={name} onChange={event => setName(event.target.value)} required maxLength={100} autoComplete="name" /></label>}
      <label>{register ? 'Электронная почта' : 'Почта или логин'}<input type={register ? 'email' : 'text'} value={email} onChange={event => setEmail(event.target.value)} required autoFocus autoComplete={register ? 'email' : 'username'} /></label>
      {register && <label>Уникальный никнейм<input value={username} required minLength={3} maxLength={32} pattern="[A-Za-z0-9_]{3,32}" placeholder="ural_traveler" onChange={event => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" /><small className="hint">Латинские буквы, цифры и нижнее подчёркивание.</small></label>}
      <label>Пароль<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={register ? 8 : undefined} autoComplete={register ? 'new-password' : 'current-password'} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary wide" disabled={busy}>{busy ? 'Подождите…' : register ? 'Зарегистрироваться' : 'Войти'}</button>
    </form>
  </section></div>;
}

const socialNetworks = [
  { key: 'instagram', name: 'Instagram', placeholder: 'https://www.instagram.com/username' },
  { key: 'telegram', name: 'Telegram', placeholder: 'https://t.me/username' },
  { key: 'vk', name: 'VK', placeholder: 'https://vk.com/username' },
  { key: 'tiktok', name: 'TikTok', placeholder: 'https://www.tiktok.com/@username' },
  { key: 'twitch', name: 'Twitch', placeholder: 'https://www.twitch.tv/username' },
] as const;

type SocialNetwork = typeof socialNetworks[number]['key'];

function SocialIcon({ network }: { network: SocialNetwork }) {
  return <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" focusable="false">
    {network === 'instagram' && <g fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></g>}
    {network === 'telegram' && <path fill="currentColor" d="M21.5 3.8 2.8 11c-1 .4-1 .9-.2 1.2l4.8 1.5 1.8 5.3c.2.6.1.8.8.8.5 0 .7-.2 1-.5l2.4-2.3 4.9 3.6c.9.5 1.5.2 1.7-.9l3.2-15c.3-1.1-.4-1.5-1.7-.9ZM9 13.4l9.4-5.9c.5-.3.8-.1.4.3l-7.7 7-.3 3.2-1.8-4.6Z"/>}
    {network === 'vk' && <path fill="currentColor" d="M3 5.7h3.6c.3 5.9 2.4 8.4 4 9V5.7h3.4v5.1c1.7-.2 3.3-2.6 3.9-5.1h3.3c-.6 3.1-2.7 5.4-4.2 6.4 1.5.8 3.9 2.7 4.8 6.2h-3.7c-.7-2.4-2.4-4.1-4.1-4.3v4.3h-.5C6.5 18.3 3.2 13.5 3 5.7Z"/>}
    {network === 'tiktok' && <path fill="currentColor" d="M14 2h3.3c.3 2.2 1.5 3.7 3.7 4.1v3.3a8 8 0 0 1-3.7-1.4v8.2a5.8 5.8 0 1 1-5.8-5.8v3.4a2.4 2.4 0 1 0 2.5 2.4V2Z"/>}
    {network === 'twitch' && <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"><path d="M4 3h17v11l-5 5h-4l-3 3v-3H5V3H4Z"/><path d="M11 7v5m5-5v5"/></g>}
  </svg>;
}

export function SocialLinks({ links }: { links: Record<string, string> }) {
  const available = socialNetworks.filter(network => {
    try { return new URL(links?.[network.key] ?? '').protocol === 'https:'; }
    catch { return false; }
  });
  if (!available.length) return null;
  return <div className="profile-social-links" aria-label="Социальные сети">{available.map(network =>
    <a key={network.key} href={links[network.key]} target="_blank" rel="noopener noreferrer" aria-label={network.name} title={network.name} className={`profile-social-link ${network.key}`}><SocialIcon network={network.key}/></a>
  )}</div>;
}

export function ProfileAvatar({ avatar, name }: { avatar: string | null; name: string }) {
  return <span className="profile-avatar" aria-label={`Аватар ${name}`}>
    {avatar ? <img src={avatar} alt="" /> : name[0]?.toUpperCase() || 'T'}
  </span>;
}

export function AuthorStar() {
  return <span className="author-star" aria-label="Проверенный автор" title="Проверенный автор">★</span>;
}

function postPhoto(route: Route) {
  const image = route.category === 'hiking' ? 'hiking' : route.city === 'Париж' ? 'paris' : route.city === 'Казань' ? 'kazan' : route.tags.includes('nightlife') ? 'evening' : route.tags.includes('family') ? 'family' : 'city';
  return route.photo || `/images/${image}.jpg`;
}

export function RoutePosts({ routes, onOpenRoute }: { routes: Route[]; onOpenRoute: (route: Route) => void }) {
  const published = routes.filter(route => route.status === 'published');
  if (!published.length) return <p className="hint">Опубликованных маршрутов пока нет.</p>;
  return <div className="profile-posts">{published.map(route => <article className="profile-post" key={route.id}>
    <button className="profile-post-photo" type="button" aria-label={`Открыть маршрут ${route.title}`} onClick={() => onOpenRoute(route)}><img src={postPhoto(route)} alt={`Фото маршрута «${route.title}»`} loading="lazy" /></button>
    <div className="profile-post-caption">
      <button className="profile-post-title" type="button" onClick={() => onOpenRoute(route)}>{route.title}</button>
      {route.description && <p>{route.description}</p>}
      {(route.city || route.country) && <small>{[route.city, route.country].filter(Boolean).join(', ')}</small>}
      <div className="profile-post-meta"><span>{route.waypoints.length} точек</span>{route.rating !== null && <span>★ {route.rating.toFixed(1)} ({route.rating_count})</span>}</div>
    </div>
  </article>)}</div>;
}

export function Profile({ user, mine, saved, onUpdate, onLogout, onNavigate, onOpenRoute }: { user: User; mine: Route[]; saved: Route[]; onUpdate: (user: User) => void; onLogout: () => Promise<void>; onNavigate: (tab: 'mine' | 'saved') => void; onOpenRoute: (route: Route) => void }) {
  const [name, setName] = useState(user.name);
  const [username, setUsername] = useState(user.username);
  const [bio, setBio] = useState(user.bio);
  const [avatar, setAvatar] = useState(user.avatar);
  const [links, setLinks] = useState(user.social_links ?? {});
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const ownRoutes = mine.filter(route => route.owner_id === user.id);

  function startEditing() {
    setName(user.name); setUsername(user.username); setBio(user.bio); setAvatar(user.avatar); setLinks(user.social_links ?? {});
    setError(''); setNotice(''); setEditing(true);
  }

  async function chooseAvatar(file: File) {
    setPhotoBusy(true); setError('');
    try { setAvatar(await preparePhoto(file)); }
    catch (reason) { setError((reason as Error).message); }
    finally { setPhotoBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault(); if (busy || photoBusy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const social_links = Object.fromEntries(socialNetworks.map(network => [network.key, (links[network.key] ?? '').trim()]).filter(([, value]) => value));
      onUpdate(await request<User>('/auth/me', 'PATCH', {name, username, bio, avatar, social_links}));
      setEditing(false); setNotice('Профиль сохранён.');
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="profile-page">
    <h1>Личный кабинет</h1>
    <div className="profile-card profile-social-card">
      <div className="profile-social-header">
        <ProfileAvatar avatar={user.avatar} name={user.name}/>
        <div className="profile-identity"><h2>{user.name} {user.starred && <AuthorStar/>}</h2><p className="profile-username">@{user.username}</p></div>
        <button className="secondary" type="button" onClick={startEditing}>Редактировать профиль</button>
      </div>
      {user.bio && <p className="profile-bio">{user.bio}</p>}
      <SocialLinks links={user.social_links}/>
      <div className="profile-account-info"><span>{user.email}{user.role === 'admin' && ' · Администратор'}</span><span className={`profile-verification ${user.email_verified ? 'verified' : ''}`}>{user.email_verified ? '✓ Почта подтверждена' : 'Почта не подтверждена'}</span></div>
      {!user.email_verified && user.role !== 'admin' && <p className="profile-verification-note">Для создания маршрутов и сохранения более 10 маршрутов необходимо подтверждение почты администратором.</p>}
      {user.role !== 'admin' && <div className="profile-stats"><span><strong>{ownRoutes.length}/{user.route_limit}</strong> своих маршрутов</span><span><strong>{saved.length}{!user.email_verified ? '/10' : ''}</strong> сохранённых</span></div>}
      {editing && <form className="auth-form profile-edit-form" onSubmit={save}>
        <div className="profile-avatar-edit"><ProfileAvatar avatar={avatar} name={name}/><div><label>Фото профиля<input type="file" accept="image/jpeg,image/png,image/webp" disabled={photoBusy || busy} onChange={event => {const file = event.target.files?.[0]; event.target.value = ''; if (file) void chooseAvatar(file);}} /></label>{avatar && <button className="text-button" type="button" onClick={() => setAvatar(null)} disabled={photoBusy || busy}>Удалить аватар</button>}</div></div>
        <label>Имя<input required value={name} onChange={event => setName(event.target.value)} maxLength={100} /></label>
        <label>Никнейм<input required minLength={3} maxLength={32} pattern="[A-Za-z0-9_]{3,32}" value={username} onChange={event => setUsername(event.target.value)} autoCapitalize="none" /></label>
        <label>О себе<textarea rows={3} value={bio} maxLength={150} onChange={event => setBio(event.target.value)} placeholder="Расскажите о себе и любимых местах"/><small className="hint profile-bio-count">{bio.length}/150</small></label>
        <fieldset className="profile-social-fields"><legend>Социальные сети</legend>{socialNetworks.map(network => <label key={network.key}>{network.name}<input type="url" maxLength={300} value={links[network.key] ?? ''} placeholder={network.placeholder} onChange={event => setLinks(previous => ({...previous, [network.key]: event.target.value}))}/></label>)}</fieldset>
        <div className="profile-actions"><button className="primary" disabled={busy || photoBusy}>{photoBusy ? 'Обработка фото…' : busy ? 'Сохранение…' : 'Сохранить профиль'}</button><button className="secondary" type="button" onClick={() => setEditing(false)} disabled={busy || photoBusy}>Отмена</button></div>
      </form>}
      {notice && <p className="notice" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}
      <div className="profile-actions"><button className="secondary" onClick={() => onNavigate('mine')}>{user.role === 'admin' ? 'Управление маршрутами' : 'Мои маршруты'} ({mine.length})</button><button className="secondary" onClick={() => onNavigate('saved')}>Сохранённые ({saved.length})</button><button className="secondary" disabled={busy} onClick={async () => {setBusy(true); try {await onLogout();} catch (reason) {setError((reason as Error).message);} finally {setBusy(false);}}}>Выйти</button></div>
    </div>
    <h2 className="profile-feed-title">Моя лента</h2>
    <RoutePosts routes={ownRoutes} onOpenRoute={onOpenRoute}/>
  </section>;
}


