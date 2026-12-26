import sqlite3

from fastapi.testclient import TestClient

from app.auth import password_hash
from app.main import create_app


def test_social_access_and_feed(tmp_path):
    app = create_app(tmp_path / 'social.sqlite3')
    password = 'test-password-123'
    with TestClient(app) as visitor, TestClient(app) as admin:
        account = visitor.post('/api/v1/auth/register', json={
            'name': 'Traveler', 'username': 'trail_friend',
            'email': 'traveler@example.test', 'password': password,
        }).json()
        assert account['email_verified'] is False
        account_id = account['id']
        with sqlite3.connect(app.state.database) as db:
            db.execute("INSERT INTO users(display_name,email,password_hash,role) VALUES(?,?,?,'admin')",
                       ('Admin', 'admin', password_hash(password)))
            db.execute("""INSERT INTO routes(owner_id,title,description,category,status,moderation_status)
                SELECT 2,'Extra ' || value,'','city','published','approved' FROM json_each('[1,2,3,4,5]')""")
            db.execute("""INSERT INTO waypoints(route_id,position,name,latitude,longitude,note)
                SELECT id,0,'Stop',56.8,60.6,'' FROM routes WHERE title LIKE 'Extra %'""")
        route_ids = [item['id'] for item in visitor.get('/api/v1/routes').json()]
        for route_id in route_ids[:10]:
            assert visitor.put(f'/api/v1/routes/{route_id}/saved', json={'saved': True}).status_code == 200
        saved_path = f'/api/v1/routes/{route_ids[10]}/saved'
        assert visitor.put(saved_path, json={'saved': True}).status_code == 403
        assert visitor.post(f'/api/v1/routes/{route_ids[-1]}/copy').status_code == 403
        assert visitor.patch(f'/api/v1/admin/users/{account_id}', json={'starred': True}).status_code == 403
        assert admin.post('/api/v1/auth/login', json={'email': 'admin', 'password': password}).status_code == 200
        changed = admin.patch(f'/api/v1/admin/users/{account_id}', json={'email_verified': True, 'starred': True})
        assert changed.json()['email_verified'] is True
        assert visitor.put(saved_path, json={'saved': True}).status_code == 200
        assert visitor.post(f'/api/v1/routes/{route_ids[-1]}/copy').status_code == 201
        profile = visitor.get(f'/api/v1/profiles/{account_id}').json()
        assert profile['starred'] is True and 'email' not in profile
        assert visitor.put('/api/v1/profiles/2/follow', json={'following': True}).json()['following']
        liked = f'/api/v1/routes/{route_ids[-1]}/like'
        assert visitor.put(liked, json={'liked': True}).json()['like_count'] == 1
        assert visitor.put(liked, json={'liked': True}).json()['like_count'] == 1
        assert visitor.get('/api/v1/feed').json()[0]['id'] == route_ids[-1]
