// Какие способы видны на странице «Каналы»: вход с обычного аккаунта стоит первым, официальные спрятаны до ответа администратора, уже подключённое видно всегда.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChoicesReply } from '@crm/shared/choices';
import type { ChannelsPage } from '@crm/shared/talk';
import { shownWays } from '../../web/src/pages/settings/channels/ways.ts';
import { config } from '../src/config.ts';
import { makeRole } from './api-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let lead: Client;
const was = config.messengers;
before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], name: 'Тимлид' });
});
after(async () => {
  config.messengers = was;
  await t?.close();
});

const page = async () => ok(await t.admin.get<ChannelsPage>('/channels')) as ChannelsPage;
const answer = async (c: Client) => (ok(await c.get<ChoicesReply>('/choices')) as ChoicesReply).values.officialWays === true;
/** «мессенджер: способы по порядку», только официальные и мосты: боты и почта сюда не относятся. */
const seen = (p: ChannelsPage, rule: boolean) => {
  const s = shownWays(p, rule);
  return { ways: Object.fromEntries(s.messengers.map((m) => [m.id, m.ways.map((w) => (w.official ? 'официально' : 'обычный'))])), only: s.only, hidden: s.hidden };
};
/** Экран прячет ровно то, чем сервер не даёт подключить: иначе кнопка вела бы к отказу, или подключить было бы нечем. */
function agrees(p: ChannelsPage, rule: boolean): void {
  const left = new Set(shownWays(p, rule).messengers.flatMap((m) => m.ways.map((w) => w.channel)));
  for (const w of p.messengers.flatMap((m) => m.ways)) if (w.channel) assert.equal(!left.has(w.channel), !!w.hidden, w.channel);
}
const first = (p: ChannelsPage) => p.messengers.find((m) => m.ways.some((w) => !w.official) && m.ways.some((w) => w.official && w.page === null && w.channel))!;

test('официальные способы спрятаны, пока администратор не ответил иначе', async () => {
  const p = await page();
  const m = first(p);
  assert.ok(m, 'есть мессенджер, который подключают двумя путями');
  assert.equal(await answer(t.admin), false);
  agrees(p, false);
  const plain = shownWays(p, false);
  for (const x of plain.messengers) {
    const all = p.messengers.find((y) => y.id === x.id)!.ways;
    const gone = all.filter((w) => !x.ways.some((y) => y.id === w.id));
    // Прячется только официальный способ, у которого есть замена. Бот, почта и сайт на месте.
    assert.ok(gone.every((w) => w.official && w.page === null && all.some((y) => !y.official)), x.id);
  }
  assert.equal(plain.messengers.find((x) => x.id === m.id)!.ways.some((w) => w.official && w.page === null), false);
  assert.deepEqual([plain.hidden, plain.only], [true, false], 'внизу страницы есть строка о них');
  assert.ok(plain.tucked.includes(m.id), 'у самого мессенджера тоже: там, где моста не поставить, подсказка нужна рядом с причиной');
  assert.deepEqual(shownWays({ messengers: p.messengers, accounts: p.messengers.flatMap((x) => x.ways).filter((x) => x.official && x.channel).map((x) => ({ channel: x.channel! })) }, false).tucked, [], 'всё официальное уже подключено и видно');
  assert.ok(p.messengers.find((x) => x.id === 'telegram')!.ways.some((w) => w.page) && plain.messengers.find((x) => x.id === 'telegram')!.ways.some((w) => w.page), 'бот для клиентов виден');

  assert.equal((await lead.put('/choices/officialWays', { value: true })).status, 403, 'решает администратор');
  ok(await t.admin.put('/choices/officialWays', { value: true }));
  assert.equal(await answer(lead), true);
  agrees(await page(), true);
  const open = shownWays(p, true);
  assert.deepEqual([open.hidden, open.tucked], [false, []]);
  for (const x of open.messengers) {
    assert.equal(x.ways.length, p.messengers.find((y) => y.id === x.id)!.ways.length, x.id);
    const ready = x.ways.filter((w) => w.state !== 'off');
    assert.deepEqual(ready.map((w) => w.official), [...ready.map((w) => w.official)].sort(), `${x.id}: обычный аккаунт стоит первым`);
  }
});

test('уже подключённое официально видно и без правила', async () => {
  const p = await page();
  const m = first(p);
  const way = m.ways.find((w) => w.official && w.page === null && w.channel)!;
  const s = shownWays({ messengers: p.messengers, accounts: [{ channel: way.channel! }] }, false);
  assert.ok(s.messengers.find((x) => x.id === m.id)!.ways.some((w) => w.id === way.id));
});

test('владелец сервера оставил только официальные: они видны сразу, и прятать их нечем', async () => {
  config.messengers = 'official';
  try {
    const p = await page();
    agrees(p, false);
    const s = seen(p, false);
    assert.deepEqual([s.only, s.hidden], [true, false]);
    assert.equal(s.ways[first(p).id][0], 'официально', 'закрытый способ первым не стоит');
  } finally {
    config.messengers = was;
  }
  // Мессенджеры выключены совсем: звать к официальным незачем.
  config.messengers = 'off';
  try {
    const s = seen(await page(), false);
    assert.deepEqual([s.only, s.hidden], [false, false]);
  } finally {
    config.messengers = was;
  }
});

test('кому подключение открывают зря, страница знает заранее: переписку увидит тот, у кого есть «Входящие», сам или по другой роли', async () => {
  const { sql } = t;
  const inbox = (scope: string) => [{ object: 'inbox', id: '*', rights: { scope } }];
  const [answers, blind, none, both] = [await makeRole(t, 'otvechaet', inbox('own')), await makeRole(t, 'sklad', []), await makeRole(t, 'bez_dialogov', inbox('none')), await makeRole(t, 'dve_roli', [])];
  const team = async (name: string, parent: string | null = null) => (await sql<{ id: string }[]>`insert into teams (name, parent_id) values (${name}, ${parent}) returning id`)[0].id;
  const top = await team('Отдел');
  const [front, back, quiet] = [await team('Первая линия', top), await team('Архив', top), await team('Склад')];
  const under = await team('Ночная смена', back);
  await t.user({ roles: ['otvechaet'], team: 'Первая линия', name: 'Отвечает' });
  await t.user({ roles: ['sklad'], team: 'Склад', name: 'Кладовщик' });
  const [admin] = await sql<{ id: string }[]>`select id from roles where is_admin`;
  const readers = async () => { const list = (await page()).readers!; return [answers, blind, none, both, admin.id, top, front, back, quiet, under].map((id) => list.includes(id)); };
  assert.deepEqual(await readers(), [true, false, false, false, false, true, true, false, false, false], 'команда открывает переписку и тем, кто в командах под ней, а администратор не в счёт');
  // Раздел даёт другая роль того же человека, а руководитель видит и отданное командам под ним.
  const two = await t.user({ roles: ['dve_roli', 'otvechaet'], name: 'Двое в одном' });
  await sql`update teams set lead_id = ${two.id} where id = ${back}`;
  assert.deepEqual(await readers(), [true, false, false, true, false, true, true, true, false, true]);
  await sql`update users set status = 'dismissed' where id = ${two.id}`;
  assert.deepEqual(await readers(), [true, false, false, false, false, true, true, false, false, false], 'уволенный не считается');
});
