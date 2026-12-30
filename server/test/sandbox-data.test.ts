// Настоящие люди в пробную копию не попадают: ни строками, ни именами сотрудников, ни секретами.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { CopyBase } from '@crm/shared/sandbox';
import { makeBase, ok } from './bricks-kit.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';

let t: CopyApp;
let a: Tab;
before(async () => {
  t = await copyApp();
  a = t.tab(t.admin.cookie);
});
after(() => t.close());

/** Вся база копии одним текстом: так видно и то, до чего поиск не дотягивается. */
async function everything(): Promise<string> {
  const sql = t.inside();
  const out: string[] = [];
  for (const { name } of await sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema in ('public', 'copy') and table_type = 'BASE TABLE'`) {
    const [x] = await sql<{ text: string | null }[]>`select string_agg(x::text, E'\n') as text from ${sql(name === 'clock' || name === 'ids' ? `copy.${name}` : name)} x`;
    out.push(x.text ?? '');
  }
  return out.join('\n').toLowerCase();
}

test('настоящие строки приходят без имён, телефонов, личных полей и секретов', async () => {
  const services = await makeBase(t, { Наименование: { type: 'text' }, Цена: { type: 'money' } });
  const clients = await makeBase(t, {
    Имя: { type: 'text', required: true }, Телефон: { type: 'phone', unique: true }, Почта: { type: 'email' }, Заметка: { type: 'long' }, Город: { type: 'text' }, Паспорт: { type: 'text', personal: true }, Доход: { type: 'number', personal: true },
    Пароль: { type: 'secret' }, Сумма: { type: 'money' }, Статус: { type: 'list', options: [{ id: 'new', label: 'Новый' }, { id: 'old', label: 'Старый' }] }, Услуга: { type: 'link', linkBaseId: services.id }, Менеджер: { type: 'user' },
  });
  const lead = await t.user({ roles: ['lead'], name: 'Серафима Громыкина', team: 'Команда 1' });
  const service = await services.add({ Наименование: 'Настройка для Сусанны, звонить +1 201 555 44 33', Цена: 5000 });
  const f = clients.f as Record<string, string>;
  const [n1, n2] = await Promise.all([
    clients.add({ Имя: 'Сусанна Верблюдова', Телефон: '+12015554433', Почта: 'susanna@real.test', Заметка: 'Дочь Прасковья, адрес Тополиная 5', Город: 'Приехала из Кызылорды к Сусанне', Паспорт: 'N0987654', Доход: 777123, Пароль: 'сезам-откройся', Сумма: 1500, Статус: 'Новый', Услуга: [service], Менеджер: lead.id } as never),
    clients.add({ Имя: 'Агафон Чистяков', Телефон: '+12019998877', Сумма: 300, Статус: 'Старый' } as never),
  ]);

  const [before] = await t.sql<{ data: Record<string, unknown> }[]>`select data from rows where id = ${n1}`;
  const choices = await ok<CopyBase[]>(a.get('/copy/choices'));
  const mine = choices.find((b) => b.id === clients.id)!;
  assert.deepEqual([mine.rows, mine.texts.map((x) => x.name)], [2, ['Имя', 'Заметка', 'Город']], 'личное поле открыть нельзя даже по ошибке');
  const s = await t.make(a, { rows: 'real', limit: 100, open: [f['Город'], f['Паспорт'], services.f['Наименование']] });
  assert.deepEqual([s.status, s.error], ['ready', null]);

  const all = await everything();
  for (const real of ['сусанн', 'верблюдов', 'агафон', 'чистяков', '7015554433', '701 555', '7019998877', 'susanna', 'прасковья', 'тополин', 'n0987654', '777123', 'сезам', 'громыкин', 'серафим']) assert.ok(!all.includes(real), `в копии нашлось «${real}»`);

  await a.enter();
  const { row } = await ok(a.get(`/rows/${n1}`));
  // Номера полей у копии свои, названия те же.
  const g = Object.fromEntries((await t.inside()<{ id: string; name: string }[]>`select id, name from fields where base_id = ${clients.id}`).map((x) => [x.name, x.id]));
  // Устройство строки прежнее: номер, сумма, статус, связь и ответственный на месте, а человек вымышленный.
  assert.deepEqual([row.data[g['Сумма']], row.data[g['Статус']], row.data[g['Услуга']], row.data[g['Менеджер']]], [before.data[f['Сумма']], before.data[f['Статус']], [service], lead.id]);
  assert.match(row.data[g['Имя']], /^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u);
  assert.match(row.data[g['Телефон']], /^\+999/);
  assert.match(row.data[g['Город']], /^Приехала из Кызылорды к /, 'открытый текст остался, имя из него убрано');
  assert.ok(!(g['Пароль'] in row.data) && !(g['Доход'] in row.data && row.data[g['Доход']] === 777123));
  assert.equal((await ok(a.get(`/rows/${n2}`))).row.no, 2);
  for (const q of ['Сусанна', 'Верблюдова', '7015554433']) assert.ok(!JSON.stringify((await a.get(`/search?q=${encodeURIComponent(q)}`)).body).toLowerCase().includes('верблюдов'), q);
  // Сотрудники те же, но без имён: права и команды можно проверить по-настоящему.
  const { people } = await ok(a.get('/copy/inside'));
  const twin = people.find((p: any) => p.id === lead.id);
  assert.deepEqual([twin.name, twin.roles, twin.team], ['Руководитель команды 1', ['Руководитель команды'], 'Команда 1']);
  await a.enter(lead.id);
  assert.equal((await ok(a.get('/me'))).name, 'Руководитель команды 1');
  assert.equal((await a.post('/bases', { name: 'Нельзя' })).status, 403, 'под ролью действуют права роли');
  await a.leave();
});

test('чужие базы создатель копии не выгрузит, а вымышленные строки проходят правила баз', async () => {
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'sandbox', '{}' from roles where key = 'finance' on conflict do nothing`;
  const clerk = t.tab((await t.user({ roles: ['finance'] })).cookie);
  assert.deepEqual((await ok(clerk.get('/copy/choices'))).filter((b: CopyBase) => b.name.startsWith('База ')), []);
  const s = await t.make(a, { rows: 'example', limit: 6 });
  assert.deepEqual([s.status, s.error, s.notes], ['ready', null, []]);
  const counts = await t.inside().unsafe<{ name: string; n: number }[]>(`select b.name, count(r.id) as n from bases b left join rows r on r.base_id = b.id where b.archived_at is null group by b.name`).catch(() => null);
  assert.ok(counts === null || counts.every((c) => c.n >= 6 || c.name === 'Сотрудники'), JSON.stringify(counts));
  await ok(a.del('/copy'));
  assert.equal((await ok(a.get('/copy'))).status, 'none');
  const [{ name }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  assert.equal((await t.sql`select 1 from pg_database where datname = ${`${name}_copy`}`).length, 0);
});
