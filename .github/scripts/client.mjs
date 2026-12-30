// Разговор с CRM теми же запросами, что и страница в браузере: вход, загрузка файла выпуска, ожидание версии. Общее для box.mjs (Docker) и server.mjs (свой сервер).
import { randomUUID } from 'node:crypto';
import { openAsBlob, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const step = (text) => console.log(`\n=== ${text}`);
export const need = (ok, text) => {
  if (!ok) throw new Error(text);
  console.log(`    ${text}: да`);
};
export const passwordIn = (text) => /(?:пароль|password)[^:\n]*:?\s+(\S+)/i.exec(text)?.[1];

/** Номера версий вслед за нынешней и свежий заголовок для них в обоих списках изменений. */
export const NEWS = { en: 'CHANGELOG.md', ru: 'CHANGELOG.ru.md' };
const nowIn = (root) => /^## (\d+)\.(\d+)\.(\d+)/m.exec(readFileSync(resolve(root, NEWS.en), 'utf8')).slice(1).map(Number);
export function numbers(root) {
  const now = nowIn(root);
  return (n) => [now[0], now[1], now[2] + n].join('.');
}
/** Самый большой шаг, какой бывает: растёт первое число. */
export const big = (root) => `${nowIn(root)[0] + 1}.0.0`;
/** У версии, где выросло первое число, раздел «Нужно сделать» обязателен. */
export const withNews = (root, file, version) => readFileSync(resolve(root, file), 'utf8').replace(/^## /m, `## ${version}, 2027-01-15\n\nCheck.\n${version.endsWith('.0.0') ? '\n### To do\n- Nothing.\n' : ''}\n## `);

export function client(at) {
  let cookie = '';
  async function call(method, path, body, o = {}) {
    const form = body instanceof FormData;
    // Без connection: close запрос ушёл бы по соединению с уже остановленным сервером.
    const r = await fetch(`${at}/api${path}`, { method, headers: { 'x-crm': '1', cookie, connection: 'close', ...(body && !form ? { 'content-type': 'application/json' } : {}) }, body: body && (form ? body : JSON.stringify(body)) });
    const given = r.headers.getSetCookie().find((c) => c.startsWith('crm_session='))?.split(';')[0];
    if (given) cookie = given;
    const text = await r.text();
    if (!r.ok && !o.soft) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 500)}`);
    return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  }
  return {
    call,
    /** Новая система: прежний вход ей не знаком. */
    forget: () => void (cookie = ''),
    login: async (password) => void (await call('POST', '/login', { login: 'admin', password })),
    brand: async () => (await call('GET', '/brand')).body.name,
    version: async () => (await call('GET', '/system/version')).body.version,
    system: async () => (await call('GET', '/system')).body,
    /** Ждёт названную версию и считает, сколько раз вместо CRM ответила страница «Обновляемся». */
    async until(version, minutes = 6) {
      let closed = 0;
      for (const end = Date.now() + minutes * 60_000; Date.now() < end; await sleep(500)) {
        const r = await call('GET', '/system/version', undefined, { soft: true }).catch(() => null);
        if (r?.status === 503) closed += r.body?.error?.code === 'updating' ? 1 : 0;
        // После возврата к копии прежний вход закрыт, но CRM уже отвечает.
        if (r?.status === 401 && version === null) return closed;
        if (r?.status === 200 && r.body.version === version) return closed;
      }
      throw new Error(`За ${minutes} минут версия не стала ${version ?? 'прежней'}`);
    },
    async health() {
      for (let i = 0; i < 240; i++, await sleep(500)) if (await fetch(`${at}/api/health`, { headers: { connection: 'close' } }).then((r) => r.ok, () => false)) return;
      throw new Error('CRM не отвечает');
    },
    /** Файл выпуска идёт кусками, как со страницы. Возвращает версию, которую CRM в нём нашла. */
    async upload(file) {
      const [body, id, part] = [await openAsBlob(file), randomUUID(), 8 * 1024 * 1024];
      for (let from = 0; ; from += part) {
        const last = from + part >= body.size;
        const form = new FormData();
        form.append('file', body.slice(from, from + part), 'crm.tar');
        const r = await call('POST', `/system/releases?id=${id}&at=${from}&last=${last ? 1 : 0}`, form);
        if (last) return r.body.version;
      }
    },
  };
}
