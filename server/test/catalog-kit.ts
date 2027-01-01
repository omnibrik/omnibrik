// Общее для проверок каталога процессов: системы, короткие вызовы и компания, которая всё назвала по-своему.
// План и создание в каталоге это полное применение настройки, до секунды каждое. Где нужны только вопросы, зовите asked: он их считает без применения.
import assert from 'node:assert/strict';
import { after } from 'node:test';
import type { CatalogAnswers, CatalogItem, CatalogMade, CatalogNeed, CatalogPlan } from '@crm/shared/config/catalog';
import type { ConfigDoc } from '@crm/shared/config/doc';
import type { ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { readyFor } from '../src/modules/config/catalog.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

/** Стенды живут до конца файла: таймеры общие, и закрытая база мешала бы соседней. */
const stands: TestApp[] = [];
export const stand = async (): Promise<TestApp> => { const t = await testApp({ empty: true }); stands.push(t); return t; };
after(async () => {
  for (const t of stands) await t.close();
});

export const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
export const listOf = (t: TestApp): Promise<CatalogItem[]> => ok(t.admin.get('/catalog'));
export const plan = (c: Client, id: string, x: CatalogAnswers = {}): Promise<CatalogPlan> => ok(c.post(`/catalog/${id}/plan`, x));
export async function make(c: Client, id: string, x: CatalogAnswers = {}): Promise<CatalogMade & { plan: CatalogPlan }> {
  const p = await plan(c, id, x);
  assert.deepEqual(p.plan.problems, [], id);
  return { ...(await ok(c.post(`/catalog/${id}/create`, { ...x, stamp: p.plan.stamp }))), plan: p };
}
/** Те же вопросы и пустые места, что и в плане, но без самого плана. */
export async function asked(t: TestApp, id: string, x: CatalogAnswers = {}): Promise<{ needs: CatalogNeed[]; blanks: string[] }> {
  const { needs, blanks } = await readyFor(t.sql, (await loadUser(t.sql, t.admin.id))!, id, x, true);
  return { needs, blanks };
}
export const need = (p: { needs: CatalogNeed[] }, ref: string) => p.needs.find((n) => n.ref === ref)!;
export const everything = async (t: TestApp): Promise<ConfigDoc> => ok(t.admin.post('/config/export', {}));
export const draft = async (t: TestApp, id: string) => (await t.sql<{ draft: ProcessDef; published: number | null }[]>`select draft, published from processes where id = ${id}`)[0];
export async function issues(t: TestApp, id: string) {
  const { access } = (await loadUser(t.sql, t.admin.id))!;
  return checkDef((await draft(t, id)).draft, await loadWorld(t.sql, access, id)).issues;
}
/** Чего процесс не может знать заранее: каналы ещё не подключены, вложенный процесс ещё черновик. */
export const later = /подключает администратор|не опубликован|Сначала опубликуйте процесс|выберите основную валюту/;
/** Каталог большой: за один круг вход администратора успел бы «устареть», а новая роль просит свежий. */
export const awake = (s: TestApp) => s.sql`update sessions set proved_at = now()`;
/** Проверенный черновик больше не нужен: с сотнями процессов каждая следующая проверка шла бы дольше. Базы и роли остаются. */
export const done = (s: TestApp, id: string) => s.sql`update processes set archived_at = now() where id = ${id}`;

/** Компания, которая жила без шаблонов: свои названия, случайные ключи, в списке другие варианты. */
export async function byHand(t: TestApp) {
  const c = t.admin;
  const field = async (base: string, body: object) => (await ok(c.post(`/bases/${base}/fields`, body))).id as string;
  const clients = (await ok(c.post('/bases', { name: 'Наши клиенты', icon: 'users' }))).id as string;
  const fio = (await ok(c.get(`/bases/${clients}/structure`))).base?.titleField;
  await field(clients, { name: 'Мобильный', type: 'phone' });
  await field(clients, { name: 'E-mail', type: 'email' });
  const pays = (await ok(c.post('/bases', { name: 'Оплаты', icon: 'wallet' }))).id as string;
  const sum = await field(pays, { name: 'Сумма', type: 'money' });
  await field(pays, { name: 'Оплатить до', type: 'date' });
  const status = await field(pays, { name: 'Статус', type: 'list', options: [{ label: 'Ждём' }, { label: 'Оплачено' }] });
  await field(pays, { name: 'Клиент', type: 'link', linkBaseId: clients });
  const role = (await ok(c.post('/roles', { name: 'Управляющий студией', color: 'gold' }))).id as string;
  await ok(c.post('/finance/categories', { name: 'Оплата услуг', kind: 'income' }));
  await ok(c.post('/finance/categories', { name: 'Оплата услуг', kind: 'expense' }));
  const cash = (await ok(c.post('/finance/accounts', { name: 'Касса студии', kind: 'cash', currency: 'USD' }))).id as string;
  const { fields } = await ok(c.get(`/bases/${pays}/structure`));
  return { clients, fio, pays, sum, status, role, cash, options: fields.find((f: any) => f.id === status).options as { id: string; label: string }[], title: fields.find((f: any) => f.type === 'text')?.id as string };
}
