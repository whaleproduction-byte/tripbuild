import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { request } from './api';
import { currentSeason, seasonLogo } from './SeasonalIntro';

type Message = { role: 'user' | 'assistant'; content: string };
type Thread = { manager: string | null; closed: boolean; messages: { id: number; role: 'user' | 'manager'; content: string }[] };
type Result = { reply: string; brief: string; ready: boolean; submitted: boolean };

type SavedChat = { requestId: string; messages: Message[]; result: Result };
const storageKey = 'tripbuild-tour-chat';
function loadChat(): SavedChat | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as SavedChat | null;
    return saved?.result?.submitted && typeof saved.requestId === 'string' && Array.isArray(saved.messages) ? saved : null;
  } catch {
    return null;
  }
}
export default function TourChat() {
  const [saved] = useState(loadChat);
  const [thread, setThread] = useState<Thread | null>(null);
  const [threadError, setThreadError] = useState('');
  const [threadBusy, setThreadBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(saved?.messages ?? []);
  const [draft, setDraft] = useState('');
  const [result, setResult] = useState<Result | null>(saved?.result ?? null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState<Message[] | null>(null);
  const id = useRef(saved?.requestId ?? crypto.randomUUID());
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    request<{ enabled: boolean }>('/tour-chat/config').then(data => setEnabled(data.enabled)).catch(() => {});
  }, []);
  useEffect(() => {
    if (open) end.current?.scrollIntoView({ block: 'nearest' });
  }, [open, messages, busy, result, error, thread?.messages.length, thread?.manager, thread?.closed, threadError]);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open || !result?.submitted || thread?.closed) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const path = '/tour-chat/' + id.current + '/thread';
    async function poll() {
      try {
        const response = await request<Thread>(path);
        if (active) { setThread(response); setThreadError(previous => previous === 'Не удалось обновить переписку. Повторяем подключение…' ? '' : previous); }
      } catch {
        if (active) setThreadError('Не удалось обновить переписку. Повторяем подключение…');
      } finally {
        if (active) timer = setTimeout(poll, 4000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [open, result?.submitted, thread?.closed]);
  async function sendThread(event: FormEvent) {
    event.preventDefault();
    if (!thread?.manager || thread.closed || threadBusy || !draft.trim()) return;
    setThreadBusy(true);
    setThreadError('');
    try {
      const response = await request<Thread>('/tour-chat/' + id.current + '/thread', 'POST', { content: draft.trim() });
      setThread(response);
      setDraft('');
    } catch (reason) {
      setThreadError((reason as Error).message);
    } finally {
      setThreadBusy(false);
    }
  }
  function close() {
    setOpen(false);
    launcher.current?.focus();
  }
  async function send(next: Message[]) {
    if (sending.current) return;
    sending.current = true;

    setAttempt(next);
    setBusy(true);
    setError('');
    try {
      const response = await request<Result>('/tour-chat', 'POST', { request_id: id.current, messages: next, submit: true });
      setResult(response);
      const updated: Message[] = [...next, { role: 'assistant', content: response.reply }];
      if (response.ready && !response.submitted) throw new Error('Не удалось передать заявку специалисту. Повторите отправку.');
      setMessages(updated);
      if (response.submitted) {
        try {
          sessionStorage.setItem(storageKey, JSON.stringify({ requestId: id.current, messages: updated, result: response }));
        } catch { /* The active chat remains usable when storage is unavailable. */ }
      }
      setAttempt(null);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      sending.current = false;

      setBusy(false);
    }
  }
  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }
  function onSend(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim() || busy || attempt || messages.length >= 18) return;
    const next: Message[] = [...messages, { role: 'user', content: draft.trim() }];
    setMessages(next);
    setDraft('');
    setResult(null);
    void send(next);
  }
  function restart() {
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be unavailable. */ }
    id.current = crypto.randomUUID();
    setThread(null);
    setThreadError('');
    setMessages([]);
    setResult(null);
    setAttempt(null);
    setError('');
    setDraft('');
  }
  if (!enabled) return null;
  return <>
    <button ref={launcher} className="tour-launcher" type="button" aria-expanded={open} aria-controls="tour-chat" onClick={() => open ? close() : setOpen(true)}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M20 11.5a8 8 0 0 1-8 8H5l1.5-4A8 8 0 1 1 20 11.5Z"/><path d="m9 12 2 2 4-5"/></svg>
      Подобрать маршрут
    </button>
    {open && <section id="tour-chat" className="tour-chat" role="dialog" aria-modal="false" aria-labelledby="tour-title" onKeyDown={event => { if (event.key === 'Escape') close(); }}>
      <header className="tour-chat-header">
        <div className="tour-brand"><img src={seasonLogo(currentSeason())} alt=""/><div><h2 id="tour-title">Подберём маршрут</h2><p>Помощник TripBuild</p></div></div>
        <button type="button" className="icon-button" aria-label="Закрыть чат" onClick={close}>✕</button>
      </header>
      <div className="tour-chat-history" role="log" aria-live="polite">
        <p className="tour-message assistant">Привет! Давайте соберём путешествие под ваши пожелания. Куда хотите отправиться, на сколько дней и с кем? Расскажите также о бюджете. Когда бриф будет готов, автоматически передам его организатору, и специалист подключится к чату.</p>
        {messages.map((message, index) => <p key={index} className={'tour-message ' + message.role}>{message.content}</p>)}
        {result?.ready && result.brief && <div className="tour-brief"><strong>Ваши пожелания к туру</strong><p>{result.brief}</p></div>}
        {result?.submitted && <div className="tour-handoff"><p className="tour-success" role="status">Заявка сохранена для организатора.</p><p className="tour-thread-status" role="status">{thread?.closed ? 'Заявка завершена менеджером' + (thread.manager ? ' · ' + thread.manager : '') : thread?.manager ? 'На связи: ' + thread.manager : 'Ожидаем подключения менеджера…'}</p>{thread?.messages.map(message => <p key={message.id} className={'tour-message ' + (message.role === 'manager' ? 'assistant' : 'user')}><strong className="tour-message-author">{message.role === 'manager' ? thread.manager || 'Менеджер' : 'Вы'}</strong>{message.content}</p>)}{threadError && <p role="alert" className="tour-thread-status">{threadError}</p>}</div>}
        {busy && <p className="tour-message assistant" role="status">Подбираю детали путешествия…</p>}
        {error && <div className="tour-brief" role="alert"><p>{error}</p>{attempt && <button className="secondary" disabled={busy} onClick={() => void send(attempt)}>Повторить запрос</button>}</div>}
        <div ref={end} />
      </div>
      {result?.submitted ? thread?.closed ? <div className="tour-composer"><button type="button" className="secondary wide" onClick={restart}>Новый запрос на тур</button></div> : <form className="tour-composer" onSubmit={sendThread}>
        <label htmlFor="tour-message">Сообщение менеджеру</label>
        <textarea id="tour-message" ref={input} value={draft} maxLength={1500} placeholder={thread?.manager ? 'Уточните детали поездки…' : 'Менеджер скоро сможет ответить'} onChange={event => setDraft(event.target.value)} onKeyDown={onComposerKeyDown} disabled={!thread?.manager || thread.closed || threadBusy} rows={2}/>
        <div className="tour-composer-actions"><button type="button" className="text-button" disabled={threadBusy} onClick={restart}>Новый запрос на тур</button><button type="submit" className="primary" disabled={!thread?.manager || thread.closed || threadBusy || !draft.trim()}>Отправить</button></div>
      </form> : <form className="tour-composer" onSubmit={onSend}>
        <label htmlFor="tour-message">Ваши пожелания</label>
        <textarea id="tour-message" ref={input} value={draft} maxLength={1500} placeholder="Например, выходные на Урале вдвоём…" onChange={event => setDraft(event.target.value)} onKeyDown={onComposerKeyDown} disabled={busy || !!attempt || messages.length >= 18} rows={2}/>
        <p>Пожелания обрабатываются ИИ. Не вводите конфиденциальные данные.</p>
        {messages.length >= 18 && <p>Достигнут лимит диалога. {result?.ready ? 'Передаём готовый бриф.' : 'Начните новый запрос.'}</p>}
        <div className="tour-composer-actions"><button type="button" className="text-button" disabled={busy} onClick={restart}>Начать заново</button><button type="submit" className="primary" disabled={busy || !!attempt || !draft.trim() || messages.length >= 18}>Отправить</button></div>
      </form>}
    </section>}
  </>;
}






