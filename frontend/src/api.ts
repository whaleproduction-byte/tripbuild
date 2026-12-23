export type Category = 'city' | 'hiking' | 'road';
export type Transport = 'car' | 'bicycle' | 'walking' | 'rail' | 'plane';
export type Waypoint = { name: string; latitude: number; longitude: number; note: string };
export type RouteInput = { title: string; description: string; category: Category; waypoints: Waypoint[]; country: string; region: string; city: string; budget_rub: number | null; tags: string[]; photo: string | null; duration_hours: number | null; return_hours: number | null; transport: Transport | null };
export type Route = RouteInput & { id: number; owner_id: number; status: 'draft' | 'published'; source_route_id: number | null; author_name: string; rating: number | null; rating_count: number; my_rating: number | null; popularity: number; saved: boolean; planned_date: string | null };

export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const auth = path.startsWith('/auth/');
    const message = auth && response.status === 401 ? 'Неверная почта или пароль. Войдите в аккаунт.' : auth && response.status === 409 ? 'Эта почта уже зарегистрирована.' : response.status === 422 && auth ? 'Проверьте данные формы.' : typeof data?.detail === 'string' ? data.detail : response.status === 422 ? 'Проверьте название, категорию и координаты точек.' : 'Ошибка сервера (' + response.status + ').';
    throw new Error(message);
  }
  return response.status === 204 ? undefined as T : response.json();
}

export type User = { id: number; name: string; email: string; role: 'user' | 'admin' };
