import asyncio
import json
import os
import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StringConstraints
from typing import Annotated

router = APIRouter(prefix='/api/v1/tour-chat')
DEFAULT_DESTINATION = 'Индивидуальный тур'


def get_destination(text):
    match = re.search(r'(?:^|[.;\n])\s*(?:📍\s*)?(?:Место|Направление)\s*:\s*([^.;\n]+)', text, re.IGNORECASE)
    return match.group(1).strip()[:48] if match else DEFAULT_DESTINATION


def customer_message(request_id, destination, manager, content):
    return f'🧳 Заявка #{str(request_id)[-8:]} · {destination}\nМенеджер: {manager}\n💬 Клиент: {content}'


@contextmanager
def connect(path):
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    try:
        db.execute('PRAGMA foreign_keys=ON')
        with db:
            yield db
    finally:
        db.close()


def initialize(path):
    with connect(path) as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS tour_threads (
                request_id TEXT PRIMARY KEY, manager_id INTEGER, manager TEXT, card_id INTEGER UNIQUE,
                destination TEXT NOT NULL DEFAULT 'Индивидуальный тур', closed INTEGER NOT NULL DEFAULT 0,
                card_text TEXT NOT NULL DEFAULT '', brief TEXT NOT NULL DEFAULT '',
                history TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS tour_thread_messages (
                id INTEGER PRIMARY KEY, request_id TEXT NOT NULL REFERENCES tour_threads(request_id),
                role TEXT NOT NULL, content TEXT NOT NULL, telegram_update_id INTEGER UNIQUE, telegram_message_id INTEGER
            );
            CREATE TABLE IF NOT EXISTS tour_poll_cursor (id INTEGER PRIMARY KEY CHECK(id=1), offset INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS tour_ai_usage (day TEXT PRIMARY KEY, calls INTEGER NOT NULL);
            INSERT OR IGNORE INTO tour_poll_cursor VALUES(1,0);
        ''')
        columns = {row['name'] for row in db.execute('PRAGMA table_info(tour_thread_messages)')}
        if 'telegram_message_id' not in columns:
            db.execute('ALTER TABLE tour_thread_messages ADD COLUMN telegram_message_id INTEGER')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS tour_telegram_message_id ON tour_thread_messages(telegram_message_id) WHERE telegram_message_id IS NOT NULL')
        thread_columns = {row['name'] for row in db.execute('PRAGMA table_info(tour_threads)')}
        if 'destination' not in thread_columns:
            db.execute("ALTER TABLE tour_threads ADD COLUMN destination TEXT NOT NULL DEFAULT 'Индивидуальный тур'")
        if 'closed' not in thread_columns:
            db.execute('ALTER TABLE tour_threads ADD COLUMN closed INTEGER NOT NULL DEFAULT 0')
        if 'card_text' not in thread_columns:
            db.execute("ALTER TABLE tour_threads ADD COLUMN card_text TEXT NOT NULL DEFAULT ''")
        if 'brief' not in thread_columns:
            db.execute("ALTER TABLE tour_threads ADD COLUMN brief TEXT NOT NULL DEFAULT ''")
        if 'history' not in thread_columns:
            db.execute("ALTER TABLE tour_threads ADD COLUMN history TEXT NOT NULL DEFAULT '[]'")
        if 'updated_at' not in thread_columns:
            db.execute("ALTER TABLE tour_threads ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''")
            db.execute("UPDATE tour_threads SET updated_at=CURRENT_TIMESTAMP WHERE updated_at=''")
        db.executescript('''
            CREATE TRIGGER IF NOT EXISTS tour_thread_updated AFTER UPDATE OF manager_id,closed ON tour_threads
            BEGIN UPDATE tour_threads SET updated_at=CURRENT_TIMESTAMP WHERE request_id=NEW.request_id; END;
            CREATE TRIGGER IF NOT EXISTS tour_message_updated AFTER INSERT ON tour_thread_messages
            BEGIN UPDATE tour_threads SET updated_at=CURRENT_TIMESTAMP WHERE request_id=NEW.request_id; END;
        ''')


def confirmed(path, request_id, brief='', messages=None, reply='', notify=False):
    history = list(messages or [])
    if reply:
        history.append({'role': 'assistant', 'content': reply})
    with connect(path) as db:
        inserted = db.execute('INSERT OR IGNORE INTO tour_threads(request_id,destination,brief,history,updated_at) VALUES(?,?,?,?,CURRENT_TIMESTAMP)', (str(request_id), get_destination(brief), brief, json.dumps(history, ensure_ascii=False)))
        if notify and inserted.rowcount:
            db.execute('INSERT INTO crm_notifications(request_id) VALUES(?)', (str(request_id),))


def settings():
    token = os.getenv('TRIPBUILD_TELEGRAM_BOT_TOKEN')
    chat_id = os.getenv('TRIPBUILD_TELEGRAM_CHAT_ID')
    return (token, int(chat_id)) if token and chat_id and chat_id.lstrip('-').isdigit() else None


def reserve_ai_call(path, day, limit):
    with connect(path) as db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT calls FROM tour_ai_usage WHERE day=?', (day,)).fetchone()
        if row and row['calls'] >= limit:
            raise HTTPException(429, 'Дневной лимит помощника исчерпан. Попробуйте завтра.')
        db.execute('INSERT INTO tour_ai_usage(day,calls) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET calls=calls+1', (day,))


async def telegram(client, token, method, payload):
    response = await client.post(f'https://api.telegram.org/bot{token}/{method}', json=payload)
    response.raise_for_status()
    body = response.json()
    if not body.get('ok'):
        raise ValueError('Telegram operation failed')
    return body['result']


def process_update(path, chat_id, update):
    callback = update.get('callback_query')
    update_id = update['update_id']
    answer = None
    with connect(path) as db:
        db.execute('BEGIN IMMEDIATE')
        if update_id < db.execute('SELECT offset FROM tour_poll_cursor WHERE id=1').fetchone()[0]:
            return None
        if callback:
            message = callback.get('message', {})
            sender = callback.get('from', {})
            data = callback.get('data', '')
            action, _, identifier = data.partition(':')
            if message.get('chat', {}).get('id') == chat_id and action in ('take', 'close') and not sender.get('is_bot'):
                try:
                    request_id = str(UUID(identifier))
                except ValueError:
                    request_id = ''
                manager = ' '.join(filter(None, [sender.get('first_name'), sender.get('last_name')]))[:120] or 'Менеджер'
                row = db.execute('SELECT manager_id, card_id, closed FROM tour_threads WHERE request_id=?', (request_id,)).fetchone()
                if row is None:
                    answer = 'Заявка пока недоступна. Повторите позже.'
                elif action == 'close':
                    forwarded = db.execute('SELECT 1 FROM tour_thread_messages WHERE request_id=? AND role=? AND telegram_message_id=?', (request_id, 'user', message['message_id'])).fetchone()
                    if row['manager_id'] != sender['id'] or (row['card_id'] != message['message_id'] and not forwarded):
                        answer = 'Завершить заявку может только назначенный менеджер.'
                    elif row['closed']:
                        answer = 'Вы завершили заявку.'
                    else:
                        db.execute('UPDATE tour_threads SET closed=1 WHERE request_id=?', (request_id,))
                        answer = 'Вы завершили заявку.'
                elif row['closed']:
                    answer = 'Заявка уже завершена.'
                elif row['manager_id'] is not None:
                    if row['manager_id'] == sender['id'] and row['card_id'] is None:
                        db.execute('UPDATE tour_threads SET card_id=?,card_text=? WHERE request_id=?', (message['message_id'], message.get('text', ''), request_id))
                        answer = 'Вы приняли заявку.'
                    else:
                        answer = 'Заявка уже принята.'
                else:
                    db.execute('''UPDATE tour_threads SET manager_id=?, manager=?, card_id=?, card_text=?,
                        destination=CASE WHEN destination=? THEN ? ELSE destination END
                        WHERE request_id=? AND manager_id IS NULL''', (sender['id'], manager, message['message_id'], message.get('text', ''), DEFAULT_DESTINATION, get_destination(message.get('text', '')), request_id))
                    answer = 'Вы приняли заявку.'
            else:
                answer = 'Действие недоступно.'
        message = update.get('message', {})
        sender_id = message.get('from', {}).get('id')
        content = message.get('text', '').strip()
        original = message.get('reply_to_message', {}).get('message_id')
        if message.get('chat', {}).get('id') == chat_id and original and sender_id and 0 < len(content) <= 4000:
            target = db.execute('''SELECT request_id FROM tour_threads WHERE closed=0 AND manager_id=? AND (card_id=? OR request_id IN (
                SELECT request_id FROM tour_thread_messages WHERE role='user' AND telegram_message_id=?
            ))''', (sender_id, original, original)).fetchone()
            if target:
                db.execute('INSERT OR IGNORE INTO tour_thread_messages(request_id,role,content,telegram_update_id) VALUES(?,?,?,?)', (target['request_id'], 'manager', content, update_id))
        db.execute('UPDATE tour_poll_cursor SET offset=? WHERE id=1', (update_id + 1,))
    return answer


async def poll(path: Path):
    config = settings()
    if not config:
        return
    token, chat_id = config
    async with httpx.AsyncClient(timeout=35) as client:
        while True:
            try:
                with connect(path) as db:
                    offset = db.execute('SELECT offset FROM tour_poll_cursor WHERE id=1').fetchone()[0]
                updates = await telegram(client, token, 'getUpdates', {'offset': offset, 'timeout': 25, 'allowed_updates': ['message', 'callback_query']})
                for update in updates:
                    answer = process_update(path, chat_id, update)
                    if answer:
                        try:
                            await telegram(client, token, 'answerCallbackQuery', {'callback_query_id': update['callback_query']['id'], 'text': answer})
                        except (httpx.HTTPError, ValueError):
                            pass
                        if answer in ('Вы приняли заявку.', 'Вы завершили заявку.'):
                            try:
                                card = update['callback_query']['message']
                                sender = update['callback_query']['from']
                                manager = ' '.join(filter(None, [sender.get('first_name'), sender.get('last_name')]))[:120] or 'Менеджер'
                                text = card.get('text', '')
                                request_id = update['callback_query']['data'].partition(':')[2]
                                taking = answer == 'Вы приняли заявку.'
                                keyboard = [[{'text': 'Завершить заявку', 'callback_data': f'close:{request_id}'}]] if taking else []
                                status = f'Статус: в работе — {manager}' if taking else f'Статус: завершена — {manager}'
                                updated = re.sub(r'Статус: (?:ожидает менеджера|в работе[^\n]*|завершена[^\n]*)', lambda _: status, text, count=1)
                                if updated != text:
                                    await telegram(client, token, 'editMessageText', {'chat_id': chat_id, 'message_id': card['message_id'], 'text': updated, 'reply_markup': {'inline_keyboard': keyboard}})
                                else:
                                    await telegram(client, token, 'editMessageReplyMarkup', {'chat_id': chat_id, 'message_id': card['message_id'], 'reply_markup': {'inline_keyboard': keyboard}})
                                if not taking:
                                    with connect(path) as db:
                                        original = db.execute('SELECT card_id,card_text FROM tour_threads WHERE request_id=?', (request_id,)).fetchone()
                                    if original['card_id'] != card['message_id']:
                                        original_card = card.get('reply_to_message', {})
                                        original_text = original['card_text'] or (original_card.get('text', '') if original_card.get('message_id') == original['card_id'] else '')
                                        updated_original = re.sub(r'Статус: (?:ожидает менеджера|в работе[^\n]*|завершена[^\n]*)', lambda _: status, original_text, count=1)
                                        if updated_original != original_text:
                                            await telegram(client, token, 'editMessageText', {'chat_id': chat_id, 'message_id': original['card_id'], 'text': updated_original, 'reply_markup': {'inline_keyboard': []}})
                                        else:
                                            await telegram(client, token, 'editMessageReplyMarkup', {'chat_id': chat_id, 'message_id': original['card_id'], 'reply_markup': {'inline_keyboard': []}})
                                            await telegram(client, token, 'sendMessage', {'chat_id': chat_id, 'text': status, 'reply_parameters': {'message_id': original['card_id']}})
                            except (httpx.HTTPError, ValueError):
                                pass
            except (httpx.HTTPError, ValueError, sqlite3.Error):
                await asyncio.sleep(5)


def thread_data(path, request_id):
    with connect(path) as db:
        thread = db.execute('SELECT * FROM tour_threads WHERE request_id=?', (str(request_id),)).fetchone()
        if not thread:
            raise HTTPException(404, 'Заявка не найдена.')
        messages = db.execute('SELECT id,role,content FROM tour_thread_messages WHERE request_id=? ORDER BY id', (str(request_id),)).fetchall()
        return {'manager': thread['manager'], 'messages': [dict(message) for message in messages], 'closed': bool(thread['closed'])}


class ThreadInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=3800)]


@router.get('/{request_id}/thread')
def get_thread(request_id: UUID, request: Request):
    return thread_data(request.app.state.database, request_id)


@router.post('/{request_id}/thread')
async def send_thread(request_id: UUID, payload: ThreadInput, request: Request):
    path = request.app.state.database
    with connect(path) as db:
        row = db.execute('SELECT manager_id, manager, card_id, destination, closed FROM tour_threads WHERE request_id=?', (str(request_id),)).fetchone()
        if row is None:
            raise HTTPException(404, 'Заявка не найдена.')
        if row['closed']:
            raise HTTPException(409, 'Заявка завершена.')
        if row['manager_id'] is None:
            raise HTTPException(409, 'Дождитесь подключения менеджера.')
        card_id = row['card_id']
        text = customer_message(request_id, row['destination'], row['manager'], payload.content)
    if card_id is None or getattr(request.app.state, 'crm_only', False):
        with connect(path) as db:
            db.execute('INSERT INTO tour_thread_messages(request_id,role,content) VALUES(?,?,?)', (str(request_id), 'user', payload.content))
        return thread_data(path, request_id)
    config = settings()
    if not config:
        raise HTTPException(503, 'Связь с менеджером временно недоступна.')
    token, chat_id = config
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            sent = await telegram(client, token, 'sendMessage', {'chat_id': chat_id, 'text': text, 'reply_parameters': {'message_id': card_id}, 'reply_markup': {'inline_keyboard': [[{'text': 'Завершить заявку', 'callback_data': f'close:{request_id}'}]]}})
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, 'Сообщение не удалось доставить. Повторите позже.') from None
    with connect(path) as db:
        db.execute('INSERT INTO tour_thread_messages(request_id,role,content,telegram_message_id) VALUES(?,?,?,?)', (str(request_id), 'user', payload.content, sent['message_id']))
    return thread_data(path, request_id)
