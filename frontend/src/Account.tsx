import { useState, useEffect, type FormEvent } from 'react';
import { request, type User, type Route } from './api';
import { currentSeason, seasonLogo } from './SeasonalIntro';

export function Icon({ name }: { name: 'home' | 'bookmark' | 'plus' | 'users' | 'bell' | 'user' | 'all' | 'long' | 'sea' | 'budget' | 'hot' }) {
  const paths = { all: <><circle cx="12" cy="12" r="9"/><path d="m15 9-2 4-4 2 2-4z"/></>, long: <path d="M4 19 20 5M10 5h10v10"/>, sea: <path d="M3 9c3-4 6 4 9 0s6 4 9 0M3 15c3-4 6 4 9 0s6 4 9 0"/>, budget: <path d="M8 20V4h5a5 5 0 0 1 0 10H6m0 3h10"/>, hot: <path d="M12 3c1 5 6 6 6 12a6 6 0 1 1-12 0c0-3 2-6 4-7 0 3 2 4 2 4z"/>, home: <><path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/></>, bookmark: <path d="M6 3h12v18l-6-4-6 4z"/>, plus: <><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></>, users: <><circle cx="10" cy="8" r="3"/><path d="M3 20v-2a7 7 0 0 1 14 0v2M17 5a3 3 0 0 1 0 6M21 20v-2a6 6 0 0 0-3-5"/></>, bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>, user: <><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></> };
  return <svg className="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function AuthDialog({ onClose, onSuccess }: { onClose: () => void; onSuccess: (user: User) => void }) {
  const [register, setRegister] = useState(false);
  const [accountType, setAccountType] = useState<User['account_type']>('individual');
  const [organizationName, setOrganizationName] = useState('');
  const [name, setName] = useState('');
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
    try { onSuccess(await request<User>(register ? '/auth/register' : '/auth/login', 'POST', register ? { name, email, password, account_type: accountType, organization_name: accountType === "organization" ? organizationName : null } : { email, password })); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="auth-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="auth-title" className="auth-dialog">
    <div className="auth-header"><div className="auth-brand"><img src={seasonLogo(currentSeason())} alt=""/><h2 id="auth-title">{register ? 'Создать аккаунт' : 'Войти в TripBuild'}</h2></div><button className="icon-button" type="button" aria-label="Закрыть" onClick={onClose}>×</button></div>
    <div className="auth-tabs"><button type="button" className={!register ? 'active' : ''} onClick={() => {setRegister(false); setError('');}}>Вход</button><button type="button" className={register ? 'active' : ''} onClick={() => {setRegister(true); setError('');}}>Регистрация</button></div>
    <form className="auth-form" onSubmit={submit}>
      {register && <><div className="auth-tabs" aria-label="Тип аккаунта"><button type="button" aria-pressed={accountType === "individual"} className={accountType === "individual" ? "active" : ""} onClick={() => setAccountType("individual")}>Физлицо</button><button type="button" aria-pressed={accountType === "organization"} className={accountType === "organization" ? "active" : ""} onClick={() => setAccountType("organization")}>Организация</button></div><p className="hint">{accountType === "individual" ? "До 5 собственных маршрутов." : "Стартовый тариф — 25 маршрутов. Доступны тарифы 100 и 500 через администратора."}</p>{accountType === "organization" && <label>Название организации<input required maxLength={120} value={organizationName} onChange={event => setOrganizationName(event.target.value)} autoComplete="organization"/></label>}</>}{register && <label>Имя<input value={name} onChange={event => setName(event.target.value)} required maxLength={100} autoComplete="name" /></label>}
      <label>{register ? 'Электронная почта' : 'Почта или логин'}<input type={register ? 'email' : 'text'} value={email} onChange={event => setEmail(event.target.value)} required autoFocus autoComplete={register ? 'email' : 'username'} /></label>
      <label>Пароль<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={register ? 8 : undefined} autoComplete={register ? 'new-password' : 'current-password'} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary wide" disabled={busy}>{busy ? 'Подождите…' : register ? 'Зарегистрироваться' : 'Войти'}</button>
    </form>
  </section></div>;
}

export function Profile({ user, mine, saved, onUpdate, onLogout, onNavigate }: { user: User; mine: Route[]; saved: Route[]; onUpdate: (user: User) => void; onLogout: () => Promise<void>; onNavigate: (tab: 'mine' | 'saved') => void }) {
  const [name, setName] = useState(user.name);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try { onUpdate(await request<User>('/auth/me', 'PATCH', {name})); setNotice('Имя сохранено.'); }
    catch (error) { setError((error as Error).message); } finally { setBusy(false); }
  }
  return <section className="profile-page"><h1>Личный кабинет</h1><div className="profile-card"><div className="avatar">{user.name[0]?.toUpperCase()}</div><h2>{user.name}</h2><p>{user.email}{user.role === 'admin' ? ' · Администратор' : ''}</p>{user.role !== 'admin' && <p>{user.account_type === 'organization' ? user.organization_name : 'Физическое лицо'} · {mine.length} из {user.route_limit} маршрутов</p>}<form className="auth-form" onSubmit={save}><label>Имя<input required value={name} onChange={event => setName(event.target.value)} maxLength={100} /></label><button className="primary" disabled={busy}>Сохранить</button></form>{notice && <p className="notice" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}<div className="profile-actions"><button className="secondary" onClick={() => onNavigate('mine')}>{user.role === 'admin' ? 'Управление маршрутами' : 'Мои маршруты'} ({mine.length})</button><button className="secondary" onClick={() => onNavigate('saved')}>Сохранённые ({saved.length})</button><button className="secondary" disabled={busy} onClick={async () => {setBusy(true); try {await onLogout();} catch (error) {setError((error as Error).message);} finally {setBusy(false);}}}>Выйти</button></div></div></section>;
}


