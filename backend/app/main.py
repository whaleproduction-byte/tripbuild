import os
import base64
import binascii
import json
import time
import asyncio
from collections import deque
from datetime import date
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Depends, Request
from fastapi.responses import JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, ValidationError, StringConstraints, field_validator

from .routing import router as routing_router
from .tour_chat import router as tour_chat_router
from .manager import router as manager_router
from .crm_gateway import crm_gateway
from .tour_thread import router as tour_thread_router, initialize as initialize_tour_threads, poll as poll_tour_threads, settings as tour_thread_settings
from .auth import router as auth_router, initialize_auth, optional_id, required_id, public_user, public_profile, User, PublicProfile

Category = Literal['city', 'hiking', 'road']
Status = Literal['draft', 'published']
Transport = Literal['car', 'bicycle', 'walking', 'rail', 'plane']
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
DATABASE = Path(os.getenv('TRIPBUILD_DB') or Path(__file__).parent.parent / 'tripbuild.sqlite3')


class Waypoint(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: Name
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    note: str = Field(default='', max_length=1000)


def validate_photo(value):
    if value is None:
        return None
    if not value.startswith('data:image/jpeg;base64,'):
        raise ValueError('JPEG image required')
    try:
        raw = base64.b64decode(value.split(',', 1)[1], validate=True)
    except (ValueError, binascii.Error):
        raise ValueError('Invalid image') from None
    if not raw.startswith(b'\xff\xd8\xff') or not raw.endswith(b'\xff\xd9'):
        raise ValueError('Invalid JPEG image')
    return value


class RouteCreate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    title: Name
    description: str = Field(default='', max_length=4000)
    category: Category
    waypoints: list[Waypoint] = Field(min_length=1, max_length=100)
    country: str = Field(default='', max_length=120)
    region: str = Field(default='', max_length=120)
    city: str = Field(default='', max_length=120)
    budget_rub: float | None = Field(default=None, ge=0, le=1_000_000_000, allow_inf_nan=False)
    tags: list[Name] = Field(default_factory=list, max_length=30)
    duration_hours: float | None = Field(default=None, gt=0, le=8760, allow_inf_nan=False)
    return_hours: float | None = Field(default=None, ge=0, le=8760, allow_inf_nan=False)
    transport: Transport | None = None
    transports: list[Transport] = Field(default_factory=list, max_length=5)
    photo: str | None = Field(default=None, max_length=700000)
    _validate_photo = field_validator('photo')(validate_photo)


class RouteInput(RouteCreate):
    status: Status = 'draft'


class RoutePatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    title: Name | None = None
    description: str | None = None
    category: Category | None = None
    waypoints: list[Waypoint] | None = None
    status: Status | None = None
    country: str | None = Field(default=None, max_length=120)
    region: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=120)
    budget_rub: float | None = Field(default=None, ge=0, le=1_000_000_000, allow_inf_nan=False)
    tags: list[Name] | None = Field(default=None, max_length=30)
    duration_hours: float | None = Field(default=None, gt=0, le=8760, allow_inf_nan=False)
    return_hours: float | None = Field(default=None, ge=0, le=8760, allow_inf_nan=False)
    transport: Transport | None = None
    transports: list[Transport] | None = Field(default=None, max_length=5)
    photo: str | None = Field(default=None, max_length=700000)
    _validate_photo = field_validator('photo')(validate_photo)


class Route(RouteInput):
    moderation_status: Literal['draft', 'pending', 'approved', 'rejected'] = 'draft'
    moderation_note: str = ''
    revision: int = 0
    id: int
    owner_id: int
    author_name: str
    author_username: str = ''
    author_avatar: str | None = None
    author_starred: bool = False
    like_count: int = 0
    my_liked: bool = False
    source_route_id: int | None
    rating: float | None = None
    rating_count: int = 0
    my_rating: int | None = None
    popularity: int = 0
    saved: bool = False
    planned_date: date | None = None


class FollowInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    following: bool


class LikeInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    liked: bool


class AdminUserPatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    email_verified: bool | None = None
    starred: bool | None = None


class AuthorProfile(PublicProfile):
    followers_count: int = 0
    following_count: int = 0
    following: bool = False


class SavedInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    saved: bool
    planned_date: date | None = None


class RatingInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    value: int = Field(ge=1, le=5, strict=True)


class ModerationInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    decision: Literal['approve', 'reject']
    revision: int = Field(ge=0)
    note: str = Field(default='', max_length=1000)


class TariffInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    route_limit: Literal[25, 100, 500]


class CommentInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    photos: list[Annotated[str, StringConstraints(max_length=700000)]] = Field(default_factory=list, max_length=3)

    @field_validator('photos')
    @classmethod
    def validate_photos(cls, values):
        return [validate_photo(value) for value in values]


class Comment(CommentInput):
    id: int
    route_id: int
    user_id: int
    author_name: str
    author_username: str = ''
    author_avatar: str | None = None
    author_starred: bool = False
    created_at: str


@contextmanager
def connection(path: Path):
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys = ON')
    try:
        with db:
            yield db
    finally:
        db.close()


def require_admin(db, user_id):
    user = db.execute('SELECT role FROM users WHERE id=?', (user_id,)).fetchone()
    if not user or user['role'] != 'admin':
        raise HTTPException(403, 'Требуются права администратора')


def enforce_route_limit(db, user_id):
    account = public_user(db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone())
    if account.role == 'admin':
        return
    if not account.email_verified:
        raise HTTPException(403, 'Подтвердите почту, чтобы создавать и копировать маршруты.')
    count = db.execute('SELECT COUNT(*) FROM routes WHERE owner_id=?', (user_id,)).fetchone()[0]
    if count >= account.route_limit:
        raise HTTPException(409, f'Достигнут лимит маршрутов ({account.route_limit}). Удалите маршрут или измените тариф.')


