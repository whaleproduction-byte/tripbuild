import base64
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from app.auth import password_hash
from app.main import create_app


PASSWORD = 'test-password-123'
ROUTE = {'title': 'Test route', 'category': 'city', 'waypoints': [{'name': 'Stop', 'latitude': 56.8, 'longitude': 60.6}]}


def sign_in(client, email):
    response = client.post('/api/v1/auth/login', json={'email': email, 'password': PASSWORD})
    assert response.status_code == 200
    return response.json()


def register(client, email, **extra):
    response = client.post('/api/v1/auth/register', json={'name': 'Author', 'email': email, 'password': PASSWORD, **extra})
    assert response.status_code == 201
    with sqlite3.connect(client.app.state.database) as db:
        db.execute('UPDATE users SET email_verified=1 WHERE id=?', (response.json()['id'],))
    return response.json()


def test_quota_and_organization_tariffs(tmp_path):
    app = create_app(tmp_path / 'quota.sqlite3')
    with TestClient(app) as client:
        account = register(client, 'person@example.com')
        assert account['route_limit'] == 5
        original = client.get('/api/v1/routes').json()[0]['id']
        for _ in range(4):
            assert client.post('/api/v1/routes', json=ROUTE).status_code == 201
        copy = client.post(f'/api/v1/routes/{original}/copy')
        assert copy.status_code == 201
        assert client.post('/api/v1/routes', json=ROUTE).status_code == 409
        assert client.post(f'/api/v1/routes/{original}/copy').status_code == 409
        assert client.delete(f'/api/v1/routes/{copy.json()["id"]}').status_code == 204
        assert client.post('/api/v1/routes', json=ROUTE).status_code == 201
        assert client.post('/api/v1/auth/register', json={'name':'Bad', 'email':'bad@example.com', 'password':PASSWORD, 'account_type':'organization', 'route_limit':500}).status_code == 422
        organization = register(client, 'org@example.com', account_type='organization', organization_name='Tour company')
        assert organization['route_limit'] == 25
        target = f'/api/v1/admin/organizations/{organization["id"]}'
        assert client.patch(target, json={'route_limit': 500}).status_code == 403
        with sqlite3.connect(app.state.database) as db:
            db.execute("INSERT INTO users(display_name,email,password_hash,role) VALUES(?,?,?,'admin')", ('Admin','admin',password_hash(PASSWORD)))
        sign_in(client, 'admin')
        assert client.patch(target, json={'route_limit': 30}).status_code == 422
        assert client.patch(target, json={'route_limit': 100}).json()['route_limit'] == 100
        assert client.patch(target, json={'route_limit': 500}).json()['route_limit'] == 500
        assert sign_in(client, 'org@example.com')['route_limit'] == 500


def test_moderation_and_comments(tmp_path):
    app = create_app(tmp_path / 'reviews.sqlite3')
    with TestClient(app) as client:
        author = register(client, 'author@example.com')
        route = client.post('/api/v1/routes', json=ROUTE).json()
        target = f'/api/v1/routes/{route["id"]}'
        moderation = f'/api/v1/admin/routes/{route["id"]}/moderation'
        pending = client.patch(target, json={'status':'published'}).json()
        assert pending['status'] == 'draft' and pending['moderation_status'] == 'pending'
        assert client.patch(target, json={'status':'published'}).json()['revision'] == pending['revision']
        assert client.post(moderation, json={'decision':'approve', 'revision':pending['revision']}).status_code == 403
        assert client.post(target + '/comments', json={'text':'not public'}).status_code == 422
        register(client, 'reader@example.com')
        assert client.get(target).status_code == 404
        assert client.get(target + '/comments').status_code == 404
        with sqlite3.connect(app.state.database) as db:
            db.execute("INSERT INTO users(display_name,email,password_hash,role) VALUES(?,?,?,'admin')", ('Admin','admin',password_hash(PASSWORD)))
        sign_in(client, 'admin')
        assert client.get(target).status_code == 200
        assert client.post(moderation, json={'decision':'reject', 'revision':pending['revision']}).status_code == 422
        rejected = client.post(moderation, json={'decision':'reject', 'revision':pending['revision'],'note':'Fix description'}).json()
        assert rejected['moderation_status'] == 'rejected'
        sign_in(client, 'author@example.com')
        second = client.patch(target, json={'description':'Updated', 'status':'published'}).json()
        sign_in(client, 'admin')
        assert client.post(moderation, json={'decision':'approve','revision':pending['revision']}).status_code == 409
        assert client.post(moderation, json={'decision':'approve','revision':second['revision']}).json()['status'] == 'published'
        sign_in(client, 'reader@example.com')
        photo_path = Path(__file__).parents[2] / 'frontend' / 'public' / 'images' / 'paris.jpg'
        photo = 'data:image/jpeg;base64,' + base64.b64encode(photo_path.read_bytes()).decode()
        response = client.post(target + '/comments', json={'text':'Great route', 'photos':[photo]})
        assert response.status_code == 201
        comment = response.json()
        assert comment['photos'] == [photo]
        assert client.post(target + '/comments', json={'text':'Invalid','photos':['data:image/svg+xml;base64,AAAA']}).status_code == 422
        sign_in(client, 'author@example.com')
        assert client.get(target + '/comments').json()[0]['id'] == comment['id']
        assert client.delete(target + f'/comments/{comment["id"]}').status_code == 403
        edited = client.patch(target, json={'title':'New title'}).json()
        assert edited['moderation_status'] == 'pending' and edited['status'] == 'draft'
        sign_in(client, 'admin')
        assert client.delete(target + f'/comments/{comment["id"]}').status_code == 204
        assert client.get(target + '/comments').json() == []


def test_multiple_transports_and_legacy_migration(tmp_path):
    path = tmp_path / 'transports.sqlite3'
    app = create_app(path)
    with TestClient(app) as client:
        register(client, 'transport@example.com')
        old = client.post('/api/v1/routes', json={**ROUTE, 'transport':'car'}).json()
        assert old['transports'] == ['car']
        route = client.post('/api/v1/routes', json={**ROUTE, 'transports':['car','walking']}).json()
        assert route['transports'] == ['car','walking']
        target = f'/api/v1/routes/{route["id"]}'
        updated = client.patch(target, json={'transports':['rail','walking']}).json()
        assert updated['transports'] == ['rail','walking']
        assert client.post(target + '/copy').json()['transports'] == ['rail','walking']
        assert client.patch(target, json={'transports':['invalid']}).status_code == 422
        cleared = client.patch(target, json={'transports':[]}).json()
        assert cleared['transports'] == [] and cleared['transport'] is None
    with sqlite3.connect(path) as db:
        db.execute('ALTER TABLE routes DROP COLUMN transports')
    with TestClient(app) as client:
        sign_in(client, 'transport@example.com')
        assert client.get(f'/api/v1/routes/{old["id"]}').json()['transports'] == ['car']
