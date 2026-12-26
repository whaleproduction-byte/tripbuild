import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import secrets
import time
import sqlite3
from contextlib import contextmanager
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

router = APIRouter(prefix='/api/v1/auth')
COOKIE = 'tripbuild_session'
LIFETIME = 7 * 24 * 60 * 60
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Email = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]
Username = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=32, pattern=r'^[A-Za-z0-9_]+$')]
Bio = Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)]
SocialNetwork = Literal['instagram', 'telegram', 'vk', 'tiktok', 'twitch']
SocialURL = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
SOCIAL_HOSTS = {
    'instagram': {'instagram.com', 'www.instagram.com'},
    'telegram': {'t.me', 'telegram.me', 'www.telegram.me'},
    'vk': {'vk.com', 'www.vk.com', 'm.vk.com', 'vk.ru', 'www.vk.ru'},
    'tiktok': {'tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com'},
    'twitch': {'twitch.tv', 'www.twitch.tv', 'm.twitch.tv'},
}


def normalize_username(username):
    return username.casefold() if username is not None else None


def reserved_username(username):
    return username == 'admin' or bool(username and re.fullmatch(r'user_\d+', username))


def validate_social_links(links):
    if links is None:
        return None
    result = {}
    for network, link in links.items():
        if not link:
            continue
        if any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in link) or '\\' in link:
            raise ValueError(f'Некорректная ссылка {network}')
        parsed = urlsplit(link)
        if (parsed.scheme != 'https' or parsed.netloc.lower() not in SOCIAL_HOSTS[network]
                or not parsed.path.strip('/')):
            raise ValueError(f'Введите HTTPS-ссылку на профиль {network}')
        result[network] = link
    return result


def validate_avatar(value):
    if value is None:
        return None
    prefix = 'data:image/jpeg;base64,'
    if not value.startswith(prefix):
        raise ValueError('JPEG image required')
    try:
        raw = base64.b64decode(value[len(prefix):], validate=True)
    except (ValueError, binascii.Error):
        raise ValueError('Invalid image') from None
    if not raw.startswith(b'\xff\xd8\xff') or not raw.endswith(b'\xff\xd9'):
        raise ValueError('Invalid JPEG image')
    return value


class Login(BaseModel):
    model_config = ConfigDict(extra='forbid')
    email: Email
    password: str = Field(min_length=1, max_length=256)


class Registration(Login):
    name: Name
    username: Username | None = None
    account_type: Literal['individual', 'organization'] = 'individual'
    organization_name: Name | None = None
    password: str = Field(min_length=8, max_length=256)
    _normalize_username = field_validator('username')(normalize_username)


