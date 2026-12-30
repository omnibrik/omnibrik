// Где эта вкладка: в рабочей системе или в пробной копии. Решает кука, вкладка запоминает это при открытии и говорит серверу с каждым запросом.
// Если в соседней вкладке перешли туда или обратно, следующий запрос вернёт отказ, и страница откроется заново. Иначе кнопка, нажатая «в копии», сработала бы в работе.
import { lang, tr } from '@crm/shared/i18n';
import { PLACE_COOKIE, PLACE_HEADER, shiftDate, type CopyInside } from '@crm/shared/sandbox';

const cookieNow = (): boolean => document.cookie.split('; ').includes(`${PLACE_COOKIE}=copy`);
export const inCopy = cookieNow();

const real = window.fetch.bind(window);
function send(url: string, init: RequestInit = {}, copy = inCopy): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(PLACE_HEADER, copy ? '1' : '0');
  return real(url, { ...init, headers });
}
async function post<T>(url: string, body: unknown, copy = inCopy): Promise<T> {
  const r = await send(url, { method: 'POST', headers: { 'x-crm': '1', 'x-lang': lang(), 'content-type': 'application/json' }, body: JSON.stringify(body) }, copy);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error?.message ?? tr('Не получилось. Попробуйте ещё раз'));
  return data as T;
}

/** Билет выдаёт рабочая система, а входит по нему браузер уже в копии. */
async function enter(userId: string | null): Promise<void> {
  const ticket = await post<{ ticket: string }>('/api/copy/enter', { userId });
  await post('/api/sandbox/enter', ticket, true);
}
/** Открыть копию под этим сотрудником. null: под самим собой. */
export async function enterCopy(userId: string | null): Promise<void> {
  await enter(userId);
  location.assign('/');
}
export async function leaveCopy(to = '/'): Promise<void> {
  await post('/api/copy/leave', {});
  location.assign(to);
}

let entering: Promise<void> | null = null;
/** Через неё идут все запросы страницы, и те, что минуют api.ts. */
window.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return real(input, init);
  const r = await send(input, init);
  if (r.status !== 401 && r.status !== 409) return r;
  if (cookieNow() !== inCopy) {
    location.reload();
    return new Promise(() => {});
  }
  if (!inCopy || r.status !== 401 || input.startsWith('/api/copy')) return r;
  const code = (await r.clone().json().catch(() => null))?.error?.code;
  if (code !== 'login') return r;
  // Копию начали заново, и прежнего входа в ней больше нет. Пароль здесь не нужен: рабочая система знает, кто это.
  try {
    await (entering ??= enter(null).finally(() => (entering = null)));
  } catch {
    return r;
  }
  return send(input, init);
};

let ahead = 0;
/** Часы копии перевели: «сегодня» и «просрочено» на экране считаются по ним же. */
export const setAhead = (ms: number): void => void (ahead = ms);
/** Вызывается до загрузки остального кода. */
export async function startPlace(): Promise<void> {
  if (!inCopy) return;
  // Программа с ИИ просит доступ у рабочей системы, даже если в этом браузере сейчас открыта копия.
  if (location.pathname === '/authorize') {
    await leaveCopy(location.pathname + location.search);
    return new Promise(() => {});
  }
  document.documentElement.dataset.copy = '';
  const box = Object.assign(document.createElement('div'), { className: 'loading', textContent: tr('Открываем пробную копию…') });
  document.getElementById('root')!.append(box);
  shiftDate(() => ahead);
  const r = await send('/api/copy/inside').catch(() => null);
  if (r?.ok) setAhead(((await r.json()) as CopyInside).shift);
}
