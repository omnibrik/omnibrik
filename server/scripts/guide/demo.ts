// Выдуманная мастерская для снимков гайда. Ставится готовый шаблон «Мастерская и прокат» из поставки, а всё, что в ней есть,
// сделано настоящими действиями людей через те же запросы, что шлёт сайт. Мимо сервера меняются только даты: два месяца не ждать же.
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '@crm/shared/i18n';
import { workshop } from '../../src/modules/config/templates/craft.ts';
import { toDoc } from '../../src/modules/config/templates/kit.ts';
import { PASSWORD, VERSION_NOW, ZONE, type Person, type Stand } from './stand.ts';
import type { Key, Words } from './words.ts';

export interface Shop {
  words: Words;
  /** Временный пароль первого администратора. */
  given: string;
  admin: Person;
  people: Record<Key, Person>;
  /** Название из шаблона → номер: роли, команды, базы, процессы, счета. Название пишется по-русски, находится на языке копии. */
  id: (kind: string, name: string) => string;
  /** Поле базы по названию. */
  field: (base: string, name: string) => string;
  /** Номера строк базы по порядку. */
  rows: (base: string) => Promise<string[]>;
  /** Заявки, которые показывает гайд: ждёт мастера, согласия клиента, оплаты. */
  requests: Record<string, string>;
  /** Показать, что вышла новая версия, или снова забыть о ней: на остальных снимках в меню стояло бы «Обновить». */
  release: (on: boolean) => Promise<void>;
}
type Json = any;

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (n: number, from = new Date()): string => iso(new Date(from.getTime() - n * DAY));
/** Одинаковые данные при каждом запуске: снимки не должны меняться сами. */
function dice(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x % n;
  };
}
/** Выполняет дела по несколько сразу: два месяца работы наполняются за полминуты. */
async function several<T, R>(list: T[], n: number, act: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await act(list[i], i);
    }
  }));
  return out;
}

/** Ставит готовый набор и заводит людей. */
export async function openShop(s: Stand, admin: Person, words: Words): Promise<Shop> {
  const doc = toDoc(workshop) as Json;
  await admin.put('/settings', { workdays: { ...(await admin.get('/settings')).workdays, timezone: ZONE } });
  await admin.put('/config/setup', { fresh: false, done: ['brand', 'currency', 'template', 'people'], skipped: [] });
  await admin.put('/finance/main', { currency: 'USD' });
  const plan = await admin.post('/config/plan', { doc, publish: true });
  await admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp });

  const teams = { shop: (await admin.post('/teams', { name: words.teams.shop })).id, rent: (await admin.post('/teams', { name: words.teams.rent })).id };
  const names = await admin.get('/directory');
  const role = (name: string) => (names.roles as Json[]).find((r) => r.name === tr(name))!.id as string;
  const staff: [Key, string, keyof typeof teams][] = [['vera', 'Управляющий мастерской', 'shop'], ['igor', 'Мастер', 'shop'], ['mark', 'Мастер', 'shop'], ['lina', 'Приёмщик', 'shop'], ['dan', 'Приёмщик', 'rent']];
  for (const [key, name, team] of staff) {
    const made = await admin.post('/users', { name: words.people[key], login: key, roleIds: [role(name)], teamId: teams[team] });
    await s.person(key).enter(made.password);
  }
  const x = await readShop(s, admin, words);
  for (const id of Object.values(teams)) await admin.patch(`/teams/${id}`, { leadId: x.people.vera.id });
  return x;
}
/** Уже открытая мастерская: люди входят своими паролями, номера берутся по названиям. */
export async function readShop(s: Stand, admin: Person, words: Words): Promise<Shop> {
  const names = await admin.get('/directory');
  const list = async (path: string): Promise<Json[]> => { const r = await admin.get(path); return Array.isArray(r) ? r : r.items ?? Object.values(r).find(Array.isArray) ?? []; };
  const lists: Record<string, Json[]> = { ...names, accounts: await list('/finance/accounts'), categories: await list('/finance/categories'), sections: await list('/sections'), reports: await list('/reports'), papers: await list('/papers') };
  const id = (kind: string, name: string): string => {
    const x = (lists[kind] ?? []).find((r) => r.name === tr(name) || r.name === name);
    if (!x) throw new Error(`Нет «${tr(name)}» среди ${kind}: ${(lists[kind] ?? []).map((r) => r.name).join(', ')}`);
    return x.id;
  };
  const fields: Record<string, Record<string, string>> = {};
  for (const b of names.bases) fields[b.name] = Object.fromEntries((await admin.get(`/bases/${b.id}`)).fields.map((f: Json) => [f.name, f.id]));
  const field = (base: string, name: string): string => {
    const x = fields[tr(base)]?.[tr(name)];
    if (!x) throw new Error(`В базе «${tr(base)}» нет поля «${tr(name)}»: ${Object.keys(fields[tr(base)] ?? {}).join(', ')}`);
    return x;
  };
  const people = {} as Shop['people'];
  for (const key of ['vera', 'igor', 'mark', 'lina', 'dan'] as const) people[key] = await s.person(key).enter(PASSWORD);
  const rows = async (base: string): Promise<string[]> => (await s.sql<{ id: string }[]>`select id from rows where base_id = ${id('bases', base)} and deleted_at is null order by no`).map((r) => r.id);
  return { words, given: s.given, admin, people, id, field, rows, requests: {}, release: (on) => showRelease(s, words, on) };
}