class Profile(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: Name | None = None
    username: Username | None = None
    bio: Bio | None = None
    avatar: str | None = Field(default=None, max_length=700000)
    social_links: dict[SocialNetwork, SocialURL] | None = Field(default=None, max_length=5)
    _normalize_username = field_validator('username')(normalize_username)
    _validate_avatar = field_validator('avatar')(validate_avatar)
    _validate_social_links = field_validator('social_links')(validate_social_links)


class PublicProfile(BaseModel):
    id: int
    name: str
    username: str
    bio: str = ''
    avatar: str | None = None
    social_links: dict[SocialNetwork, str] = Field(default_factory=dict)
    starred: bool = False
    account_type: Literal['individual', 'organization'] = 'individual'
    organization_name: str | None = None


class User(PublicProfile):
    email: str
    email_verified: bool = False
    role: Literal['user', 'admin'] = 'user'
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
    fields = {
        'account_type': "TEXT NOT NULL DEFAULT 'individual'",
        'organization_name': 'TEXT',
        'organization_limit': 'INTEGER NOT NULL DEFAULT 25',
        'username': 'TEXT',
        'bio': "TEXT NOT NULL DEFAULT ''",
        'avatar': 'TEXT',
        'social_links': "TEXT NOT NULL DEFAULT '{}'",
        'email_verified': 'INTEGER NOT NULL DEFAULT 0 CHECK(email_verified IN (0,1))',
        'starred': 'INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0,1))',
    }
    for name, definition in fields.items():
        if name not in columns:
            db.execute(f'ALTER TABLE users ADD COLUMN {name} {definition}')
    db.execute("UPDATE users SET username='user_' || id WHERE username IS NULL OR username=''")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS unique_user_username ON users(username COLLATE NOCASE)')
    db.execute("""
        CREATE TRIGGER IF NOT EXISTS fill_user_username AFTER INSERT ON users
        WHEN NEW.username IS NULL OR NEW.username=''
        BEGIN
            UPDATE users SET username='user_' || NEW.id WHERE id=NEW.id;
        END
    """)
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


def public_profile(row):
    data = dict(row)
    data['name'] = data.pop('display_name')
    data['social_links'] = json.loads(data.get('social_links') or '{}')
    return PublicProfile.model_validate(data)


def public_user(row):
    data = dict(row)
    data.update(public_profile(row).model_dump())
    data['email_verified'] = data['role'] == 'admin' or bool(data.get('email_verified'))
    data['route_limit'] = None if data['role'] == 'admin' else (data['organization_limit'] if data['account_type'] == 'organization' else 5)
    return User.model_validate(data)


def current_user(request: Request):
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    with auth_db(request) as db:
        row = db.execute('SELECT users.* FROM sessions JOIN users ON sessions.user_id=users.id WHERE token_hash=? AND expires_at>?', (token_hash(token), int(time.time()))).fetchone()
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
    if reserved_username(payload.username):
        raise HTTPException(422, 'Это имя пользователя зарезервировано')
    if payload.account_type == 'organization' and not payload.organization_name:
        raise HTTPException(422, 'Укажите название организации')
    if payload.account_type == 'individual' and payload.organization_name:
        raise HTTPException(422, 'Название организации доступно только юридическим лицам')
    encoded = password_hash(payload.password)
    with auth_db(request) as db:
        try:
            cursor = db.execute('INSERT INTO users(display_name,email,password_hash,account_type,organization_name,username) VALUES(?,?,?,?,?,?)', (payload.name,email,encoded,payload.account_type,payload.organization_name,payload.username))
        except sqlite3.IntegrityError:
            raise HTTPException(409, 'Эта почта или имя пользователя уже заняты') from None
        user_id = cursor.lastrowid
        start_session(db, request, response, user_id)
        return public_user(db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone())


@router.post('/login', response_model=User)
def login(payload: Login, request: Request, response: Response):
    identifier = payload.email.casefold()
    with auth_db(request) as db:
        if '@' in identifier or identifier == 'admin':
            row = db.execute('SELECT * FROM users WHERE email=?', (identifier,)).fetchone()
        else:
            row = db.execute('SELECT * FROM users WHERE username=? COLLATE NOCASE', (identifier,)).fetchone()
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
        values = payload.model_dump(exclude_unset=True)
        db.execute('BEGIN IMMEDIATE')
        old = db.execute('SELECT username FROM users WHERE id=?', (user_id,)).fetchone()
        for field in ('name', 'username', 'bio', 'social_links'):
            if field in values and values[field] is None:
                raise HTTPException(422, f'Поле {field} не может быть пустым')
        if 'username' in values and reserved_username(values['username']) and values['username'] != old['username']:
            raise HTTPException(422, 'Это имя пользователя зарезервировано')
        if 'name' in values:
            values['display_name'] = values.pop('name')
        if 'social_links' in values:
            values['social_links'] = json.dumps(values['social_links'], ensure_ascii=False)
        if values:
            assignments = ', '.join(f'{name}=?' for name in values)
            try:
                db.execute(f'UPDATE users SET {assignments} WHERE id=?', (*values.values(), user_id))
            except sqlite3.IntegrityError:
                raise HTTPException(409, 'Имя пользователя уже занято') from None
        row = db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
        return public_user(row)
