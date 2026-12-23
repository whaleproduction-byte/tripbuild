import json
import time
from functools import lru_cache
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


LocationKind = Literal['country', 'region', 'city']


class LocationSuggestion(BaseModel):
    id: str
    name: str
    country: str = ''
    region: str = ''
    city: str = ''


@lru_cache(maxsize=256)
def location_suggestions(query: str, kind: LocationKind, cache_period: int):
    layers = {'country': ['country'], 'region': ['state', 'county'], 'city': ['city', 'locality']}[kind]
    params = [('q', query), ('limit', '15'), *[('layer', layer) for layer in layers]]
    upstream = fetch_json(Request(f'{SEARCH_URL}?{urlencode(params)}', headers={
        'User-Agent': 'TripBuild-local-demo/1.0', 'Accept-Language': 'ru',
    }), 'Photon')
    if not isinstance(upstream, dict) or not isinstance(upstream.get('features'), list):
        raise HTTPException(502, 'Photon вернул некорректный ответ.')
    result = []
    seen = set()
    for feature in upstream['features']:
        try:
            data = feature['properties']
            name, layer = data.get('name'), data.get('type')
            if not isinstance(name, str) or not name.strip() or layer not in layers:
                continue
            if kind == 'city' and layer == 'locality' and data.get('osm_value') not in ('city', 'town', 'village', 'hamlet', 'isolated_dwelling', 'locality'):
                continue
            country = name if kind == 'country' else (data.get('country') or '')
            region = name if kind == 'region' else (data.get('state') or data.get('county') or '') if kind == 'city' else ''
            city = name if kind == 'city' else ''
            key = (country, region, city)
            if key in seen:
                continue
            seen.add(key)
            result.append(LocationSuggestion(id=f"{data.get('osm_type', '')}:{data.get('osm_id', '')}", name=name, country=country, region=region, city=city))
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
    return tuple(result)


@router.get('/locations', response_model=list[LocationSuggestion])
def search_locations(kind: LocationKind, q: str = Query(min_length=2, max_length=120), country: str = Query('', max_length=120), region: str = Query('', max_length=120)):
    query = q.strip()
    if len(query) < 2:
        raise HTTPException(422, 'Введите минимум два символа.')
    results = location_suggestions(query.casefold(), kind, int(time.monotonic() // 300))
    # Prefer matches in the already selected location, while allowing a different city or country.
    return sorted(results, key=lambda item: (
        bool(country and item.country.casefold() != country.strip().casefold()),
        bool(region and item.region.casefold() != region.strip().casefold()),
    ))[:8]