const formOf = async (x: Shop, process: string): Promise<(name: string) => string> => {
  const def = (await x.admin.get(`/processes/${x.id('processes', process)}`)).def;
  return (name) => (def.form as Json[]).find((f) => f.name === tr(name))!.id;
};
/** Ждёт следующую задачу заявки: счёт собирается отдельно, и она появляется не сразу. */
async function nextTask(x: Shop, request: string): Promise<Json> {
  for (let n = 0; n < 150; n++) {
    const now = (await x.admin.get(`/requests/${request}`)).now[0];
    if (now?.taskId) return now;
    await sleep(100);
  }
  throw new Error(`Заявка ${request} остановилась: ${JSON.stringify((await x.admin.get(`/requests/${request}`)).now)}`);
}
async function finish(x: Shop, request: string, who: Person, data: Record<string, unknown> = {}): Promise<void> {
  const { taskId } = await nextTask(x, request);
  const task = await who.get(`/tasks/${taskId}`);
  if (!task.assigneeId) await who.post(`/tasks/${taskId}/take`);
  await who.post(`/tasks/${taskId}/complete`, { data: Object.fromEntries(Object.entries(data).map(([name, v]) => [(task.form as Json[]).find((f) => f.name === tr(name))!.id, v])) });
}

/** До какого места дошёл ремонт. no: клиент отказался. */
export type Stage = 'look' | 'ask' | 'fix' | 'pay' | 'done' | 'no';
/** Приёмщица принимает велосипед. */
export async function bring(x: Shop, client: string, i: number): Promise<string> {
  const f = await formOf(x, 'Ремонт');
  return (await x.people.lina.post(`/processes/${x.id('processes', 'Ремонт')}/start`, { data: { [f('Клиент')]: client, [f('Что сломалось')]: x.words.repairs[i % x.words.repairs.length][0] } })).requestId;
}
export async function repair(s: Stand, x: Shop, request: string, i: number, stage: Stage): Promise<string> {
  const { people, words } = x;
  const [, todo, price] = words.repairs[i % words.repairs.length];
  const master = i % 3 === 2 ? people.mark : people.igor;
  if (stage === 'look') return request;
  await finish(x, request, master, { 'Цена ремонта': price * 100, 'Что нужно сделать': todo });
  if (stage === 'ask') return request;
  await s.outside(i, `/x/${String((await nextTask(x, request)).link).split('/').at(-1)}`, stage === 'no' ? { ok: false, comment: words.refusals[i % words.refusals.length] } : { ok: true });
  if (stage === 'fix' || stage === 'no') return request;
  await finish(x, request, master);
  if (stage === 'pay') return request;
  await finish(x, request, people.lina);
  return request;
}
/** Прокат: выдали, а если back, то и приняли назад. */
async function rent(x: Shop, client: string, bike: string, days: number, back: boolean): Promise<string> {
  const { dan } = x.people;
  const f = await formOf(x, 'Прокат');
  const { requestId } = await dan.post(`/processes/${x.id('processes', 'Прокат')}/start`, { data: { [f('Клиент')]: client, [f('Велосипед')]: bike, [f('На сколько дней')]: days } });
  await finish(x, requestId, dan, { 'Залог': 5000 });
  if (back) await finish(x, requestId, dan, { 'Состояние': 'good' });
  return requestId;
}

