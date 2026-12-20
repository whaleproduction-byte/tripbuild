import io
import json
from urllib.error import URLError

from fastapi.testclient import TestClient
from app import routing
from app.main import create_app


def test_five_stops(tmp_path, monkeypatch):
    points = [{'latitude': 56.8 + i / 100, 'longitude': 60.5} for i in range(5)]
    coordinates = [[point['longitude'], point['latitude']] for point in points]
    sample = {'routes': [{'geometry': {'coordinates': coordinates}, 'legs': [{}] * 4, 'distance': 400, 'duration': 80}]}

    def fake_open(request, timeout):
        body = json.loads(request.data)
        assert body['costing'] == 'pedestrian'
        assert len(body['locations']) == 5
        assert all(point['type'] == 'break' for point in body['locations'])
        assert timeout == 15
        return io.BytesIO(json.dumps(sample).encode())

    monkeypatch.setattr(routing, 'urlopen', fake_open)
    payload = {'points': points, 'mode': 'pedestrian'}
    with TestClient(create_app(tmp_path / 'test.sqlite3')) as client:
        response = client.post('/api/v1/routing', json=payload)
        assert response.status_code == 200
        assert response.json() == {'geometry': [[p['latitude'], p['longitude']] for p in points], 'distance_m': 400, 'duration_s': 80, 'provider': 'valhalla'}
        sample['routes'][0]['legs'].pop()
        assert client.post('/api/v1/routing', json=payload).status_code == 502
        assert client.post('/api/v1/routing', json={**payload, 'points': []}).status_code == 422

        def offline(*args, **kwargs):
            raise URLError('offline')

        monkeypatch.setattr(routing, 'urlopen', offline)
        assert client.post('/api/v1/routing', json=payload).status_code == 504


def test_search(tmp_path, monkeypatch):
    sample = {'features': [{'properties': {'name': 'Museum', 'osm_type': 'N', 'osm_id': 123, 'city': 'Example'}, 'geometry': {'coordinates': [60.5, 56.8]}}]}
    monkeypatch.setattr(routing, 'urlopen', lambda *args, **kwargs: io.BytesIO(json.dumps(sample).encode()))
    with TestClient(create_app(tmp_path / 'test.sqlite3')) as client:
        response = client.get('/api/v1/places', params={'q': 'Museum'})
        assert response.status_code == 200
        assert response.json() == [{'id':'N:123','name':'Museum','address':'Example','latitude':56.8,'longitude':60.5}]
        assert client.get('/api/v1/places', params={'q': 'a'}).status_code == 422
