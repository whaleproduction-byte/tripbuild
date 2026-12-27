import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from urllib.parse import parse_qsl
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request

from .tour_thread import connect, ThreadInput

router = APIRouter(prefix='/api/v1/manager/tours')


@dataclass(frozen=True)
class Manager:
    id: int
    name: str


def manager_identity(request: Request):
    authorization = request.headers.get('authorization', '')
    token = os.getenv('TRIPBUILD_TELEGRAM_BOT_TOKEN', '')
    allowed = {value.strip() for value in os.getenv('TRIPBUILD_TELEGRAM_MANAGER_IDS', '').split(',') if value.strip()}
    if not token or not allowed or not authorization.startswith('tma ') or len(authorization) > 16000:
        raise HTTPException(401, 'Войдите через Telegram.')
    try:
        pairs = parse_qsl(authorization[4:], keep_blank_values=True, strict_parsing=True)
        fields = dict(pairs)
        if len(pairs) != len(fields):
            raise ValueError('Duplicate fields')
        received = fields.pop('hash')
        data = '\n'.join(f'{key}={value}' for key, value in sorted(fields.items()))
        secret = hmac.new(b'WebAppData', token.encode(), hashlib.sha256).digest()
        expected = hmac.new(secret, data.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(received, expected):
            raise ValueError('Invalid signature')
        age = time.time() - int(fields['auth_date'])
        if not -60 <= age <= 86400:
            raise ValueError('Expired data')
        user = json.loads(fields['user'])
        if type(user['id']) is not int:
            raise ValueError('Invalid user id')
        name = ' '.join(filter(None, [user.get('first_name'), user.get('last_name')]))[:120] or 'Менеджер'
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(401, 'Не удалось проверить вход через Telegram.') from None
    if str(user['id']) not in allowed:
        raise HTTPException(403, 'Нет доступа к заявкам.')
    return Manager(user['id'], name)


def basic(row, manager):
    return {'request_id': row['request_id'], 'crm_ref': row['crm_ref'], 'destination': row['destination'], 'brief': row['brief'] if manager.id == -1 or row['manager_id'] in (None, manager.id) else '', 'manager': row['manager'], 'manager_id': row['manager_id'], 'closed': bool(row['closed']), 'updated_at': row['updated_at']}


def lookup(db, request_id):
    row = db.execute('SELECT rowid AS crm_ref, * FROM tour_threads WHERE request_id=?', (str(request_id),)).fetchone()
    if row is None:
        raise HTTPException(404, 'Заявка не найдена.')
    return row


def detail(db, request_id, manager):
    row = lookup(db, request_id)
    if manager.id != -1 and row['manager_id'] not in (None, manager.id):
        raise HTTPException(403, 'Заявка назначена другому менеджеру.')
    messages = db.execute('SELECT id,role,content FROM tour_thread_messages WHERE request_id=? ORDER BY id', (str(request_id),)).fetchall()
    return {**basic(row, manager), 'history': json.loads(row['history']), 'messages': [dict(message) for message in messages]}


def require_assigned(row, manager):
    if row['manager_id'] != manager.id and not (manager.id == -1 and row['manager_id'] is not None):
        raise HTTPException(403, 'Заявка не назначена вам.')


@router.get('')
def tours(request: Request, manager: Manager = Depends(manager_identity)):
    with connect(request.app.state.database) as db:
        rows = db.execute('SELECT rowid AS crm_ref, * FROM tour_threads ORDER BY closed, updated_at DESC, rowid DESC').fetchall()
        return [basic(row, manager) for row in rows]


@router.get('/{request_id}')
def tour(request_id: UUID, request: Request, manager: Manager = Depends(manager_identity)):
    with connect(request.app.state.database) as db:
        return detail(db, request_id, manager)


@router.post('/{request_id}/claim')
def claim(request_id: UUID, request: Request, manager: Manager = Depends(manager_identity)):
    with connect(request.app.state.database) as db:
        db.execute('BEGIN IMMEDIATE')
        row = lookup(db, request_id)
        if row['closed']:
            raise HTTPException(409, 'Заявка завершена.')
        if row['manager_id'] not in (None, manager.id):
            raise HTTPException(409, 'Заявка уже принята другим менеджером.')
        if row['manager_id'] is None:
            db.execute('UPDATE tour_threads SET manager_id=?,manager=? WHERE request_id=?', (manager.id, manager.name, str(request_id)))
        return detail(db, request_id, manager)


@router.post('/{request_id}/message')
def message(request_id: UUID, payload: ThreadInput, request: Request, manager: Manager = Depends(manager_identity)):
    with connect(request.app.state.database) as db:
        db.execute('BEGIN IMMEDIATE')
        row = lookup(db, request_id)
        require_assigned(row, manager)
        if row['closed']:
            raise HTTPException(409, 'Заявка завершена.')
        db.execute('INSERT INTO tour_thread_messages(request_id,role,content) VALUES(?,?,?)', (str(request_id), 'manager', payload.content))
        return detail(db, request_id, manager)


@router.post('/{request_id}/close')
def close(request_id: UUID, request: Request, manager: Manager = Depends(manager_identity)):
    with connect(request.app.state.database) as db:
        db.execute('BEGIN IMMEDIATE')
        row = lookup(db, request_id)
        require_assigned(row, manager)
        if not row['closed']:
            db.execute('UPDATE tour_threads SET closed=1 WHERE request_id=?', (str(request_id),))
        return detail(db, request_id, manager)