/** Как заявка жила на самом деле: началась столько дней назад в этот час и заняла столько часов. */
interface Life { id: string; daysAgo: number; at: number; hours: number }
/**
 * Заявки пройдены за секунды, а в жизни на них уходят часы. Все даты заявки, её задач, строк и денег растягиваются
 * от её начала и вместе уходят назад. У незаконченной заявки сроки остаются такими же далёкими, как были.
 */
async function spread(s: Stand, list: Life[]): Promise<void> {
  const { sql } = s;
  const columns = await sql<{ table: string; column: string; kind: string }[]>`
    select c.table_name as table, c.column_name as column, c.data_type as kind from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and (c.data_type like 'timestamp%' or c.data_type = 'date') and (c.table_name = 'requests' or exists (select 1 from information_schema.columns x where x.table_name = c.table_name and x.column_name = 'request_id'))`;
  const tables = Map.groupBy([...columns], (c) => c.table);
  await sql.unsafe('set session_replication_role = replica');
  for (const r of list) {
    const [q] = await sql<{ from: Date; end: Date }[]>`select created_at as from, coalesce(finished_at, now()) as end from requests where id = ${r.id}`;
    const [{ start }] = await sql<{ start: Date }[]>`select ((now() at time zone ${ZONE})::date - ${r.daysAgo}::int + make_interval(mins => ${Math.round(r.at * 60)})) at time zone ${ZONE} as start`;
    const from = `'${q.from.toISOString()}'::timestamptz`;
    const end = `'${q.end.toISOString()}'::timestamptz`;
    const to = `'${start.toISOString()}'::timestamptz`;
    const k = (r.hours * 3_600_000) / Math.max(1, q.end.getTime() - q.from.getTime());
    // Что было до конца заявки, растягивается, а сроки впереди сдвигаются целиком.
    const moved = (c: string) => `case when ${c} <= ${end} then ${to} + (${c} - ${from}) * ${k} else ${to} + (${c} - ${from}) end`;
    for (const [table, own] of tables) {
      const set = own.map((c) => (c.kind === 'date' ? `${c.column} = ${c.column} - ${r.daysAgo}` : `${c.column} = ${moved(c.column)}`)).join(', ');
      await sql.unsafe(`update ${table} set ${set} where ${table === 'requests' ? 'id' : 'request_id'} = '${r.id}'`);
    }
  }
  // Растянутая работа выходит за сроки, которых в жизни не было бы: опозданий оставляем немного.
  await sql`update tasks t set due_at = t.done_at + interval '70 minutes' from requests r where r.id = t.request_id and r.finished_at is not null and t.done_at > t.due_at and r.no % 9 <> 4`;
  await sql.unsafe('set session_replication_role = origin');
}

