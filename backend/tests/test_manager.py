import hashlib
import hmac
import json
import time
from urllib.parse import urlencode
from uuid import uuid4

from fastapi.testclient import TestClient
from app.main import create_app
from app.tour_thread import confirmed


def headers(user_id, token='test-token', age=0):
    fields = {'auth_date': str(int(time.time()) - age), 'user': json.dumps({'id': user_id, 'first_name': 'Manager'})}
    data = '\n'.join(f'{key}={value}' for key, value in sorted(fields.items()))
    secret = hmac.new(b'WebAppData', token.encode(), hashlib.sha256).digest()
    fields['hash'] = hmac.new(secret, data.encode(), hashlib.sha256).hexdigest()
    return {'Authorization': 'tma ' + urlencode(fields)}


def test_manager_mini_app(tmp_path, monkeypatch):
    monkeypatch.setenv('TRIPBUILD_TELEGRAM_BOT_TOKEN', 'test-token')
    monkeypatch.setenv('TRIPBUILD_TELEGRAM_MANAGER_IDS', '42,43')
    monkeypatch.delenv('TRIPBUILD_TELEGRAM_CHAT_ID', raising=False)
    path = tmp_path / 'test.sqlite'
    request_id = uuid4()
    endpoint = f'/api/v1/manager/tours/{request_id}'
    thread = f'/api/v1/tour-chat/{request_id}/thread'
    with TestClient(create_app(path)) as client:
        confirmed(path, request_id, 'Место: Алтай', [{'role': 'user', 'content': 'Travel'}], 'Got it')
        assert client.get(endpoint).status_code == 401
        assert client.get(endpoint, headers=headers(99)).status_code == 403
        assert client.get(endpoint, headers=headers(42, age=90000)).status_code == 401
        assert client.get(endpoint, headers=headers(42, token='wrong')).status_code == 401
        assert client.get(endpoint, headers=headers(42)).json()['history'] == [{'role': 'user', 'content': 'Travel'}, {'role': 'assistant', 'content': 'Got it'}]
        assert client.post(endpoint + '/claim', headers=headers(42)).status_code == 200
        assert client.post(endpoint + '/claim', headers=headers(43)).status_code == 409
        assert client.get(endpoint, headers=headers(43)).status_code == 403
        result = client.post(thread, json={'content': 'Hello'})
        assert result.status_code == 200
        assert client.post(endpoint + '/message', headers=headers(42), json={'content': 'Welcome'}).status_code == 200
        assert client.get(thread).json()['messages'][-1]['content'] == 'Welcome'
        assert client.post(endpoint + '/close', headers=headers(42)).json()['closed']
        assert client.post(thread, json={'content': 'Again'}).status_code == 409
        assert client.post(endpoint + '/message', headers=headers(42), json={'content': 'Again'}).status_code == 409
