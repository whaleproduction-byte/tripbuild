import sqlite3

from fastapi.testclient import TestClient

from app.main import create_app

CREDENTIALS = {'name': 'Alice', 'email': 'alice@example.com', 'password': 'test-password-123'}


def register(client):
    response = client.post('/api/v1/auth/register', json=CREDENTIALS)
    assert response.status_code == 201
    with sqlite3.connect(client.app.state.database) as db:
        db.execute('UPDATE users SET email_verified=1 WHERE id=?', (response.json()['id'],))
    return response.json()['id']


def login(client):
    response = client.post('/api/v1/auth/login', json={key: CREDENTIALS[key] for key in ('email', 'password')})
    assert response.status_code == 200


def test_routes_workflow(tmp_path):
    app = create_app(tmp_path / 'test.sqlite3')
    with TestClient(app) as client:
        user_id = register(client)
        catalog = client.get('/api/v1/routes').json()
        assert len(catalog) >= 3
        original = catalog[0]
        route_id = original['id']
        assert client.patch(f'/api/v1/routes/{route_id}', json={'title': 'Changed'}).status_code == 403
        copy_response = client.post(f'/api/v1/routes/{route_id}/copy')
        assert copy_response.status_code == 201
        copy = copy_response.json()
        assert copy['owner_id'] == user_id and copy['source_route_id'] == route_id
        assert copy['status'] == 'draft' and copy['waypoints'] == original['waypoints']
        copy_id = copy['id']
        new_points = [{**original['waypoints'][0], 'name': 'New stop'}]
        assert client.patch(f'/api/v1/routes/{copy_id}', json={'title':'New name', 'waypoints':new_points, 'status':'published'}).status_code == 200
        assert client.get(f'/api/v1/routes/{route_id}').json() == original
        assert client.patch(f'/api/v1/routes/{copy_id}', json={'title':None}).status_code == 422
        assert client.patch(f'/api/v1/routes/{copy_id}', json={'owner_id':2}).status_code == 422
        assert client.patch(f'/api/v1/routes/{copy_id}', json={'waypoints':[{'name':'Invalid','latitude':999,'longitude':0}]}).status_code == 422
        assert client.get('/api/v1/routes/9999').status_code == 404
    with TestClient(app) as client:
        login(client)
        assert client.get(f'/api/v1/routes/{copy_id}').json()['title'] == 'New name'
        assert client.delete(f'/api/v1/routes/{copy_id}').status_code == 204
        assert client.get(f'/api/v1/routes/{copy_id}').status_code == 404


def test_create_route(tmp_path):
    with TestClient(create_app(tmp_path / 'test.sqlite3')) as client:
        register(client)
        payload = {'title':'New route', 'category':'city', 'waypoints':[{'name':'Stop','latitude':56.8,'longitude':60.6}]}
        response = client.post('/api/v1/routes', json=payload)
        assert response.status_code == 201
        route = response.json()
        assert route['status'] == 'draft'
        assert client.get('/api/v1/me/routes').json()[0] == route
        assert route not in client.get('/api/v1/routes').json()
        assert client.post('/api/v1/routes', json={**payload, 'owner_id':2}).status_code == 422
        assert client.post('/api/v1/routes', json={**payload, 'title':'   '}).status_code == 422


def test_discovery(tmp_path):
    app = create_app(tmp_path / 'discovery.sqlite3')
    with TestClient(app) as client:
        register(client)
        route = client.get('/api/v1/routes').json()[0]
        target = f'/api/v1/routes/{route["id"]}'
        assert route['country'] in ('Россия', 'Франция') and route['budget_rub'] is not None
        assert client.put(target + '/saved', json={'saved': True, 'planned_date': '2027-01-02'}).json()['saved']
        assert client.get('/api/v1/me/saved').json()[0]['planned_date'] == '2027-01-02'
        assert client.put(target + '/saved', json={'saved': True, 'planned_date': 'invalid'}).status_code == 422
        assert route['my_rating'] is None
        assert client.post(target + '/rating', json={'value': 4}).json()['my_rating'] == 4
        rating = client.post(target + '/rating', json={'value': 5}).json()
        assert rating['rating_count'] == 1 and rating['rating'] == 5
        assert client.post(target + '/rating', json={'value': 6}).status_code == 422
        assert client.post(target + '/view').json()['popularity'] == 1
        copy = client.post(target + '/copy').json()
        assert copy['tags'] == route['tags'] and copy['budget_rub'] == route['budget_rub']
        assert copy['rating_count'] == 0 and not copy['saved']
        copy_target = f'/api/v1/routes/{copy["id"]}'
        assert client.patch(copy_target, json={'budget_rub': -1}).status_code == 422
        assert client.patch(copy_target, json={'popularity': 999}).status_code == 422
        assert client.patch(copy_target, json={'budget_rub': None, 'city': 'Казань'}).json()['city'] == 'Казань'
    with TestClient(app) as client:
        login(client)
        assert client.get('/api/v1/me/saved').json()[0]['planned_date'] == '2027-01-02'
        assert client.get(target).json()['rating'] == 5
        assert client.get(target).json()['my_rating'] == 5
        assert not client.put(target + '/saved', json={'saved': False}).json()['saved']
        assert client.get('/api/v1/me/saved').json() == []



