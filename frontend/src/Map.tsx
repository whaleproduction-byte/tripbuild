import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { request, type Waypoint } from './api';
import GlassSelect from './GlassSelect';

type Coord = [number, number];
type Routing = { geometry: Coord[]; distance_m: number; duration_s: number; provider: 'valhalla' };
type Mode = 'car' | 'pedestrian';
const tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const attribution = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>';
const emptyGeometry = { type: 'FeatureCollection', features: [] } as const;
const routeColor = '#C67549';
maplibregl.setWorkerUrl(workerUrl);

export default function Map({ points, defaultMode, onAdd, buildSignal = 0 }: { points: Waypoint[]; defaultMode: Mode; onAdd?: (latitude: number, longitude: number) => void; buildSignal?: number }) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const clickRef = useRef(onAdd);
  const lastBuildSignal = useRef(buildSignal);
  const [ready, setReady] = useState(false);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [mapError, setMapError] = useState('');
  const [routeError, setRouteError] = useState('');
  const [mode, setMode] = useState<Mode>(defaultMode);
  const [busy, setBusy] = useState(false);
  const [route, setRoute] = useState<{ key: string; value: Routing } | null>(null);
  const valid = points.filter(p => Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 90 && Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180);
  const routeKey = JSON.stringify([mode, valid.map(p => [p.latitude, p.longitude])]);
  const result = route?.key === routeKey ? route.value : null;
  clickRef.current = onAdd;
  useEffect(() => {
    let active = true;
    let map: maplibregl.Map | undefined;
    function resize() {
      if (!active || !container.current || !container.current.clientWidth || !container.current.clientHeight) return;
      if (map) { map.resize(); setLayoutRevision(previous => previous + 1); return; }
      try {
        map = new maplibregl.Map({
          container: container.current,
          style: {
            version: 8,
            sources: { osm: { type: 'raster', tiles: [tileUrl], tileSize: 256, maxzoom: 19, attribution } },
            layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#d3ddd2' } }, { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.48, 'raster-contrast': -0.03, 'raster-brightness-max': 0.88 } }],
          },
          center: [60.61, 56.84],
          zoom: 11,
          attributionControl: false,
        });
        mapRef.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
        map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-left');
        map.on('error', () => { if (active) setMapError('Картографическая подложка временно недоступна.'); });
        map.on('load', () => {
          if (!active || !map) return;
          map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
          map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': 8, 'line-color': '#FFF4E8' } });
          map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': 4, 'line-color': routeColor, 'line-dasharray': [2, 2] } });
          setReady(true);
        });
        map.on('click', event => clickRef.current?.(event.lngLat.lat, event.lngLat.lng));
      } catch {
        if (active) setMapError('Не удалось запустить карту. Координаты остаются доступны в списке.');
      }
    }
    const observer = new ResizeObserver(resize);
    if (container.current) observer.observe(container.current);
    resize();
    return () => { active = false; observer.disconnect(); markers.current.forEach(marker => marker.remove()); markers.current = []; map?.remove(); mapRef.current = null; };
  }, []);
  useEffect(() => { setRouteError(''); }, [routeKey]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    markers.current.forEach(marker => marker.remove());
    const coords: Coord[] = valid.map(p => [p.longitude, p.latitude]);
    const line: Coord[] = result ? result.geometry.map(([lat, lon]) => [lon, lat]) : coords;
    const source = map.getSource('route') as GeoJSONSource;
    source.setData(line.length >= 2 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } } : { type: 'FeatureCollection', features: [...emptyGeometry.features] });
    map.setPaintProperty('route', 'line-dasharray', result ? [1, 0] : [2, 2]);
    markers.current = coords.map((point, index) => {
      const marker = document.createElement('div');
      marker.className = 'map-pin';
      marker.style.width = '32px';
      marker.style.height = '32px';
      marker.textContent = String(index + 1);
      const label = document.createElement('span');
      label.className = 'map-pin-label';
      label.textContent = valid[index].name;
      marker.append(label);
      marker.title = valid[index].name;
      return new maplibregl.Marker({ element: marker }).setLngLat(point).addTo(map);
    });
    if (coords.length === 1) map.jumpTo({ center: coords[0], zoom: 14 });
    else if (line.length > 1) {
      const bounds = line.reduce((value, point) => value.extend(point), new maplibregl.LngLatBounds(line[0], line[0]));
      const width = map.getContainer().clientWidth;
      const height = map.getContainer().clientHeight;
      const side = Math.min(60, width * 0.12);
      const controlsHeight = map.getContainer().parentElement?.querySelector('.routing-controls')?.getBoundingClientRect().height ?? 110;
      map.fitBounds(bounds, { padding: { top: Math.min(controlsHeight + 20, height * 0.52), left: side, right: side, bottom: Math.min(65, height * 0.14) }, maxZoom: 14, duration: 0 });
    }
  }, [ready, routeKey, result, layoutRevision]);
  async function buildRoute() {
    if (busy || valid.length < 2 || valid.length > 10) return;
    setBusy(true); setRouteError('');
    try {
      const value = await request<Routing>('/routing', 'POST', { points: valid.map(({ latitude, longitude }) => ({ latitude, longitude })), mode });
      setRoute({ key: routeKey, value });
    } catch (error) {
      setRoute(null);
      setRouteError(error instanceof Error ? error.message : 'Не удалось построить маршрут. Повторите попытку.');
    } finally { setBusy(false); }
  }
  useEffect(() => {
    if (lastBuildSignal.current === buildSignal) return;
    lastBuildSignal.current = buildSignal;
    void buildRoute();
  }, [buildSignal]);
  return <section className="map-panel" aria-label="Интерактивная карта">
    <div ref={container} id="tripbuild-map" className="map-canvas" />
    <div className="map-label">{onAdd ? 'Нажмите на карту, чтобы добавить точку' : 'Карта маршрута'}</div>
    {!ready && !mapError && <p className="map-warning" role="status">Загрузка карты…</p>}
    {mapError && <p className="map-warning" role="alert">{mapError}</p>}
    <div className="routing-controls">
      <label>Тип маршрута <GlassSelect label="Тип маршрута" value={mode} options={[{ value: "car", label: "На автомобиле" }, { value: "pedestrian", label: "Пешком" }]} onChange={value => { setMode(value as Mode); setRouteError(""); }} /></label>
      <button className="primary" disabled={busy || valid.length < 2 || valid.length > 10} onClick={() => void buildRoute()}>{busy ? 'Построение…' : 'Построить маршрут'}</button>
      <div role="status">{result ? <><strong>{(result.distance_m / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} км · {Math.ceil(result.duration_s / 60)} мин</strong><small>Построено Valhalla · OpenStreetMap</small></> : <span>{busy ? 'Ищем путь по дорогам и тропам…' : routeError ? 'Показаны прямые линии между точками.' : 'Прямые линии. Постройте маршрут по дорогам.'}</span>}</div>
      {valid.length > 10 && <p>Построение маршрута доступно для 2–10 точек.</p>}
      {routeError && <p role="alert">{routeError}</p>}
    </div>
  </section>;
}
