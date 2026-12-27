import sqlite3
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app.crm import create_crm
from app.auth import password_hash
from app.main import create_app
from test_manager import headers


def test_separate_crm_chat_flow(tmp_path, monkeypatch):
    crm_db = tmp_path / 'crm.sqlite3'
    site_db = tmp_path / 'site.sqlite3'
    assets = tmp_path / 'dist'
    assets.mkdir()
    (assets / 'index.html').write_text('<title>CRM</title>', encoding='utf-8')
    monkeypatch.setenv('TRIPBUILD_CRM_URL', 'http://crm')
    monkeypatch.setenv('TRIPBUILD_CRM_SECRET', 'test-bridge-secret')
    monkeypatch.setenv('TRIPBUILD_CRM_PASSWORD_HASH', password_hash('synthetic-password'))
    monkeypatch.setenv('TRIPBUILD_TOUR_WEBHOOK', 'http://n8n')
    monkeypatch.setenv('TRIPBUILD_TELEGRAM_BOT_TOKEN', 'test-token')
    monkeypatch.setenv('TRIPBUILD_TELEGRAM_MANAGER_IDS', '42')
    monkeypatch.delenv('TRIPBUILD_TELEGRAM_CHAT_ID', raising=False)
    crm = create_crm(crm_db, assets)
    real_client = httpx.AsyncClient

    def n8n(request):
        return httpx.Response(200, json={'reply': 'Заявка принята', 'brief': 'Место: Алтай', 'ready': True, 'submitted': True})

    def test_transport(**kwargs):
        transport = httpx.ASGITransport(app=crm) if kwargs['timeout'] == 55 else httpx.MockTransport(n8n)
        return real_client(transport=transport, **kwargs)

    monkeypatch.setattr(httpx, 'AsyncClient', test_transport)
    with TestClient(crm) as staff, TestClient(create_app(site_db)) as site:
        assert staff.get('/').url.path == '/crm'
        assert staff.get('/api/v1/tour-chat/config').status_code == 401
        assert staff.get('/api/v1/manager/tours').status_code == 401
        assert site.get('/api/v1/manager/tours').status_code == 404
        request_id = str(uuid4())
        chat_url = '/api/v1/tour-chat'
        payload = {'request_id': request_id, 'messages': [{'role': 'user', 'content': 'Алтай'}], 'submit': True}
        assert site.post(chat_url, json=payload).json()['submitted']
        assert site.post(chat_url, json=payload).status_code == 200
        assert staff.get('/api/v1/manager/tours', headers=headers(42)).status_code == 401
        assert staff.post('/api/v1/crm/auth/login', json={'email':'worker','password':'wrong-password'}).status_code == 401
        assert staff.post('/api/v1/crm/auth/login', json={'email':'worker','password':'synthetic-password'}).status_code == 200
        assert len(staff.get('/api/v1/manager/tours').json()) == 1
        tour = f'/api/v1/manager/tours/{request_id}'
        assert staff.post(tour + '/claim').status_code == 200
        thread = f'{chat_url}/{request_id}/thread'
        assert site.post(thread, json={'content': 'Когда выезжаем?'}).status_code == 200
        assert staff.post(tour + '/message', json={'content': 'В субботу'}).status_code == 200
        assert site.get(thread).json()['messages'][-1]['content'] == 'В субботу'
        assert staff.post(tour + '/close').json()['closed']
        assert site.post(thread, json={'content': 'Ещё вопрос'}).status_code == 409
        with sqlite3.connect(site_db) as db:
            assert db.execute("SELECT name FROM sqlite_master WHERE name='tour_threads'").fetchone() is None
        with sqlite3.connect(crm_db) as db:
            assert db.execute('SELECT COUNT(*) FROM crm_notifications').fetchone()[0] == 1
        assert staff.post('/api/v1/crm/auth/logout').status_code == 200
        assert staff.get(tour).status_code == 401
