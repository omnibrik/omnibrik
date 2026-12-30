// Стенд пробной копии: рабочая система слушает настоящий порт, копия работает отдельным процессом, а вход и куки как в браузере.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { CopyState } from '@crm/shared/sandbox';
import { databaseUrl } from '../src/config.ts';
import { connect, type Sql } from '../src/db.ts';
import { testApp, type Reply, type TestApp } from './helpers.ts';

export interface Tab {
  cookies: Map<string, string>;
  /** Вкладка думает, что она в копии. */
  copy: boolean;
  get: <T = any>(url: string) => Promise<Reply<T>>;
  post: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  put: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  patch: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  del: <T = any>(url: string) => Promise<Reply<T>>;
  /** Перейти в копию под этим сотрудником; без номера: под самим собой. */
  enter: (userId?: string) => Promise<void>;
  leave: () => Promise<void>;
}
export interface CopyApp extends TestApp {
  url: string;
  /** База копии, чтобы заглянуть в неё напрямую. */
  inside: () => Sql;
  tab: (cookie: string) => Tab;
  make: (tab: Tab, body?: unknown) => Promise<CopyState>;
}

export async function copyApp(o: { empty?: boolean } = {}): Promise<CopyApp> {
  const t = await testApp(o);
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
  const [{ name }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  let own: Sql | null = null;
  const tab = (cookie: string): Tab => {
    const cookies = new Map([cookie.split('=') as [string, string]]);
    const call = (method: string) => async (path: string, body?: unknown): Promise<Reply> => {
      const r = await fetch(`${url}/api${path}`, {
        method, headers: { 'x-crm': '1', 'x-copy': self.copy ? '1' : '0', cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      for (const line of r.headers.getSetCookie()) {
        const [k, v] = line.split(';')[0].split('=');
        if (v) cookies.set(k, v);
        else cookies.delete(k);
      }
      const text = await r.text();
      return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
    };
    const self: Tab = {
      cookies, copy: false, get: call('GET'), post: (u, b) => call('POST')(u, b ?? {}), put: (u, b) => call('PUT')(u, b ?? {}), patch: (u, b) => call('PATCH')(u, b ?? {}), del: call('DELETE'),
      async enter(userId) {
        const r = await self.post('/copy/enter', { userId: userId ?? null });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        self.copy = true;
        assert.equal((await self.post('/sandbox/enter', r.body)).status, 200);
      },
      async leave() {
        await self.post('/copy/leave');
        self.copy = false;
      },
    };
    return self;
  };
  return {
    ...t, url, tab, inside: () => (own ??= connect(databaseUrl(`${name}_copy`), 2)),
    async make(x, body = { rows: 'none' }) {
      const r = await x.post<CopyState>('/copy', body);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      for (;;) {
        const { body: s } = await x.get<CopyState>('/copy');
        if (s.status !== 'making') return s;
        await new Promise((done) => setTimeout(done, 200));
      }
    },
    async close() {
      await own?.end({ timeout: 2 });
      await t.app.inject({ method: 'DELETE', url: '/api/copy', headers: { cookie: t.admin.cookie, 'x-crm': '1' } });
      await t.close();
    },
  };
}