/** Строки баз: клиенты и велосипеды. */
export async function fillBases(x: Shop): Promise<{ clients: string[]; bikes: string[] }> {
  const { words, field, id } = x;
  const clients: string[] = [];
  for (const [i, name] of words.clients.entries()) {
    const data = { [field('Клиенты', 'Имя')]: name, [field('Клиенты', 'Телефон')]: `+1 202 555 0${String(100 + i * 7).slice(-3)}`, [field('Клиенты', 'Почта')]: `client${i + 1}@example.com` };
    clients.push((await x.people.lina.post(`/bases/${id('bases', 'Клиенты')}/rows`, { data })).row.id);
  }
  const bikes: string[] = [];
  for (const [i, [name, price]] of words.bikes.entries()) {
    const data = { [field('Велосипеды', 'Название')]: name, [field('Велосипеды', 'Инвентарный номер')]: `B-${101 + i}`, [field('Велосипеды', 'Цена за день')]: price * 100 };
    bikes.push((await x.people.dan.post(`/bases/${id('bases', 'Велосипеды')}/rows`, { data })).row.id);
  }
  return { clients, bikes };
}

/** Два месяца ремонтов и проката, а сверху то, что идёт сейчас. */
export async function fillWork(s: Stand, x: Shop, { clients, bikes }: { clients: string[]; bikes: string[] }): Promise<void> {
  const roll = dice(5);
  // Номера заявок идут по порядку, поэтому приняты они по одной, а чинят несколько сразу. Первые уйдут в прошлый месяц.
  const before = 22;
  const taken: string[] = [];
  for (let i = 0; i < before + 34; i++) taken.push(await bring(x, clients[(i * 5) % clients.length], i));
  // Один велосипед дважды сразу не выдать, поэтому у каждого своя очередь.
  const [fixed, given] = await Promise.all([
    several(taken, 8, async (request, i): Promise<Life> => ({ id: await repair(s, x, request, i, i % 11 === 7 ? 'no' : 'done'), daysAgo: i < before ? 58 - i : 28 - Math.floor(((i - before) * 26) / 34), at: 9 + (i % 5) * 0.7, hours: i % 4 === 1 ? 26 + (i % 3) : 3 + (i % 5) })),
    Promise.all([0, 1, 2, 3, 4].map(async (n) => {
      const out: Life[] = [];
      for (let i = n; i < 16; i += 5) out.push({ id: await rent(x, clients[(i * 3 + 1) % clients.length], bikes[n], 1 + (i % 3), true), daysAgo: 40 - i * 2, at: 10 + roll(5), hours: 24 * (1 + (i % 3)) - 1 });
      return out;
    })),
  ]);
  const now: [string, Stage, number, number][] = [['fix', 'fix', 0, 9.2], ['ask', 'ask', 0, 9.8], ['look', 'look', 0, 10.4], ['pay', 'pay', 1, 14.5], ['late', 'look', 2, 11], ['fix2', 'fix', 1, 10], ['fix3', 'fix', 3, 16]];
  for (const [i, [name]] of now.entries()) x.requests[name] = await bring(x, clients[i], 36 + i);
  const live = await several(now, 4, async ([name, stage, daysAgo, at], i): Promise<Life> => ({ id: await repair(s, x, x.requests[name], 36 + i, stage), daysAgo, at, hours: 1.4 + i * 0.3 }));
  live.push({ id: await rent(x, clients[3], bikes[5], 2, false), daysAgo: 1, at: 12, hours: 0.2 }, { id: await rent(x, clients[8], bikes[7], 1, false), daysAgo: 0, at: 9.5, hours: 0.2 });
  await spread(s, [...fixed, ...given.flat(), ...live]);
  // В какой бы час ни снимали, у мастера есть задача на сегодня и просроченная, а присмотру есть что показать.
  const due = (name: string, at: string) => s.sql.unsafe(`update tasks set due_at = ${at} where status = 'open' and request_id = '${x.requests[name]}'`);
  const today = `(now() at time zone '${ZONE}')::date`;
  await due('fix', `greatest((${today} + time '18:00') at time zone '${ZONE}', now() + interval '40 minutes')`);
  for (const name of ['fix3', 'late']) await due(name, `(${today} - 1 + time '17:00') at time zone '${ZONE}'`);
}

