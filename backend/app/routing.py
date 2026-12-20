import json
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

router = APIRouter(prefix='/api/v1')
ROUTING_URL = 'https://valhalla1.openstreetmap.de/route'
SEARCH_URL = 'https://photon.komoot.io/api/'


class Point(BaseModel):
    model_config = ConfigDict(extra='forbid')
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)


class RoutingRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    points: list[Point] = Field(min_length=2, max_length=10)
    mode: Literal['car', 'pedestrian']


class RoutingResult(BaseModel):
    geometry: list[tuple[float, float]] = Field(min_length=2)
    distance_m: float = Field(ge=0, allow_inf_nan=False)
    duration_s: float = Field(ge=0, allow_inf_nan=False)
    provider: Literal['valhalla'] = 'valhalla'


class Place(BaseModel):
    id: str
    name: str
    address: str
    latitude: float
    longitude: float


def fetch_json(request: Request, service: str):
    try:
        with urlopen(request, timeout=15) as response:
            return json.load(response)
    except HTTPError as error:
        if error.code == 429:
            raise HTTPException(503, f'{service}: слишком много запросов. Повторите позже.') from None
        if error.code in (400, 404, 422):
            raise HTTPException(422, f'{service} не нашёл результат для запроса.') from None
        raise HTTPException(502, f'{service}: ошибка внешнего сервиса.') from None
    except (TimeoutError, URLError, OSError):
        raise HTTPException(504, f'{service} не отвечает. Повторите позже.') from None
    except ValueError:
        raise HTTPException(502, f'{service}: некорректный ответ.') from None


@router.post('/routing', response_model=RoutingResult)
def calculate_route(payload: RoutingRequest):
    body = {
        'locations': [{'lat': p.latitude, 'lon': p.longitude, 'type': 'break'} for p in payload.points],
        'costing': 'pedestrian' if payload.mode == 'pedestrian' else 'auto',
        'format': 'osrm', 'shape_format': 'geojson',
    }
    request = Request(ROUTING_URL, data=json.dumps(body).encode(), headers={
        'Content-Type': 'application/json', 'X-Client-Id': 'TripBuild-local-demo', 'User-Agent': 'TripBuild-local-demo/1.0',
    }, method='POST')
    upstream = fetch_json(request, 'Valhalla')
    try:
        route = upstream['routes'][0]
        if len(route['legs']) != len(payload.points) - 1:
            raise ValueError('Incomplete route')
        geometry = [(lat, lon) for lon, lat in route['geometry']['coordinates']]
        if not all(-90 <= lat <= 90 and -180 <= lon <= 180 for lat, lon in geometry):
            raise ValueError('Invalid geometry')
        return RoutingResult(geometry=geometry, distance_m=route['distance'], duration_s=route['duration'])
    except (KeyError, TypeError, ValueError, IndexError, AttributeError):
        raise HTTPException(502, 'Valhalla вернул неполный или некорректный маршрут.') from None


@router.get('/places', response_model=list[Place])
def search_places(q: str = Query(min_length=2, max_length=160), latitude: float | None = Query(None, ge=-90, le=90), longitude: float | None = Query(None, ge=-180, le=180)):
    params = {'q': q.strip(), 'limit': 5}
    if len(params['q']) < 2:
        raise HTTPException(422, 'Введите минимум два символа.')
    if latitude is not None and longitude is not None:
        params.update({'lat': latitude, 'lon': longitude})
    upstream = fetch_json(Request(f'{SEARCH_URL}?{urlencode(params)}', headers={'User-Agent': 'TripBuild-local-demo/1.0'}), 'Photon')
    if not isinstance(upstream, dict) or not isinstance(upstream.get('features'), list):
        raise HTTPException(502, 'Photon вернул некорректный ответ.')
    result = []
    for feature in upstream.get('features', []):
        try:
            properties = feature['properties']
            lon, lat = feature['geometry']['coordinates']
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            street = ' '.join(filter(None, [properties.get('street'), properties.get('housenumber')]))
            address = ', '.join(dict.fromkeys(filter(None, [street, properties.get('city'), properties.get('state'), properties.get('country')])))
            name = properties.get('name') or street or properties.get('city') or address
            if name:
                result.append(Place(id=f"{properties.get('osm_type', '')}:{properties.get('osm_id', '')}", name=name, address=address, latitude=lat, longitude=lon))
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
    return result