def test_auth_and_isolation(tmp_path):
    app = create_app(tmp_path / 'auth.sqlite3')
    with TestClient(app) as client:
        assert client.get('/api/v1/auth/me').json() is None
        assert client.get('/api/v1/me/routes').status_code == 401
        route_id = client.get('/api/v1/routes').json()[0]['id']
        target = f'/api/v1/routes/{route_id}'
        assert client.post(target + '/copy').status_code == 401
        assert client.post('/api/v1/auth/register', json=CREDENTIALS, headers={'Origin':'https://example.com'}).status_code == 403
        alice = register(client)
        assert client.get('/api/v1/auth/me').json()['id'] == alice
        private = client.post(target + '/copy').json()['id']
        client.put(target + '/saved', json={'saved':True})
        client.post(target + '/rating', json={'value':3})
        old_token = client.cookies.get('tripbuild_session')
        assert client.post('/api/v1/auth/logout').status_code == 200
        assert client.get('/api/v1/auth/me', cookies={'tripbuild_session':old_token}).json() is None
        bob = client.post('/api/v1/auth/register', json={**CREDENTIALS,'email':'bob@example.com'}).json()['id']
        assert bob != alice
        assert client.get(f'/api/v1/routes/{private}').status_code == 404
        assert client.get('/api/v1/me/saved').json() == []
        assert client.get(target).json()['my_rating'] is None
        assert client.patch('/api/v1/auth/me', json={'name':'Bob'}).json()['name'] == 'Bob'
        assert client.post('/api/v1/auth/logout').status_code == 200
        assert client.post('/api/v1/auth/login', json={'email':CREDENTIALS['email'],'password':'wrong'}).status_code == 401
        login(client)
        assert client.get(f'/api/v1/routes/{private}').status_code == 200
        assert client.get(target).json()['my_rating'] == 3


def test_admin_management(tmp_path):
    import sqlite3
    from app.auth import password_hash
    app = create_app(tmp_path / 'admin.sqlite3')
    with TestClient(app) as client:
        register(client)
        target = client.get('/api/v1/routes').json()[0]['id']
        draft = client.post(f'/api/v1/routes/{target}/copy').json()['id']
        assert client.get('/api/v1/admin/routes').status_code == 403
        assert client.delete(f'/api/v1/routes/{target}').status_code == 403
        with sqlite3.connect(app.state.database) as db:
            db.execute("INSERT INTO users(display_name,email,password_hash,role) VALUES(?,?,?,'admin')", ('Admin', 'admin', password_hash('test-admin-password')))
        client.post('/api/v1/auth/logout')
        assert client.post('/api/v1/auth/login', json={'email':'admin','password':'test-admin-password'}).json()['role'] == 'admin'
        assert any(route['id'] == draft for route in client.get('/api/v1/admin/routes').json())
        assert client.patch(f'/api/v1/routes/{draft}', json={'title':'Moderated'}).status_code == 200
        assert client.delete(f'/api/v1/routes/{draft}').status_code == 204
        assert all(route['id'] != draft for route in client.get('/api/v1/admin/routes').json())


def test_public_deployment(tmp_path, monkeypatch):
    frontend = tmp_path / 'dist'
    frontend.mkdir()
    (frontend / 'index.html').write_text('<h1>TripBuild</h1>', encoding='utf-8')
    monkeypatch.setenv('TRIPBUILD_FRONTEND_DIR', str(frontend))
    monkeypatch.setenv('TRIPBUILD_PUBLIC_ORIGIN', 'https://tripbuild.example')
    with TestClient(create_app(tmp_path / 'public.sqlite3'), base_url='https://tripbuild.example') as client:
        assert 'TripBuild' in client.get('/').text
        assert client.get('/api/v1/health').json() == {'status': 'ok'}
        assert client.post('/api/v1/auth/register', json=CREDENTIALS, headers={'Origin': 'https://wrong.example'}).status_code == 403
        response = client.post('/api/v1/auth/register', json=CREDENTIALS, headers={'Origin': 'https://tripbuild.example'})
        assert response.status_code == 201 and 'Secure' in response.headers['set-cookie']
        assert client.get('/api/v1/auth/me').json()['role'] == 'user'
        assert client.get('/api/v1/admin/routes').status_code == 403
