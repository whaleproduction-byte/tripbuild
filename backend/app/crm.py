import asyncio
import os
from collections import deque
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from secrets import compare_digest
from threading import Lock
from urllib.parse import urlsplit

import httpx

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .manager import manager_identity, router as manager_router
from .crm_auth import check_origin, initialize_sessions, router as auth_router, worker_identity
from .tour_chat import router as chat_router
from .tour_thread import connect, initialize, router as thread_router, settings, telegram


async def send_notifications(database):
    config = settings()
    origin = os.getenv('TRIPBUILD_CRM_PUBLIC_ORIGIN', '').rstrip('/')
    if not config or urlsplit(origin).scheme != 'https':
        return
    token, chat_id = config
    async with httpx.AsyncClient(timeout=15) as client:
        while True:
            with connect(database) as db:
                pending = db.execute('''SELECT n.request_id, t.rowid AS crm_ref
                    FROM crm_notifications n JOIN tour_threads t USING(request_id)
                    ORDER BY t.rowid LIMIT 20''').fetchall()
            for item in pending:
                try:
                    await telegram(client, token, 'sendMessage', {
                        'chat_id': chat_id, 'text': 'Новая заявка в TripBuild CRM.',
                        'reply_markup': {'inline_keyboard': [[{
                            'text': 'Открыть чат', 'url': f"{origin}/crm?chat={item['crm_ref']}",
                        }]]},
                    })
                except (httpx.HTTPError, ValueError):
                    break
                with connect(database) as db:
                    db.execute('DELETE FROM crm_notifications WHERE request_id=?', (item['request_id'],))
            await asyncio.sleep(10)


def create_crm(path: Path | None = None, frontend: Path | None = None, secret: str | None = None):
    database = path or Path(os.getenv('TRIPBUILD_CRM_DB') or Path(__file__).parent.parent / 'crm.sqlite3')
    public = frontend or Path(os.getenv('TRIPBUILD_FRONTEND_DIR') or Path(__file__).parents[2] / 'frontend' / 'dist')
    shared_key = secret if secret is not None else os.getenv('TRIPBUILD_CRM_SECRET', '')

    @asynccontextmanager
    async def lifespan(app):
        if not shared_key:
            raise RuntimeError('TRIPBUILD_CRM_SECRET is required')
        database.parent.mkdir(parents=True, exist_ok=True)
        initialize(database)
        initialize_sessions(database)
        with connect(database) as db:
            db.execute('CREATE TABLE IF NOT EXISTS crm_notifications (request_id TEXT PRIMARY KEY REFERENCES tour_threads(request_id) ON DELETE CASCADE)')
        task = asyncio.create_task(send_notifications(database))
        try:
            yield
        finally:
            if task:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    def authorize_gateway(x_crm_secret: str = Header(default='')):
        if not shared_key or not compare_digest(x_crm_secret.encode(), shared_key.encode()):
            raise HTTPException(401, 'Доступ к CRM API запрещён.')

    app = FastAPI(title='TripBuild CRM', lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.database = database
    app.state.crm_only = True
    app.state.tour_requests = deque()
    app.state.crm_username = os.getenv('TRIPBUILD_CRM_USERNAME', 'worker')
    app.state.crm_password_hash = os.getenv('TRIPBUILD_CRM_PASSWORD_HASH', '')
    app.state.crm_attempts = deque()
    app.state.crm_login_lock = Lock()
    app.dependency_overrides[manager_identity] = worker_identity
    app.include_router(auth_router)
    app.include_router(manager_router, dependencies=[Depends(check_origin)])
    app.include_router(chat_router, dependencies=[Depends(authorize_gateway)])
    app.include_router(thread_router, dependencies=[Depends(authorize_gateway)])

    @app.get('/api/v1/health')
    def health():
        return {'status': 'ok', 'service': 'crm'}

    @app.get('/')
    def home():
        return RedirectResponse('/crm')

    @app.get('/crm')
    @app.get('/crm/')
    def manager():
        return FileResponse(public / 'index.html')

    app.mount('/', StaticFiles(directory=public, check_dir=False), name='assets')
    return app


app = create_crm()
