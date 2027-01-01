// Каталог процессов глазами агента и программы: найти, понять, что нужно, создать черновик или забрать его документом.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { agent, testApp, type TestApp } from './agent-kit.ts';
import { all, everythingAllowed, makeKey } from './api-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp({ empty: true });
});
after(() => t.close());
const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};

test('агент находит процесс, видит вопросы и создаёт черновик', async () => {
  const a = await agent(t, t.admin, { extras: ['roles'] });
  assert.equal((await a.ok('process_catalog', { search: 'отпуска' })).items[0].id, 'day_off');
  assert.ok((await a.ok('get_guide', {})).includes('process_catalog'));
  const card = await a.ok('process_catalog', { process: 'Заявка на отпуск' });
  assert.ok(card.steps.some((s: string) => s.startsWith('Управляющий согласует')) && card.needs.some((n: { ref: string; value: string }) => n.ref === 'roles.owner' && n.value === '+'));
  assert.deepEqual(card.blanks, []);
  const dry = await a.ok('create_from_catalog', { process: 'day_off', dry_run: true });
  assert.ok(dry.changes.length && !(await t.sql`select 1 from processes`).length);
  const made = await a.ok('create_from_catalog', { process: 'day_off' });
  const [p] = await t.sql`select name, published from processes where key = ${made.key}`;
  assert.deepEqual([p.name, p.published, made.issues], ['Заявка на отпуск', null, []]);
  // Отмена обычная, как у любой настройки.
  await a.ok('undo_config', { history: made.history });
  assert.equal((await t.sql`select 1 from processes where archived_at is null`).length, 0);
  await a.fails('process_catalog', { process: 'такого нет' }, /каталоге/);
});

test('агент находит готовый набор словами человека и знает, чего в нём нет', async () => {
  const a = await agent(t, t.admin, { extras: ['roles'] });
  const { items } = await a.ok('template_catalog', { search: 'чиню телефоны' });
  assert.equal(items[0].id, 'service_center');
  assert.ok(items[0].lacks.length > 20 && items[0].fits.length && items[0].later.length && items[0].group === 'Ремонт, стройка и выезд');
  assert.ok((await a.ok('get_guide', {})).includes('template_catalog'));
  const inside = await a.ok('template_catalog', { template: 'Сервисный центр: ремонт телефонов и техники' });
  assert.ok(inside.contents.some((c: string) => c.startsWith('Процессы: Принять в ремонт')) && !items[0].contents);
  await a.fails('template_catalog', { template: 'такого нет' }, /template_catalog/);
  const key = await makeKey(t, t.admin, everythingAllowed);
  const all = (await key.ok('templates.list', {})).items as { id: string; group: string | null }[];
  assert.ok(all.length > 10 && all.every((x) => x.group));
  assert.deepEqual((await key.ok('templates.list', { group: 'blank' })).items.map((x: { id: string }) => x.id), ['empty']);
  assert.equal((await key.call('templates.list', { group: 'нет такой' })).status, 400);
  // Свой шаблон карточки не имеет, но в списке и в поиске он есть.
  await ok(t.admin.post('/config/templates', { name: 'Наш набор', pick: ['roles'] }));
  const own = (await key.ok('templates.list', { search: 'наш набор' })).items[0];
  assert.deepEqual([own.name, own.ready, own.group, own.lacks, own.fits], ['Наш набор', false, null, '', []]);
});

test('агент видит, что смущает каталог: похожую базу и то, что помешает', async () => {
  const u = await testApp({ empty: true });
  try {
    const { id } = await ok(u.admin.post('/bases', { name: 'Поставщики', icon: 'users' }));
    for (const f of [{ name: 'Телефон', type: 'phone' }, { name: 'Почта', type: 'email' }, { name: 'Заметка', type: 'long' }, { name: 'Договор', type: 'text', required: true }]) await ok(u.admin.post(`/bases/${id}/fields`, f));
    const a = await agent(u, u.admin, { extras: ['roles'] });
    const card = await a.ok('process_catalog', { process: 'lead_new' });
    const clients = card.needs.find((n: { ref: string }) => n.ref === 'bases.clients');
    assert.deepEqual([clients.value, clients.maybe, card.notes], ['+', 'Поставщики', []]);
    const other = await a.ok('process_catalog', { process: 'lead_new', use: { 'bases.clients': 'Поставщики' } });
    assert.ok(other.notes.length === 1 && other.notes[0].includes('«Договор»'));
  } finally {
    await u.close();
  }
});

test('ключ без права на роли ролей не создаёт, а с чтением не создаёт ничего', async () => {
  const a = await agent(t, t.admin, { extras: [] });
  await a.fails('create_from_catalog', { process: 'review_ask' }, /Роли/);
  // Роли оставлены пустыми: остальное создаётся.
  const { needs } = await a.ok('process_catalog', { process: 'review_ask' });
  const use = Object.fromEntries(needs.filter((n: { ref: string }) => n.ref.startsWith('roles.')).map((n: { ref: string }) => [n.ref, '']));
  const made = await a.ok('create_from_catalog', { process: 'review_ask', use });
  assert.equal(made.blanks.length, 2);
  assert.ok(made.issues.length);
  const reader = await agent(t, t.admin, { scopes: { config: { '*': 'read' } } });
  const tools = await reader.tools();
  assert.ok(tools.includes('process_catalog') && !tools.includes('create_from_catalog'));
});

test('программа по API получает ответы, которые обещает документ', async () => {
  const key = await makeKey(t, t.admin, everythingAllowed);
  assert.ok((await key.ok('catalog.list', {})).items.length > 20);
  const card = await key.ok('catalog.card', { process: 'errand', name: 'Просьба' });
  assert.equal((await key.call('catalog.create', { process: 'errand', name: 'Просьба', stamp: 'чужой' })).status, 409);
  assert.equal((await key.ok('catalog.create', { process: 'errand', name: 'Просьба', stamp: card.stamp })).name, 'Просьба');
  // Правка до создания: тот же процесс документом.
  const { doc } = await key.ok('catalog.card', { process: 'day_off', name: 'Отгулы' });
  const { stamp } = await key.ok('config.plan', { doc });
  await key.ok('config.apply', { doc, stamp });
  assert.equal((await t.sql`select 1 from processes where archived_at is null and name = 'Отгулы'`).length, 1);
  const reader = await makeKey(t, t.admin, { scopes: all('read', 'config'), extras: [] });
  assert.equal((await reader.call('catalog.create', { process: 'errand', stamp: 'x' })).status, 403);
});
