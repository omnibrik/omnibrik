// Держит на телефоне сам интерфейс: CRM открывается сразу и даже без связи. Данные компании здесь не хранятся, их всегда отдаёт сервер.
const PAGE = 'crm-page';
const FILES = 'crm-files-';
const LOOK = 'crm-look';

self.addEventListener('install', (e) => e.waitUntil(fetch('/', { cache: 'no-store' }).then(keepPage).catch(() => {}).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)))].slice(0, 6).map((x) => x.toString(16).padStart(2, '0')).join('');
/** Запоминает страницу. Вышла новая версия: для её файлов заводится новое место, а от старых версий остаётся только прошлая. */
async function keepPage(r) {
  if (!r.ok || !(r.headers.get('content-type') ?? '').includes('text/html')) return;
  const text = await r.text();
  if (!text.includes('id="root"')) return;
  const place = await caches.open(PAGE);
  await place.put('/', new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-version': await hash(text) } }));
  const now = await filesPlace();
  const old = (await caches.keys()).filter((k) => k.startsWith(FILES) && k !== now);
  if (!(await caches.has(now))) await caches.open(now);
  await Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
}
const filesPlace = async () => FILES + ((await (await caches.open(PAGE)).match('/'))?.headers.get('x-version') ?? '0');

/** Имя файла меняется вместе с содержимым, поэтому сохранённый никогда не устаревает. */
async function file(request) {
  const place = await caches.open(await filesPlace());
  const kept = await place.match(request);
  if (kept) return kept;
  // Не изменившийся с прошлой версии файл заново не загружаем.
  const r = (await caches.match(request)) ?? (await fetch(request));
  if (r.ok && !(r.headers.get('content-type') ?? '').includes('text/html')) place.put(request, r.clone());
  return r;
}
async function page(request) {
  try {
    const r = await fetch(request);
    // 502 и 504 отвечает прокси, когда сам сервер молчит. Остальные ответы, и 503 с объяснением тоже, пишет CRM.
    if (r.status === 502 || r.status === 504) return (await caches.match('/', { cacheName: PAGE })) ?? r;
    keepPage(r.clone()).catch(() => {});
    return r;
  } catch (e) {
    const kept = await caches.match('/', { cacheName: PAGE });
    if (kept) return kept;
    throw e;
  }
}
/** Название, логотип и значок видны и без связи. */
async function look(request) {
  const place = await caches.open(LOOK);
  try {
    const r = await fetch(request);
    if (r.ok) place.put(request, r.clone());
    return r;
  } catch (e) {
    const kept = await place.match(request);
    if (!kept) throw e;
    const headers = new Headers(kept.headers);
    headers.set('x-kept', '1');
    return new Response(kept.body, { status: 200, headers });
  }
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/assets/')) e.respondWith(file(request));
  else if (url.pathname.startsWith('/api/brand')) e.respondWith(look(request));
  else if (request.mode === 'navigate' && !/^\/(api|mcp|help|embed|\.well-known)(\/|$)/.test(url.pathname)) e.respondWith(page(request));
});

/** Адреса самой CRM. Кабинет клиента и формы лежат на том же сайте, но диалогов в них нет. */
const INSIDE = /^\/(inbox|tasks|requests|bases|processes|watch|calculators|papers|people|finance|motivation|reports|s|company|shifts|knowledge|help|me|guard|settings|welcome)?(\/|$)/;
/** Нажали на уведомление о сообщении клиента: открываем диалог в уже открытой CRM, а нет её, в новой вкладке. */
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url;
  if (typeof url !== 'string' || !/^\/inbox\/[0-9a-f-]+$/.test(url)) return;
  e.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tab = tabs.find((t) => INSIDE.test(new URL(t.url).pathname));
    if (!tab) return self.clients.openWindow(url);
    await tab.focus();
    tab.postMessage({ open: url });
  })());
});