/** Будто бы вышла следующая версия: настоящий список выпусков система берёт на GitHub и проверяет подпись, а здесь его нет. */
async function showRelease(s: Stand, words: Words, on: boolean): Promise<void> {
  const date = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10);
  const [a, b] = VERSION_NOW.split('.').map(Number);
  const version = `${a}.${b + 1}.0`;
  const release = { version, date, from: '1.0.0', platform: `${process.platform}-${process.arch}`, file: `crm-${version}.tar`, bytes: 48_300_000, sha256: '0'.repeat(64) };
  const known = { checkedAt: new Date().toISOString(), error: null, told: version, feed: on ? { product: 'crm', releases: [release], news: { [s.lang]: [{ version, date, ...words.release }] } } : null };
  await s.sql`insert into settings (key, value) values ('system_known', ${s.sql.json(known as never)}) on conflict (key) do update set value = excluded.value`;
}

/** Всё остальное, чем живёт компания: деньги, смены, новости, переписка, статьи, ставки, ведомость, учёт времени. */
export async function fillLife(s: Stand, x: Shop): Promise<void> {
  const { admin, people, words, id, field } = x;
  const { vera, igor } = people;
  const month = day(0).slice(0, 7);

  const [bank, cash] = [id('accounts', 'Основной'), id('accounts', 'Касса мастерской')];
  await admin.patch(`/finance/accounts/${bank}`, { opening: '4200' });
  await admin.patch(`/finance/accounts/${cash}`, { opening: '350' });
  for (const [name, plan, spent] of words.costs) {
    const categoryId = (await admin.post('/finance/categories', { name, kind: 'expense' })).id;
    await admin.put('/finance/budget', { month, categoryId, amount: String(plan) });
    for (const [ago, amount, comment] of spent) await admin.post('/finance/operations', { kind: 'expense', date: day(ago), accountId: bank, amount: String(amount), categoryId, comment });
  }
  for (const [name, amount] of [['Ремонт', '3500'], ['Прокат', '400']]) await admin.put('/finance/budget', { month, categoryId: id('categories', name), amount });
  await admin.post('/finance/operations', { kind: 'transfer', date: day(5), accountId: cash, toAccountId: bank, amount: '900', comment: '' });

  // Смены: прошлая, эта и следующая неделя, а сверху две, которые ещё не показали людям.
  const monday = new Date(Date.now() - ((new Date().getUTCDay() + 6) % 7) * DAY);
  const early = await admin.post('/shifts/kinds', { name: words.shifts.day, color: 'blue', from: '10:00', to: '18:00', rest: 60 });
  const late = await admin.post('/shifts/kinds', { name: words.shifts.evening, color: 'violet', from: '13:00', to: '21:00', rest: 60 });
  const [shop, rentals] = [id('teams', words.teams.shop), id('teams', words.teams.rent)];
  const [master, desk, manager] = [id('roles', 'Мастер'), id('roles', 'Приёмщик'), id('roles', 'Управляющий мастерской')];
  const plan: [Person, string, string, Json, number[]][] = [[igor, master, shop, early, [0, 1, 2, 3, 4]], [people.mark, master, shop, late, [1, 2, 3, 4, 5]], [people.lina, desk, shop, early, [0, 1, 2, 3, 4]], [people.dan, desk, rentals, early, [2, 3, 4, 5, 6]], [vera, manager, shop, early, [0, 2, 4]]];
  const shift = (who: Person, roleId: string, teamId: string, k: Json, d: number) => ({ userId: who.id, teamId, roleId, kindId: k.id, day: day(-d, monday), from: k.from, to: k.to, rest: k.rest, note: '' });
  await admin.post('/shifts/edit', { add: [-7, 0, 7].flatMap((week) => plan.flatMap(([who, role, team, k, days]) => days.map((d) => shift(who, role, team, k, week + d)))) });
  await admin.post('/shifts/publish', { from: day(7, monday), to: day(-13, monday) });
  await vera.post('/shifts/edit', { add: [5, 6].map((d) => shift(igor, master, shop, late, d)) });

  for (const n of [...words.news].reverse()) await vera.post('/news', { title: n.title, text: n.text, audience: { everyone: true, roles: [], teams: [] }, pinned: !!n.pinned, must: !!n.must, when: 'now' });
  const chat = ((await vera.get('/chats')) as Json[]).find((c) => c.name === words.teams.shop)!;
  for (const [who, text] of words.chat) await people[who].post(`/talk/chats/${chat.id}`, { text });
  for (const [who, text] of words.talk) await people[who].post(`/talk/requests/${x.requests.fix}`, { text });
  for (const k of words.knowledge) {
    const section = await admin.post('/knowledge/sections', { name: k.section, readers: { everyone: true, roles: [], teams: [] } });
    for (const [title, text] of k.articles) {
      const { id: article } = await admin.post('/knowledge/articles', { sectionId: section.id, title, text });
      const a = await admin.get(`/knowledge/articles/${article}`);
      await admin.post(`/knowledge/articles/${article}/publish`, { rev: a.draft?.rev ?? a.rev ?? a.draftRev ?? 1 });
    }
  }

  // Записи на осмотр
  const visits = id('bases', 'Записи на осмотр');
  for (const [name, inDays, hour] of words.visits) await admin.post(`/bases/${visits}/rows`, { data: { [field('Записи на осмотр', 'Имя')]: name, [field('Записи на осмотр', 'Телефон')]: '+1 202 555 0190', [field('Записи на осмотр', 'Время')]: `${day(-inDays)}T${String(hour + 5).padStart(2, '0')}:00:00.000Z` } });

  // Карточки и ставки: по ним собирается ведомость
  const rates: [Key, number][] = [['vera', 700], ['igor', 450], ['mark', 420], ['lina', 400], ['dan', 360]];
  for (const [n, [key, amount]] of rates.entries()) {
    const card = (await admin.post(`/users/${people[key].id}/card`)).id;
    const seen = await admin.get(`/rows/${card}`);
    const data = { 'Ставка в месяц': amount * 100, 'Ставка действует с': day(400), 'Дата приёма': day(400), 'Должность': words.jobs[key], 'Телефон': `+1 202 555 01${70 + n}` };
    await admin.patch(`/rows/${card}`, { version: (seen.row ?? seen).version, data: Object.fromEntries(Object.entries(data).map(([name, v]) => [field('Сотрудники', name), v])) });
  }
  const last = day(new Date().getUTCDate() + 1).slice(0, 7);
  for (const m of [last, month]) await admin.post('/finance/payrolls', { month: m });


  // Учёт времени включён, и за прошлые дни уже есть минуты работы. Свои минуты сайт присылает сам, а прошлое иначе не показать.
  await admin.put('/settings/time', { ...(await admin.get('/settings/time')).settings, activity: true });
  const roll = dice(11);
  for (const [n, who] of [vera, igor, people.mark, people.lina, people.dan].entries()) for (let ago = 28; ago > 0; ago--) {
    const date = day(ago);
    if ((new Date(date).getUTCDay() + n) % 7 < 2) continue;
    const from = 540 + roll(25);
    const to = 1050 + roll(40);
    const marks = Array.from({ length: 1500 }, (_, m) => (m >= from && m < to && !(m > 780 && m < 835) && roll(10) < 8 ? '1' : '0')).join('');
    await s.sql`insert into work_days (user_id, day, starts_at, marks) values (${who.id}, ${date}, ${date}::timestamp at time zone ${ZONE}, ${marks}::bit(1500)) on conflict do nothing`;
  }
  // Вышла новая версия: на странице обновлений есть что показать.
  await s.sql`insert into settings (key, value) values ('system_known', ${s.sql.json({ checkedAt: new Date().toISOString(), error: null, feed: null } as never)}) on conflict (key) do nothing`;
}
