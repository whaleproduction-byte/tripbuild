import os
import secrets
import time
from collections import deque

from fastapi import APIRouter, HTTPException, Request, Response

from .auth import Login, secure_cookie, token_hash, verify_password
from .manager import Manager
from .tour_thread import connect

router = APIRouter(prefix='/api/v1/crm/auth')
COOKIE = 'tripbuild_crm_session'
LIFETIME = 8 * 3600


def initialize_sessions(path):
    with connect(path) as db:
        db.execute('CREATE TABLE IF NOT EXISTS crm_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)')


def worker_identity(request: Request):
    token = request.cookies.get(COOKIE)
    if token:
        with connect(request.app.state.database) as db:
            row = db.execute('SELECT 1 FROM crm_sessions WHERE token_hash=? AND expires_at>?',
                             (token_hash(token), int(time.time()))).fetchone()
        if row:
            return Manager(-1, request.app.state.crm_username)
    raise HTTPException(401, 'Войдите в CRM.')


def check_origin(request: Request):
    origin = request.headers.get('origin')
    expected = os.getenv('TRIPBUILD_CRM_PUBLIC_ORIGIN') or str(request.base_url)
    if origin and origin.rstrip('/') != expected.rstrip('/'):
        raise HTTPException(403, 'Недопустимый источник запроса.')


@router.post('/login')
def login(payload: Login, request: Request, response: Response):
    check_origin(request)
    attempts: deque = request.app.state.crm_attempts
    with request.app.state.crm_login_lock:
        now = time.monotonic()
        while attempts and now - attempts[0] >= 60:
            attempts.popleft()
        if len(attempts) >= 5:
            raise HTTPException(429, 'Повторите вход через минуту.', headers={'Retry-After': '60'})
        attempts.append(now)
        if not request.app.state.crm_password_hash:
            raise HTTPException(503, 'Вход в CRM ещё не настроен.')
        valid = verify_password(payload.password, request.app.state.crm_password_hash)
        if not valid or payload.email != request.app.state.crm_username:
            raise HTTPException(401, 'Неверный логин или пароль.')
    token = secrets.token_urlsafe(32)
    with connect(request.app.state.database) as db:
        db.execute('DELETE FROM crm_sessions WHERE expires_at<=? OR token_hash=?',
                   (int(time.time()), token_hash(request.cookies.get(COOKIE, ''))))
        db.execute('INSERT INTO crm_sessions VALUES(?,?)', (token_hash(token), int(time.time()) + LIFETIME))
    response.set_cookie(COOKIE, token, max_age=LIFETIME, httponly=True, secure=secure_cookie(request), samesite='strict')
    return {'ok': True}


@router.get('/me')
def me(request: Request):
    return {'name': worker_identity(request).name}


@router.post('/logout')
def logout(request: Request, response: Response):
    check_origin(request)
    with connect(request.app.state.database) as db:
        db.execute('DELETE FROM crm_sessions WHERE token_hash=?', (token_hash(request.cookies.get(COOKIE, '')),))
    response.delete_cookie(COOKIE, httponly=True, secure=secure_cookie(request), samesite='strict')
    return {'ok': True}
