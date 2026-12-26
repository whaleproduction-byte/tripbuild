export type Category = 'city' | 'hiking' | 'road';
export type Transport = 'car' | 'bicycle' | 'walking' | 'rail' | 'plane';
export type Waypoint = { name: string; latitude: number; longitude: number; note: string };
export type RouteInput = { title: string; description: string; category: Category; waypoints: Waypoint[]; country: string; region: string; city: string; budget_rub: number | null; tags: string[]; photo: string | null; duration_hours: number | null; transports: Transport[] };
export type Route = RouteInput & { id: number; owner_id: number; status: 'draft' | 'published'; moderation_status: 'draft' | 'pending' | 'approved' | 'rejected'; moderation_note: string; revision: number; source_route_id: number | null; author_name: string; author_username: string; author_avatar: string | null; author_starred: boolean; like_count: number; my_liked: boolean; rating: number | null; rating_count: number; my_rating: number | null; popularity: number; saved: boolean; planned_date: string | null };

export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const auth = path.startsWith('/auth/');
    const message = auth && response.status === 401 ? 'Неверная почта или пароль. Войдите в аккаунт.' : auth && response.status === 409 && typeof data?.detail !== 'string' ? 'Почта или никнейм уже заняты.' : response.status === 422 && auth ? 'Проверьте данные формы.' : typeof data?.detail === 'string' ? data.detail : response.status === 422 ? 'Проверьте название, категорию и координаты точек.' : 'Ошибка сервера (' + response.status + ').';
    throw new Error(message);
  }
  return response.status === 204 ? undefined as T : response.json();
}

export type User = { id: number; name: string; email: string; role: 'user' | 'admin'; account_type: 'individual' | 'organization'; organization_name: string | null; route_limit: number | null; username: string; bio: string; avatar: string | null; social_links: Record<string,string>; email_verified: boolean; starred: boolean };
export type RouteComment = { id: number; user_id: number; author_name: string; author_username: string; author_avatar: string | null; author_starred: boolean; text: string; photos: string[]; created_at: string };

export async function listAllRoutes(path: string) {
  const routes: Route[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await request<Route[]>(path + '?limit=100&offset=' + offset);
    routes.push(...page);
    if (page.length < 100) return routes;
  }
}
