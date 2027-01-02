import { QueryClient, useMutation, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { lang, tr } from '@crm/shared/i18n';
import { isAway } from '../pages/settings/signin/idle';
import { askProof, proofs, turned } from '../pages/settings/signin/ask';
import { ringClient } from '../pages/talk/bell';
import { showCall } from '../pages/talk/call';
import { hideTyping, showTyping } from '../pages/talk/typing';
import { afterBack } from '../ui/back';
import { say } from '../ui/toast';
import { landed } from '../ui/unsaved';
import { gone } from './gone';
import { startLive } from './live';
import { found, isUpdating, missed } from './net';
import { inCopy } from './place';
import { presses } from './twice';
import { untold } from './untold';

/** Ошибка сервера. message можно показывать человеку, fields: ошибки по полям формы. */
export class ApiFail extends Error {
  status: number;
  code: string;
  fields: Record<string, string>;
  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

const GATES = ['login', 'second_step', 'second_setup', 'outside'];
/** Свои заголовки страниц, которые открыты внутри чужого сайта: чей это сайт и какой посетитель. */
export const ownHeaders: Record<string, string> = {};

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  const key = proofs();
  let r: Response;
  try {
    r = await fetch(`/api${url}`, {
      method,
      headers: { 'x-crm': '1', 'x-lang': lang(), ...ownHeaders, ...(isAway() ? { 'x-away': '1' } : {}), ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    missed();
    throw new ApiFail(0, 'offline', tr('Нет связи с сервером'));
  }
  const data = await r.json().catch(() => null);
  // Так отвечает прокси, когда сам сервер молчит: для человека это та же пропавшая связь.
  if ((r.status === 502 || r.status === 504) && !data?.error) {
    missed();
    throw new ApiFail(0, 'offline', tr('Нет связи с сервером'));
  }
  // CRM обновляется: связь есть, а работать пока не с чем. Полоса сверху скажет об этом и уйдёт сама.
  if (isUpdating(r.status, data)) {
    missed(true);
    throw new ApiFail(r.status, data.error.code, data.error.message);
  }
  found();
  if (!r.ok) {
    const e = data?.error;
    // Человек подтвердил вход, пока этот запрос был в пути. С прежним ключом сервер его не выполнял, поэтому повторить можно любой.
    if (e?.code === 'login' && url !== '/signin/prove' && (await turned(key))) return call<T>(method, url, body);
    // Вход закончился или ему чего-то не хватает: что показать вместо страницы, решает ответ /me.
    if (url !== '/me' && GATES.includes(e?.code)) void queryClient.invalidateQueries({ queryKey: ['/me'] });
    if (e?.code === 'prove' && (await askProof())) return call<T>(method, url, body);
    throw new ApiFail(r.status, e?.code ?? 'crash', e?.message ?? tr('Что-то пошло не так'), e?.fields);
  }
  return data as T;
}
export const api = {
  get: <T>(url: string) => call<T>('GET', url),
  post: <T = unknown>(url: string, body?: unknown) => call<T>('POST', url, body ?? {}),
  put: <T = unknown>(url: string, body?: unknown) => call<T>('PUT', url, body ?? {}),
  patch: <T = unknown>(url: string, body?: unknown) => call<T>('PATCH', url, body ?? {}),
  del: <T = unknown>(url: string, body?: unknown) => call<T>('DELETE', url, body),
};

export const queryClient = new QueryClient({
  defaultOptions: {
    // always: без связи запрос сразу отвечает «нет связи», а не ждёт молча. Иначе кнопка «Сохранить» зависла бы, а потом сработала сама.
    mutations: { networkMode: 'always' },
    queries: { networkMode: 'always', staleTime: 10_000, refetchOnWindowFocus: true, // Без связи хватает одной попытки: дальше ждём её возвращения, и тогда всё читается заново.
      retry: (n, e) => n < (e instanceof ApiFail && e.status === 0 ? 1 : 2) && !(e instanceof ApiFail && e.status >= 400 && e.status < 500) },
  },
});

/**
 * Фоновое обновление не вышло, а данные на экране уже есть: оставляем их и об ошибке молчим.
 * Иначе короткий обрыв связи заменил бы страницу сообщением и стёр всё, что человек на ней набрал. Отказ по существу (403, 404) виден всегда.
 */
export function steady<Q extends { data?: unknown; error: Error | null }>(q: Q): Q {
  const { error } = q;
  const passing = q.data !== undefined && error instanceof ApiFail && (error.status === 0 || error.status === 401 || error.status >= 500);
  // Обёртка, а не копия: копия подписала бы экран на все изменения запроса сразу.
  return passing ? Object.create(q, { error: { value: null }, isError: { value: false } }) : q;
}
/** Чтение данных. Ключ запроса равен адресу, поэтому обновлять можно по началу адреса: refresh('/bases'). */
export function useGet<T>(url: string | null, options: Partial<UseQueryOptions<T, ApiFail>> = {}) {
  const q = useQuery<T, ApiFail>({ queryKey: [url], queryFn: () => api.get<T>(url!), enabled: url !== null, ...options });
  // По ошибке /me видно, что вход закончился: её не прячем.
  return url === '/me' ? q : steady(q);
}
/** Чтение одной записи, у которой своя страница: удалённую или закрытую из памяти браузера не показывает. */
export function useOne<T>(url: string) {
  const q = useGet<T>(url);
  // Другая запись на той же странице это новое открытие.
  const opened = useMemo(() => Date.now(), [url]);
  return gone(q, opened) ? (Object.create(q, { data: { value: undefined } }) as typeof q) : q;
}
export const refresh = (...prefixes: string[]) =>
  queryClient.invalidateQueries({ predicate: (q) => prefixes.some((p) => String(q.queryKey[0]).startsWith(p)) });

/** Действие, которое идёт мимо useSend: пока оно не закончилось, второе нажатие его не повторяет. */
export function useOnce<A extends unknown[]>(run: (...args: A) => Promise<unknown>): (...args: A) => Promise<void> {
  const busy = useRef(false);
  return async (...args) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await run(...args);
    } finally {
      busy.current = false;
    }
  };
}

/** Отказать может и сама страница, ещё до сервера: файл не картинка. Дальше все ждут один вид отказа, с полями. */
export function asFail(e: unknown): never {
  throw e instanceof ApiFail ? e : new ApiFail(0, 'failed', e instanceof Error ? e.message : String(e));
}

/**
 * Изменение данных. После успеха обновляет адреса из refresh и показывает done.
 * Ошибка без полей показывается всплывающим сообщением; ошибки полей бери из mutation.error.fields. shown: страница сама показывает любую ошибку у формы, и второй раз говорить о ней незачем.
 */
export function useSend<V = void, T = unknown>(send: (value: V) => Promise<T>, o: { refresh?: string[]; done?: string; shown?: boolean; onDone?: (result: T, value: V) => void } = {}) {
  const { sent } = useRef({ sent: presses<V, T>() }).current;
  return useMutation<T, ApiFail, V>({
    mutationFn: (value) => sent.send(value, send).catch(asFail),
    onSuccess: async (result, value) => {
      if (!sent.answered(value)) return;
      landed(true);
      if (o.refresh) await refresh(...o.refresh);
      if (o.done) say(o.done);
      o.onDone?.(result, value);
    },
    onError: (e, value) => {
      if (!sent.answered(value)) return;
      landed(false);
      if (!o.shown && !Object.keys(e.fields).length) say(e.message);
    },
  });
}

/** Два диалога стали одним, и прежнего больше нет. Начатый ответ и открытая страница переходят в тот, что остался. Черновики кладёт pages/talk/drafts.ts. */
function follow(from: string, into: string): void {
  const read = (key: string) => { try { return JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { return {}; } };
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith('crm-talk:') && k.endsWith(`:client:${from}`))) {
    const to = key.replace(from, into);
    const [was, now] = [read(key), read(to)];
    // Ответ могли начать в обоих: не теряем ни один.
    localStorage.setItem(to, JSON.stringify({ text: [now.text, was.text].filter(Boolean).join('\n\n'), files: [...(now.files ?? []), ...(was.files ?? [])], reply: now.reply ?? was.reply ?? null, subject: now.subject || was.subject }));
    localStorage.removeItem(key);
    dispatchEvent(new Event('crm-draft'));
  }
  if (location.pathname === `/inbox/${from}`) afterBack(() => navigate(`/inbox/${into}`, { replace: true }));
}

/** Что обновить, когда сервер прислал событие. Темы описаны в server/src/core/events.ts. */
function onLive(topic: string) {
  const [name, id, was] = topic.split(':');
  if (name === 'notifications') void refresh('/notifications', '/me');
  if (name === 'tasks') void refresh('/tasks', '/requests', '/learning');
  if (name === 'talk') void refresh(`/talk/requests/${id}`, `/talk/rows/${id}`, `/talk/chats/${id}`, `/talk/news/${id}`);
  if (name === 'chats') void refresh('/chats', '/company/unread');
  if (name === 'news') void refresh('/news', '/talk/news', '/company/unread');
  if (name === 'company') void refresh('/company/people', '/company/me', '/settings/company');
  if (name === 'knowledge') void refresh('/knowledge');
  if (name === 'inbox') {
    if (was) follow(was, id);
    if (id) hideTyping(id);
    void refresh('/inbox');
  }
  // Я прочитал: меняются число в меню и список, а сама переписка та же.
  if (name === 'seen') void refresh('/inbox?', '/inbox/unread');
  if (name === 'client') ringClient(id);
  if (name === 'typing') showTyping(id);
  if (name === 'channels') void refresh('/channels', '/inbox');
  // Шаг входа, связь номера, список «Личное», работа службы мостов.
  if (name === 'messengers') void refresh('/messengers', '/bridges', '/channels');
  if (name === 'telegram') void refresh('/telegram', '/signin');
  if (name === 'call') {
    showCall(id);
    void refresh(`/inbox/calls/${id}`);
  }
  if (name === 'rows') void refresh(`/bases/${id}`, '/rows');
  if (name === 'request') void refresh(`/requests/${id}`, `/company/card?link=/requests/${id}`);
  // Вместе с процессами и правами меняется меню: «Мои процессы».
  if (name === 'processes') void refresh('/processes', '/directory', '/me');
  if (name === 'hook') void refresh(`/processes/${id}/hook`);
  if (name === 'modules') void refresh('/modules', '/actions');
  if (name === 'watch') void refresh('/watch');
  if (name === 'system') void refresh('/system');
  if (name === 'wishes') void refresh('/wishes');
  if (name === 'calculators') void refresh('/calculators');
  if (name === 'papers') void refresh('/papers');
  if (name === 'portal') void refresh('/settings/portal', '/portal-clients');
  if (name === 'connections') void refresh('/connections', '/ai');
  if (name === 'reports') void refresh('/reports', '/data/reports');
  if (name === 'sections') void refresh('/me', '/sections', '/menu');
  // Тему, которую выбрал человек, могли убрать из разрешённых или вернуть: об этом скажет /me.
  if (name === 'brand') void refresh('/brand', '/me');
  if (name === 'copy') void refresh('/copy');
  if (name === 'rates') void refresh('/rates', '/finance');
  if (name === 'finance') void refresh('/finance');
  if (name === 'motivation') void refresh('/motivation');
  if (name === 'time') void refresh('/time');
  if (name === 'shifts') void refresh('/shifts', '/settings/shifts', '/company/people');
  if (name === 'cabinet') void refresh('/cabinet', '/settings/cabinet', '/away', '/me', '/directory', '/company/people');
}
/** Сервер перезапустили: вкладок сотни, и все сразу они бы его завалили. Каждая выбирает свой миг. */
const soon = (seconds: number) => Math.random() * seconds * 1000;
export function listen(): () => void {
  // Пока связи не было, могло измениться что угодно: открытые на экране данные читаются заново. Прочитанное после возвращения уже свежее.
  const reread = (before: number) => void queryClient.invalidateQueries({ refetchType: 'active', predicate: (q) => q.state.dataUpdatedAt < before });
  let timer = 0;
  const live = startLive({
    stream: () => new EventSource('/api/stream'),
    near: 'BroadcastChannel' in window ? new BroadcastChannel(inCopy ? 'crm-live-copy' : 'crm-live') : null,
    visible: () => document.visibilityState !== 'hidden',
    onTopic: onLive,
    onGap: (before) => { clearTimeout(timer); timer = window.setTimeout(() => reread(before), soon(3)); },
    pause: () => 3000 + soon(4),
  });
  const turn = () => (document.visibilityState === 'hidden' ? live.hidden() : live.shown());
  const refused = (e: PromiseRejectionEvent) => {
    const text = untold(e.reason);
    if (text === null) return;
    e.preventDefault();
    if (text) say(text);
  };
  addEventListener('unhandledrejection', refused);
  // Уходящая страница отпускает соединение сразу: браузер ещё держит её в памяти для «Назад».
  const leave = () => live.release();
  document.addEventListener('visibilitychange', turn);
  addEventListener('pagehide', leave);
  addEventListener('pageshow', turn);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', turn);
    removeEventListener('pagehide', leave);
    removeEventListener('pageshow', turn);
    removeEventListener('unhandledrejection', refused);
    live.stop();
  };
}
