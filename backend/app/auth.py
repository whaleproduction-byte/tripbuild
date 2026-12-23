import hashlib
import hmac
import os
import re
import secrets
import time
import sqlite3
from contextlib import contextmanager
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

router = APIRouter(prefix='/api/v1/auth')
COOKIE = 'tripbuild_session'
LIFETIME = 7 * 24 * 60 * 60
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Email = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]


class Login(BaseModel):
    model_config = ConfigDict(extra='forbid')
    email: Email
    password: str = Field(min_length=1, max_length=256)


class Registration(Login):
    name: Name
    account_type: Literal['individual', 'organization'] = 'individual'
    organization_name: Name | None = None
    password: str = Field(min_length=8, max_length=256)


class Profile(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: Name


class User(BaseModel):
    id: int
    name: str
    email: str
    role: Literal['user', 'admin'] = 'user'
    account_type: Literal['individual', 'organization'] = 'individual'
    organization_name: str | None = None
    route_limit: int | None = 5


@contextmanager
def auth_db(request: Request):
    db = sqlite3.connect(request.app.state.database)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize_auth(db):
    columns = {row['name'] for row in db.execute('PRAGMA table_info(users)')}
    for name in ('email', 'password_hash'):
        if name not in columns:
            db.execute(f'ALTER TABLE users ADD COLUMN {name} TEXT')
    if 'role' not in columns:
        db.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin'))")
    for name, definition in {'account_type': "TEXT NOT NULL DEFAULT 'individual'", 'organization_name': 'TEXT', 'organization_limit': 'INTEGER NOT NULL DEFAULT 25'}.items():
        if name not in columns:
            db.execute(f'ALTER TABLE users ADD COLUMN {name} {definition}')
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS unique_user_email ON users(email)')
    db.execute('CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL)')
    db.execute('CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at)')


def normalized_email(email):
    email = email.casefold()
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email):
        raise HTTPException(422, 'Invalid email')
    return email


def password_hash(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    result = hashlib.scrypt(password.encode(), salt=salt, n=2**17, r=8, p=1, dklen=32, maxmem=192*1024*1024)
    return salt.hex() + ':' + result.hex()


def verify_password(password, stored):
    if not stored:
        password_hash(password, bytes(16))
        return False
    return hmac.compare_digest(stored, password_hash(password, bytes.fromhex(stored.split(':')[0])))


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def public_user(row):
    data = dict(row)
    data['name'] = data.pop('display_name')
    data['route_limit'] = None if data['role'] == 'admin' else (data['organization_limit'] if data['account_type'] == 'organization' else 5)
    return User.model_validate(data)


def current_user(request: Request):
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    with auth_db(request) as db:
        row = db.execute('SELECT users.id, display_name, email, role, account_type, organization_name, organization_limit FROM sessions JOIN users ON sessions.user_id=users.id WHERE token_hash=? AND expires_at>?', (token_hash(token), int(time.time()))).fetchone()
        return public_user(row) if row else None


def optional_id(user: User | None = Depends(current_user)):
    return user.id if user else None


def required_id(user: User | None = Depends(current_user)):
    if not user:
        raise HTTPException(401, 'Please sign in')
    return user.id


def start_session(db, request, response, user_id):
    old = request.cookies.get(COOKIE)
    if old:
        db.execute('DELETE FROM sessions WHERE token_hash=?', (token_hash(old),))
    now = int(time.time())
    db.execute('DELETE FROM sessions WHERE expires_at<=?', (now,))
    token = secrets.token_urlsafe(32)
    db.execute('INSERT INTO sessions VALUES(?,?,?)', (token_hash(token), user_id, now+LIFETIME))
    response.set_cookie(COOKIE, token, max_age=LIFETIME, httponly=True, samesite='strict', secure=secure_cookie(request), path='/')


def secure_cookie(request: Request) -> bool:
    return bool(os.getenv('RAILWAY_PUBLIC_DOMAIN') or os.getenv('TRIPBUILD_PUBLIC_ORIGIN')) or request.url.scheme == 'https'


@router.post('/register', response_model=User, status_code=201)
def register(payload: Registration, request: Request, response: Response):
    email = normalized_email(payload.email)
    if payload.account_type == 'organization' and not payload.organization_name:
        raise HTTPException(422, 'Укажите название организации')
    if payload.account_type == 'individual' and payload.organization_name:
        raise HTTPException(422, 'Название организации доступно только юридическим лицам')
    encoded = password_hash(payload.password)
    with auth_db(request) as db:
        try:
            cursor = db.execute('INSERT INTO users(display_name,email,password_hash,account_type,organization_name) VALUES(?,?,?,?,?)', (payload.name,email,encoded,payload.account_type,payload.organization_name))
        except sqlite3.IntegrityError:
            raise HTTPException(409, 'Email already registered') from None
        user_id = cursor.lastrowid
        start_session(db, request, response, user_id)
        return public_user(db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone())


@router.post('/login', response_model=User)
def login(payload: Login, request: Request, response: Response):
    email = 'admin' if payload.email.casefold() == 'admin' else normalized_email(payload.email)
    with auth_db(request) as db:
        row = db.execute('SELECT * FROM users WHERE email=?', (email,)).fetchone()
        if not verify_password(payload.password,row['password_hash'] if row else None):
            raise HTTPException(401, 'Incorrect email or password')
        start_session(db, request, response, row['id'])
        return public_user(row)


@router.post('/logout')
def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE)
    if token:
        with auth_db(request) as db:
            db.execute('DELETE FROM sessions WHERE token_hash=?', (token_hash(token),))
    response.delete_cookie(COOKIE, path='/', httponly=True, samesite='strict', secure=secure_cookie(request))
    return {'ok': True}


@router.get('/me', response_model=User | None)
def me(user: User | None = Depends(current_user)):
    return user


@router.patch('/me', response_model=User)
def update_me(payload: Profile, request: Request, user_id: int = Depends(required_id)):
    with auth_db(request) as db:
        db.execute('UPDATE users SET display_name=? WHERE id=?', (payload.name,user_id))
        row = db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
        return public_user(row)