def insert_route(db, payload: RouteInput, owner_id: int, source_route_id=None):
    transports = list(dict.fromkeys(payload.transports or ([payload.transport] if payload.transport else [])))
    cursor = db.execute('INSERT INTO routes(owner_id,title,description,category,status,source_route_id,country,region,city,budget_rub,tags,photo,duration_hours,return_hours,transport,transports,moderation_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                        (owner_id, payload.title, payload.description, payload.category, payload.status, source_route_id, payload.country, payload.region, payload.city, payload.budget_rub, json.dumps(payload.tags, ensure_ascii=False), payload.photo, payload.duration_hours, payload.return_hours, transports[0] if transports else None, json.dumps(transports), 'approved' if payload.status == 'published' else 'draft'))
    route_id = cursor.lastrowid
    write_points(db, route_id, payload.waypoints)
    return route_id


def write_points(db, route_id, points):
    db.execute('DELETE FROM waypoints WHERE route_id=?', (route_id,))
    db.executemany('INSERT INTO waypoints(route_id,position,name,latitude,longitude,note) VALUES(?,?,?,?,?,?)',
                   [(route_id, i, p.name, p.latitude, p.longitude, p.note) for i, p in enumerate(points)])


def read_route(db, route_id, user_id=None):
    row = db.execute('SELECT routes.*, users.display_name AS author_name, users.username AS author_username, users.avatar AS author_avatar, users.starred AS author_starred FROM routes JOIN users ON users.id=routes.owner_id WHERE routes.id=?', (route_id,)).fetchone()
    if row is None:
        raise HTTPException(404, 'Маршрут не найден')
    points = db.execute('SELECT name,latitude,longitude,note FROM waypoints WHERE route_id=? ORDER BY position', (route_id,)).fetchall()
    stats = db.execute('SELECT AVG(value) AS rating, COUNT(*) AS rating_count, MAX(CASE WHEN user_id=? THEN value END) AS my_rating FROM ratings WHERE route_id=?', (user_id, route_id)).fetchone()
    saved = db.execute('SELECT planned_date FROM saved_routes WHERE route_id=? AND user_id=?', (route_id, user_id)).fetchone()
    likes = db.execute('SELECT COUNT(*) AS like_count, MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) AS my_liked FROM route_likes WHERE route_id=?', (user_id, route_id)).fetchone()
    data = dict(row)
    data['like_count'] = likes['like_count']
    data['my_liked'] = bool(likes['my_liked'])
    data['transports'] = json.loads(row['transports'])
    if data['moderation_note'] and data['owner_id'] != user_id:
        reviewer = db.execute('SELECT role FROM users WHERE id=?', (user_id,)).fetchone()
        if not reviewer or reviewer['role'] != 'admin':
            data['moderation_note'] = ''
    return Route.model_validate({**data, **dict(stats), 'tags': json.loads(row['tags']), 'saved': saved is not None, 'planned_date': saved['planned_date'] if saved else None, 'waypoints': [dict(point) for point in points]})


def accessible(route, user_id, db=None):
    if db is not None and user_id is not None:
        user = db.execute('SELECT role FROM users WHERE id=?', (user_id,)).fetchone()
        if user and user['role'] == 'admin':
            return route
    if route.status == 'draft' and route.owner_id != user_id:
        raise HTTPException(404, 'Маршрут не найден')
    return route


def owned(db, route, user_id):
    user = db.execute('SELECT role FROM users WHERE id=?', (user_id,)).fetchone()
    if user and user['role'] == 'admin':
        return route
    accessible(route, user_id)
    if route.owner_id != user_id:
        raise HTTPException(403, 'Изменять можно только свои маршруты')
    return route


def initialize(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with connection(path) as db:
        db.executescript('''
        CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, display_name TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS routes(
            id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id),
            title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN ('city','hiking','road')),
            status TEXT NOT NULL CHECK(status IN ('draft','published')), source_route_id INTEGER REFERENCES routes(id) ON DELETE SET NULL);
        CREATE TABLE IF NOT EXISTS waypoints(
            id INTEGER PRIMARY KEY, route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
            position INTEGER NOT NULL, name TEXT NOT NULL,
            latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90), longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
            note TEXT NOT NULL, UNIQUE(route_id,position));
        CREATE INDEX IF NOT EXISTS routes_category ON routes(status,category);
        CREATE INDEX IF NOT EXISTS routes_owner ON routes(owner_id);
        CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS saved_routes(route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id), planned_date TEXT, PRIMARY KEY(route_id,user_id));
        CREATE TABLE IF NOT EXISTS route_comments(id INTEGER PRIMARY KEY AUTOINCREMENT, route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL, photos TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE INDEX IF NOT EXISTS comments_route ON route_comments(route_id,id);
        CREATE TABLE IF NOT EXISTS follows(follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(follower_id,author_id), CHECK(follower_id<>author_id));
        CREATE INDEX IF NOT EXISTS follows_author ON follows(author_id);
        CREATE TABLE IF NOT EXISTS route_likes(route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(route_id,user_id));
        CREATE TABLE IF NOT EXISTS ratings(route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id), value INTEGER NOT NULL CHECK(value BETWEEN 1 AND 5), PRIMARY KEY(route_id,user_id));
        ''')
        db.execute('BEGIN IMMEDIATE')
        db.execute('INSERT OR IGNORE INTO users(id,display_name) VALUES(1, ?), (2, ?)', ('Александр', 'Команда TripBuild'))
        initialize_auth(db)
        columns = {row['name'] for row in db.execute('PRAGMA table_info(routes)')}
        for column, definition in {
            'country': "TEXT NOT NULL DEFAULT ''", 'region': "TEXT NOT NULL DEFAULT ''", 'city': "TEXT NOT NULL DEFAULT ''",
            'moderation_status': "TEXT NOT NULL DEFAULT 'draft'", 'moderation_note': "TEXT NOT NULL DEFAULT ''", 'revision': 'INTEGER NOT NULL DEFAULT 0', 'photo': 'TEXT', 'duration_hours': 'REAL', 'return_hours': 'REAL', 'transport': 'TEXT', 'transports': "TEXT NOT NULL DEFAULT '[]'", 'budget_rub': 'REAL', 'tags': "TEXT NOT NULL DEFAULT '[]'", 'popularity': 'INTEGER NOT NULL DEFAULT 0',
        }.items():
            if column not in columns:
                db.execute(f'ALTER TABLE routes ADD COLUMN {column} {definition}')
        if 'transports' not in columns:
            db.execute('UPDATE routes SET transports=json_array(transport) WHERE transport IS NOT NULL')
        if 'moderation_status' not in columns:
            db.execute("UPDATE routes SET moderation_status='approved' WHERE status='published'")
        if db.execute("INSERT OR IGNORE INTO metadata VALUES('seed-v1')").rowcount:
            seeds = [
                ('Екатеринбург пешком', 'От городского пруда до современного искусства.', 'city', [('Плотинка',56.838,60.605),('Храм на Крови',56.844,60.609),('Ельцин Центр',56.846,60.590)]),
                ('Таганай: тропа к вершинам', 'Пеший маршрут по Южному Уралу.', 'hiking', [('Центральная усадьба',55.189,59.731),('Двуглавая сопка',55.263,59.788),('Приют Белый ключ',55.275,59.805)]),
                ('Большое уральское кольцо', 'Дорога через природные и исторические места Урала.', 'road', [('Екатеринбург',56.838,60.605),('Невьянск',57.491,60.218),('Нижний Тагил',57.910,59.981)]),
            ]
            for title, description, category, points in seeds:
                insert_route(db, RouteInput(title=title, description=description, category=category, status='published', waypoints=[Waypoint(name=n, latitude=lat, longitude=lon) for n,lat,lon in points]), 2)
        if db.execute("INSERT OR IGNORE INTO metadata VALUES('discovery-v1')").rowcount:
            sample_metadata = [
                ('Екатеринбург пешком', 'Свердловская область', 'Екатеринбург', 1500, ['culture', 'family', 'alcohol_free']),
                ('Таганай: тропа к вершинам', 'Челябинская область', 'Златоуст', 2500, ['hiking', 'sports', 'alcohol_free']),
                ('Большое уральское кольцо', 'Свердловская область', 'Екатеринбург', 6000, ['culture', 'family']),
            ]
            for title, region, city, budget, tags in sample_metadata:
                db.execute('UPDATE routes SET country=?,region=?,city=?,budget_rub=?,tags=? WHERE title=? AND owner_id=2',
                           ('Россия', region, city, budget, json.dumps(tags), title))
        if db.execute("INSERT OR IGNORE INTO metadata VALUES('discovery-demo-v1')").rowcount:
            demos = [
                ('Пятница в центре (демо)', 'Екатеринбург, кафе и вечерние прогулки. Бюджет ориентировочный.', 'Россия', 'Свердловская область', 'Екатеринбург', 3500, ['gastronomy', 'alcohol', 'nightlife'], [('Площадь 1905 года',56.837,60.598), ('Улица Вайнера',56.832,60.596), ('Плотинка',56.838,60.605)]),
                ('Семейный выходной в парке (демо)', 'Прогулка по городским достопримечательностям. Бюджет ориентировочный.', 'Россия', 'Свердловская область', 'Екатеринбург', 1200, ['family', 'sports', 'alcohol_free'], [('Парк Маяковского',56.810,60.643), ('Цирк',56.826,60.605)]),
                ('Казань за один день (демо)', 'Исторический центр и прогулка у воды. Бюджет ориентировочный.', 'Россия', 'Татарстан', 'Казань', 2000, ['culture', 'family', 'gastronomy', 'alcohol_free'], [('Казанский кремль',55.799,49.106), ('Улица Баумана',55.789,49.120)]),
                ('Вечер в Париже (демо)', 'Городская прогулка по известным объектам. Бюджет ориентировочный.', 'Франция', 'Иль-де-Франс', 'Париж', 6500, ['culture', 'gastronomy', 'nightlife'], [('Эйфелева башня',48.8584,2.2945), ('Трокадеро',48.862,2.288), ('Триумфальная арка',48.8738,2.2950)]),
            ]
            for title, description, country, region, city, budget, tags, points in demos:
                insert_route(db, RouteInput(title=title, description=description, category='city', status='published', country=country, region=region, city=city, budget_rub=budget, tags=tags, waypoints=[Waypoint(name=n, latitude=lat, longitude=lon) for n,lat,lon in points]), 2)


def create_app(path: Path = DATABASE):
    crm_url = os.getenv('TRIPBUILD_CRM_URL')
    public_domain = os.getenv('RAILWAY_PUBLIC_DOMAIN')
    public_origin = os.getenv('TRIPBUILD_PUBLIC_ORIGIN') or (f'https://{public_domain}' if public_domain else None)
    frontend_dir = os.getenv('TRIPBUILD_FRONTEND_DIR')
    auth_requests = deque()
    geo_requests = deque()
    auth_slots = asyncio.Semaphore(2)
    @asynccontextmanager
    async def lifespan(app):
        initialize(path)
        if not crm_url:
            initialize_tour_threads(path)
        task = asyncio.create_task(poll_tour_threads(path)) if not crm_url and tour_thread_settings() else None
        try:
            yield
        finally:
            if task:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    app = FastAPI(title='TripBuild API', lifespan=lifespan)
    app.state.database = path
    app.include_router(auth_router)
    app.include_router(routing_router)
    app.state.tour_requests = deque()
    if crm_url:
        app.include_router(crm_gateway(crm_url, os.getenv('TRIPBUILD_CRM_SECRET', '')))
    else:
        app.include_router(tour_chat_router)
        app.include_router(tour_thread_router)
        app.include_router(manager_router)

    @app.middleware('http')
    async def verify_origin(request: Request, call_next):
        if request.method in ('POST', 'PUT', 'PATCH', 'DELETE'):
            origin = request.headers.get('origin')
            allowed = {public_origin.rstrip('/')} if public_origin else {'http://127.0.0.1:5173', 'http://localhost:5173', str(request.base_url).rstrip('/')}
            if origin and origin not in allowed:
                return JSONResponse({'detail': 'Origin not allowed'}, status_code=403)
        if public_origin:
            endpoint = request.url.path
            auth_attempt = endpoint in ('/api/v1/auth/login', '/api/v1/auth/register') and request.method == 'POST'
            geo_attempt = endpoint in ('/api/v1/routing', '/api/v1/places', '/api/v1/locations')
            if auth_attempt or geo_attempt:
                queue, limit = (auth_requests, 12) if auth_attempt else (geo_requests, 30)
                now = time.monotonic()
                while queue and now - queue[0] >= 60:
                    queue.popleft()
                if len(queue) >= limit:
                    return JSONResponse({'detail': 'Слишком много запросов. Повторите через минуту.'}, status_code=429, headers={'Retry-After': '60'})
                queue.append(now)
                if auth_attempt:
                    async with auth_slots:
                        return await call_next(request)
        return await call_next(request)

    @app.get('/api/v1/health')
    def health():
        return {'status': 'ok'}

    @app.get('/api/v1/routes', response_model=list[Route])
    def list_routes(category: Category | None = None, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0), user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            rows = db.execute('SELECT id FROM routes WHERE status=? AND (? IS NULL OR category=?) ORDER BY id DESC LIMIT ? OFFSET ?', ('published', category, category, limit, offset)).fetchall()
            return [read_route(db, row['id'], user_id) for row in rows]

    def read_author(db, author_id, viewer_id=None):
        row = db.execute('SELECT * FROM users WHERE id=?', (author_id,)).fetchone()
        if not row:
            raise HTTPException(404, 'Автор не найден')
        counts = db.execute('SELECT (SELECT COUNT(*) FROM follows WHERE author_id=?) AS followers_count, (SELECT COUNT(*) FROM follows WHERE follower_id=?) AS following_count, EXISTS(SELECT 1 FROM follows WHERE follower_id=? AND author_id=?) AS following',
                            (author_id, author_id, viewer_id, author_id)).fetchone()
        return AuthorProfile.model_validate({**public_profile(row).model_dump(), **dict(counts)})

    @app.get('/api/v1/profiles/{author_id}', response_model=AuthorProfile)
    def author_profile(author_id: int, user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            return read_author(db, author_id, user_id)

    @app.get('/api/v1/profiles/{author_id}/routes', response_model=list[Route])
    def author_routes(author_id: int, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0), user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            read_author(db, author_id, user_id)
            rows = db.execute("SELECT id FROM routes WHERE owner_id=? AND status='published' ORDER BY id DESC LIMIT ? OFFSET ?", (author_id, limit, offset)).fetchall()
            return [read_route(db, row['id'], user_id) for row in rows]

    @app.put('/api/v1/profiles/{author_id}/follow', response_model=AuthorProfile)
    def follow_author(author_id: int, payload: FollowInput, user_id: int = Depends(required_id)):
        if author_id == user_id:
            raise HTTPException(422, 'Нельзя подписаться на себя')
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            read_author(db, author_id, user_id)
            if payload.following:
                db.execute('INSERT OR IGNORE INTO follows(follower_id,author_id) VALUES(?,?)', (user_id, author_id))
            else:
                db.execute('DELETE FROM follows WHERE follower_id=? AND author_id=?', (user_id, author_id))
            return read_author(db, author_id, user_id)

    @app.get('/api/v1/feed', response_model=list[Route])
    def feed(limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0), user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            rows = db.execute("""SELECT routes.id FROM routes
                WHERE status='published'
                ORDER BY EXISTS(SELECT 1 FROM follows WHERE follower_id=? AND author_id=routes.owner_id) DESC,
                    (SELECT COUNT(*) FROM route_likes WHERE route_id=routes.id) DESC,
                    COALESCE((SELECT AVG(value) FROM ratings WHERE route_id=routes.id), 0) DESC,
                    popularity DESC, routes.id DESC LIMIT ? OFFSET ?""", (user_id, limit, offset)).fetchall()
            return [read_route(db, row['id'], user_id) for row in rows]

    @app.put('/api/v1/routes/{route_id}/like', response_model=Route)
    def like_route(route_id: int, payload: LikeInput, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            route = accessible(read_route(db, route_id, user_id), user_id)
            if route.status != 'published':
                raise HTTPException(422, 'Лайки доступны для опубликованных маршрутов')
            if payload.liked:
                db.execute('INSERT OR IGNORE INTO route_likes(route_id,user_id) VALUES(?,?)', (route_id, user_id))
            else:
                db.execute('DELETE FROM route_likes WHERE route_id=? AND user_id=?', (route_id, user_id))
            return read_route(db, route_id, user_id)

    @app.get('/api/v1/admin/users', response_model=list[User])
    def account_list(limit: int = Query(100, ge=1, le=100), offset: int = Query(0, ge=0), user_id: int = Depends(required_id)):
        with connection(path) as db:
            require_admin(db, user_id)
            rows = db.execute("SELECT * FROM users WHERE email IS NOT NULL AND password_hash IS NOT NULL ORDER BY id DESC LIMIT ? OFFSET ?", (limit, offset)).fetchall()
            return [public_user(row) for row in rows]

    @app.patch('/api/v1/admin/users/{account_id}', response_model=User)
    def account_update(account_id: int, payload: AdminUserPatch, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            require_admin(db, user_id)
            row = db.execute('SELECT * FROM users WHERE id=? AND email IS NOT NULL AND password_hash IS NOT NULL', (account_id,)).fetchone()
            if not row:
                raise HTTPException(404, 'Аккаунт не найден')
            if payload.email_verified is not None:
                db.execute('UPDATE users SET email_verified=? WHERE id=?', (int(payload.email_verified), account_id))
            if payload.starred is not None:
                db.execute('UPDATE users SET starred=? WHERE id=?', (int(payload.starred), account_id))
            return public_user(db.execute('SELECT * FROM users WHERE id=?', (account_id,)).fetchone())

    @app.get('/api/v1/me/routes', response_model=list[Route])
    def my_routes(limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0), user_id: int = Depends(required_id)):
        with connection(path) as db:
            rows = db.execute('SELECT id FROM routes WHERE owner_id=? ORDER BY id DESC LIMIT ? OFFSET ?', (user_id, limit, offset)).fetchall()
            return [read_route(db, row['id'], user_id) for row in rows]

    @app.get('/api/v1/admin/routes', response_model=list[Route])
    def admin_routes(limit: int = Query(100, ge=1, le=100), offset: int = Query(0, ge=0), user_id: int = Depends(required_id)):
        with connection(path) as db:
            require_admin(db, user_id)
            rows = db.execute('SELECT id FROM routes ORDER BY id DESC LIMIT ? OFFSET ?', (limit, offset)).fetchall()
            return [read_route(db, row['id'], user_id) for row in rows]

    @app.get('/api/v1/me/saved', response_model=list[Route])
    def saved_routes(user_id: int = Depends(required_id)):
        with connection(path) as db:
            rows = db.execute('SELECT routes.id FROM saved_routes JOIN routes ON routes.id=saved_routes.route_id WHERE user_id=? AND (routes.status=? OR routes.owner_id=?) ORDER BY planned_date IS NULL, planned_date, routes.id DESC', (user_id, 'published', user_id)).fetchall()
            return [read_route(db, row['id'], user_id) for row in rows]

    @app.put('/api/v1/routes/{route_id}/saved', response_model=Route)
    def save_route(route_id: int, payload: SavedInput, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            accessible(read_route(db, route_id, user_id), user_id)
            if payload.saved:
                account = public_user(db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone())
                already_saved = db.execute('SELECT 1 FROM saved_routes WHERE route_id=? AND user_id=?', (route_id,user_id)).fetchone()
                if not already_saved and account.role != 'admin' and not account.email_verified:
                    count = db.execute('SELECT COUNT(*) FROM saved_routes WHERE user_id=?', (user_id,)).fetchone()[0]
                    if count >= 10:
                        raise HTTPException(403, 'Подтвердите почту, чтобы сохранить больше 10 маршрутов.')
                db.execute('INSERT INTO saved_routes(route_id,user_id,planned_date) VALUES(?,?,?) ON CONFLICT(route_id,user_id) DO UPDATE SET planned_date=excluded.planned_date', (route_id, user_id, payload.planned_date.isoformat() if payload.planned_date else None))
            else:
                db.execute('DELETE FROM saved_routes WHERE route_id=? AND user_id=?', (route_id, user_id))
            return read_route(db, route_id, user_id)

    @app.post('/api/v1/routes/{route_id}/rating', response_model=Route)
    def rate_route(route_id: int, payload: RatingInput, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            route = accessible(read_route(db, route_id, user_id), user_id)
            if route.status != 'published':
                raise HTTPException(422, 'Оценивать можно опубликованные маршруты')
            db.execute('INSERT INTO ratings(route_id,user_id,value) VALUES(?,?,?) ON CONFLICT(route_id,user_id) DO UPDATE SET value=excluded.value', (route_id, user_id, payload.value))
            return read_route(db, route_id, user_id)

    @app.post('/api/v1/routes/{route_id}/view', response_model=Route)
    def view_route(route_id: int, user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            accessible(read_route(db, route_id, user_id), user_id)
            db.execute('UPDATE routes SET popularity=popularity+1 WHERE id=?', (route_id,))
            return read_route(db, route_id, user_id)

    @app.get('/api/v1/routes/{route_id}', response_model=Route)
    def get_route(route_id: int, user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            return accessible(read_route(db, route_id, user_id), user_id, db)

    @app.post('/api/v1/routes', response_model=Route, status_code=201)
    def create_route(payload: RouteCreate, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            enforce_route_limit(db, user_id)
            return read_route(db, insert_route(db, RouteInput.model_validate(payload.model_dump()), user_id), user_id)

    @app.patch('/api/v1/routes/{route_id}', response_model=Route)
    def update_route(route_id: int, patch: RoutePatch, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            existing = owned(db, read_route(db, route_id, user_id), user_id)
            try:
                changes = patch.model_dump(exclude_unset=True)
                if 'transports' not in changes and 'transport' in changes:
                    changes['transports'] = [changes['transport']] if changes['transport'] else []
                payload = RouteInput.model_validate({**existing.model_dump(include=set(RouteInput.model_fields)), **changes})
                transports = list(dict.fromkeys(payload.transports))
            except ValidationError:
                raise HTTPException(422, 'Некорректные данные маршрута')
            changes_content = any(name != 'status' for name in patch.model_fields_set)
            submit = patch.status == 'published'
            if not changes_content and submit and existing.moderation_status in ('pending', 'approved'):
                return existing
            if not changes_content and patch.status is None:
                return existing
            moderation = 'pending' if submit or (changes_content and existing.status == 'published' and patch.status != 'draft') else 'draft'
            db.execute('UPDATE routes SET title=?,description=?,category=?,status=?,country=?,region=?,city=?,budget_rub=?,tags=?,photo=?,duration_hours=?,return_hours=?,transport=?,transports=?,moderation_status=?,moderation_note=?,revision=revision+1 WHERE id=?', (payload.title, payload.description, payload.category, 'draft', payload.country, payload.region, payload.city, payload.budget_rub, json.dumps(payload.tags, ensure_ascii=False), payload.photo, payload.duration_hours, payload.return_hours, transports[0] if transports else None, json.dumps(transports), moderation, '', route_id))
            if 'waypoints' in patch.model_fields_set:
                write_points(db, route_id, payload.waypoints)
            return read_route(db, route_id, user_id)

    @app.post('/api/v1/routes/{route_id}/copy', response_model=Route, status_code=201)
    def copy_route(route_id: int, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            enforce_route_limit(db, user_id)
            original = accessible(read_route(db, route_id, user_id), user_id)
            payload = RouteInput.model_validate({**original.model_dump(include=set(RouteInput.model_fields)), 'title': f'{original.title[:111]} (копия)', 'status': 'draft'})
            return read_route(db, insert_route(db, payload, user_id, route_id), user_id)

    @app.post('/api/v1/admin/routes/{route_id}/moderation', response_model=Route)
    def moderate_route(route_id: int, payload: ModerationInput, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            require_admin(db, user_id)
            route = read_route(db, route_id, user_id)
            if route.moderation_status != 'pending' or route.revision != payload.revision:
                raise HTTPException(409, 'Маршрут изменился или уже проверен. Обновите список.')
            if payload.decision == 'reject' and not payload.note.strip():
                raise HTTPException(422, 'Укажите причину возврата на доработку')
            approve = payload.decision == 'approve'
            db.execute('UPDATE routes SET status=?,moderation_status=?,moderation_note=?,revision=revision+1 WHERE id=?',
                       ('published' if approve else 'draft', 'approved' if approve else 'rejected', payload.note.strip(), route_id))
            return read_route(db, route_id, user_id)

    @app.get('/api/v1/admin/organizations', response_model=list[User])
    def organizations(user_id: int = Depends(required_id)):
        with connection(path) as db:
            require_admin(db, user_id)
            return [public_user(row) for row in db.execute("SELECT * FROM users WHERE account_type='organization' ORDER BY id")]

    @app.patch('/api/v1/admin/organizations/{account_id}', response_model=User)
    def change_tariff(account_id: int, payload: TariffInput, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            require_admin(db, user_id)
            row = db.execute("SELECT * FROM users WHERE id=? AND account_type='organization'", (account_id,)).fetchone()
            if not row:
                raise HTTPException(404, 'Организация не найдена')
            db.execute('UPDATE users SET organization_limit=? WHERE id=?', (payload.route_limit, account_id))
            return public_user(db.execute('SELECT * FROM users WHERE id=?', (account_id,)).fetchone())

    def read_comment(db, comment_id):
        row = db.execute('SELECT route_comments.*, users.display_name AS author_name, users.username AS author_username, users.avatar AS author_avatar, users.starred AS author_starred FROM route_comments JOIN users ON users.id=route_comments.user_id WHERE route_comments.id=?', (comment_id,)).fetchone()
        return Comment.model_validate({**dict(row), 'photos': json.loads(row['photos'])})

    @app.get('/api/v1/routes/{route_id}/comments', response_model=list[Comment])
    def list_comments(route_id: int, limit: int = Query(20, ge=1, le=50), offset: int = Query(0, ge=0), user_id: int | None = Depends(optional_id)):
        with connection(path) as db:
            accessible(read_route(db, route_id, user_id), user_id, db)
            rows = db.execute('SELECT id FROM route_comments WHERE route_id=? ORDER BY id DESC LIMIT ? OFFSET ?', (route_id, limit, offset)).fetchall()
            return [read_comment(db, row['id']) for row in rows]

    @app.post('/api/v1/routes/{route_id}/comments', response_model=Comment, status_code=201)
    def add_comment(route_id: int, payload: CommentInput, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            route = accessible(read_route(db, route_id, user_id), user_id)
            if route.status != 'published':
                raise HTTPException(422, 'Комментировать можно опубликованные маршруты')
            comment_id = db.execute('INSERT INTO route_comments(route_id,user_id,text,photos) VALUES(?,?,?,?)', (route_id,user_id,payload.text,json.dumps(payload.photos))).lastrowid
            return read_comment(db, comment_id)

    @app.delete('/api/v1/routes/{route_id}/comments/{comment_id}', status_code=204)
    def delete_comment(route_id: int, comment_id: int, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            accessible(read_route(db, route_id, user_id), user_id, db)
            row = db.execute('SELECT user_id FROM route_comments WHERE id=? AND route_id=?', (comment_id,route_id)).fetchone()
            if not row:
                raise HTTPException(404, 'Комментарий не найден')
            if row['user_id'] != user_id:
                require_admin(db, user_id)
            db.execute('DELETE FROM route_comments WHERE id=?', (comment_id,))

    @app.delete('/api/v1/routes/{route_id}', status_code=204)
    def delete_route(route_id: int, user_id: int = Depends(required_id)):
        with connection(path) as db:
            db.execute('BEGIN IMMEDIATE')
            owned(db, read_route(db, route_id, user_id), user_id)
            db.execute('DELETE FROM routes WHERE id=?', (route_id,))

    if frontend_dir and not crm_url:
        @app.get('/manager', include_in_schema=False)
        @app.get('/manager/', include_in_schema=False)
        def manager_frontend():
            return FileResponse(Path(frontend_dir) / 'index.html')
    if frontend_dir:
        app.mount('/', StaticFiles(directory=frontend_dir, html=True), name='frontend')
    return app


app = create_app()


