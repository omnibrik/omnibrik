// «Написать» в карточке клиента рисуется при любом наборе каналов: раньше карточка падала целиком, если диалог есть, а писать с другого номера неоткуда.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { Router } from 'wouter';
import type { RowContact } from '@crm/shared/talk';

let vite: ViteDevServer;
let clear: () => void = () => undefined;
let draw: (data: RowContact, other?: boolean) => string;
before(async () => {
  // Браузера здесь нет, а часть модулей при загрузке к нему обращается.
  Object.assign(globalThis, { window: globalThis, document: { cookie: '' }, addEventListener: () => undefined, localStorage: { getItem: () => null, setItem: () => undefined }, location: { origin: 'http://crm', pathname: '/', search: '', hash: '' }, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }) });
  const root = resolve(import.meta.dirname, '../../web');
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, cacheDir: resolve(import.meta.dirname, '../../node_modules/.vite-markup') });
  const load = <T>(path: string) => vite.ssrLoadModule(path) as Promise<T>;
  const { Contact } = await load<{ Contact: ComponentType<any> }>('/src/pages/bases/Contact.tsx');
  const { queryClient } = await load<{ queryClient: any }>('/src/app/api.ts');
  // Память запросов держит таймеры, и без этого проверка не закончится.
  clear = () => queryClient.clear();
  draw = (data, other) => {
    queryClient.setQueryData(['/rows/r1/contact'], data);
    queryClient.setQueryData(['/inbox/channels'], []);
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Router, { ssrPath: '/', children: createElement(Contact, { rowId: 'r1', title: 'Анна', other }) })));
  };
});
after(async () => { clear(); await vite?.close(); });

test('карточка клиента: диалог есть, а других номеров нет', () => {
  const way = (n: number) => ({ id: 'whatsapp', name: 'WhatsApp', account: `a${n}`, accountName: `Номер ${n}`, template: false });
  const data = (dialogId: string | null, n: number) => ({ dialogId, channels: Array.from({ length: n }, (_, i) => way(i)) }) as RowContact;
  assert.match(draw(data('d1', 0)), /Написать/);
  assert.equal(draw(data('d1', 0), true), '');
  assert.equal(draw(data(null, 0)), '');
  for (const n of [1, 2, 4]) {
    assert.match(draw(data(null, n)), /Написать/);
    assert.match(draw(data('d1', n), true), /с другого номера/);
  }
});
