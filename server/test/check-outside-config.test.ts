// Документ настройки целиком: система, где заполнен каждый раздел, выгружается, ложится на пустую и выгружается снова такой же, а правка любого раздела возвращается ровно туда, откуда ушла.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { covered } from '../src/core/coverage.ts';
import { configParts, getPart } from '../src/modules/config/registry.ts';
import { agent, testApp, type AgentClient, type TestApp } from './agent-kit.ts';
import { AFTER, FULL, GROWTH } from './check-outside-full.ts';
import { buildCompany } from './check-outside-world.ts';

type Parts = Record<string, any>;
let t: TestApp;
let a: AgentClient;
let whole: { version: number; parts: Parts };
const exported = async (app: TestApp) => (await app.admin.post('/config/export', {})).body as typeof whole;
async function apply(app: TestApp, body: Record<string, unknown>): Promise<{ id: number; plan: any; back: any }> {
  const p = await app.admin.post('/config/plan', body);
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual(p.body.problems, [], JSON.stringify(p.body.problems));
  const r = await app.admin.post('/config/apply', { ...body, stamp: p.body.stamp });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { id: r.body.historyId, plan: r.body.plan, back: p.body };
}
/** Чем отличаются: первые несколько мест словами, а не простыня на два экрана. */
function unlike(x: unknown, y: unknown, path = ''): string[] {
  if (isDeepStrictEqual(x, y)) return [];
  const obj = (v: unknown): v is Parts => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (obj(x) && obj(y)) return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((k) => unlike(x[k], y[k], path ? `${path}.${k}` : k)).slice(0, 8);
  return [`${path}: ${JSON.stringify(x)?.slice(0, 200)} и ${JSON.stringify(y)?.slice(0, 200)}`];
}

before(async () => {
  t = await testApp({ empty: true });
  a = await agent(t, t.admin, { extras: ['personal', 'secrets'], full: { ask: [], trust: true, until: null } });
  await buildCompany(t, a, { people: false });
  await apply(t, { doc: FULL });
  const made = await a.ok('create_process', GROWTH);
  await a.ok('publish_process', { process: made.key, rev: made.rev });
  await apply(t, { doc: AFTER });
  whole = await exported(t);
});
after(() => t.close());

test('полный круг: выгрузили всё, залили на пустую систему, выгрузили снова, процессы работают', async () => {
  for (const p of configParts()) assert.ok(whole.parts[p.key] !== undefined, `раздела ${p.key} нет в выгрузке`);
  const empty = Object.entries(whole.parts).filter(([, v]) => typeof v === 'object' && !Object.keys(v).length).map(([k]) => k);
  assert.deepEqual(empty, [], 'в этих разделах проверять нечего: дополните check-outside-full.ts');
  const other = await testApp({ empty: true });
  try {
    const first = await apply(other, { doc: whole, publish: true });
    assert.ok(first.plan.warnings.some((w: any) => /добавьте секрет «rates_key»/.test(w.text)), 'о секрете, который надо вписать, сказано');
    assert.deepEqual(unlike(whole.parts, (await exported(other)).parts), []);
    const again = await other.admin.post('/config/plan', { doc: whole });
    assert.deepEqual([again.body.changes, again.body.problems], [[], []], 'повтор ничего не меняет');
    // Процесс из документа опубликован и запускается.
    const [p] = await other.sql<{ id: string; published: number | null }[]>`select id, published from processes where name = 'Новая заявка'`;
    assert.ok(p.published);
    const form = await other.admin.get(`/processes/${p.id}`);
    const fields = (form.body.def ?? form.body.draft).form as { id: string; type: string }[];
    const run = await other.admin.post(`/processes/${p.id}/start`, { data: Object.fromEntries(fields.map((f) => [f.id, f.type === 'phone' ? '+12025550123' : 'Проверка'])) });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    await other.settle();
    assert.equal((await other.sql`select 1 from tasks where request_id = ${run.body.requestId}`).length, 1);
    // Откат всего документа возвращает пустую систему.
    await apply(other, { undo: first.id });
    assert.equal((await other.sql`select 1 from bases where archived_at is null and name = 'Клиенты'`).length, 0);
  } finally {
    await other.close();
  }
});

/** По одной правке на раздел. Рядом лежит то, чего правка касаться не должна. */
const CHANGES: Parts = {
  brand: { name: 'Другое название' }, currencies: { USD: { digits: 3, symbol: 'U$' } }, workdays: { from: '10:00', holidays: ['2027-05-01'] }, teams: { prodazhi: { name: 'Отдел продаж' } }, kinds: { prodazhi: { name: 'Сделки', about: 'Описание' } },
  roles: { menedzher: { name: 'Продавец', color: 'red' } }, companyFields: { fields: [{ id: 'address', name: 'Юридический адрес', type: 'long' }] }, companies: { second: { name: 'Третья компания' } }, accounts: { kassa: { name: 'Касса в офисе' } },
  categories: { arenda: { name: 'Аренда офиса' } }, projects: { remont: { name: 'Ремонт склада' } }, rateSources: { birzha: { everyMinutes: 60, path: 'price' } }, rateSets: { opt: { markup: 3 } }, rateRules: { maxAgeHours: null, block: false },
  calculators: { dostavka: { name: 'Доставка', about: 'За город' } }, gradeLines: { prodazhi: { name: 'Продавцы' } }, grades: { midl: { color: 'gold', hourRate: 11 } }, bases: { klienty: { about: 'Кто у нас покупает', fields: { imya: { hint: 'Как обращаться', showWhen: { match: 'all', items: [{ id: 'x', field: 'nazvanie', op: 'filled' }] } }, summa: { name: 'Сумма', type: 'money', currency: 'USD' } } } },
  connections: { sklad: { about: 'Остатки и цены', tools: [] } }, ai: { model: 'model-2', limit: null }, mailboxes: { info: { hourly: 10, teams: [] } }, mail: { details: false }, channels: { nomer: { name: 'Общий номер', teams: [], firstDaily: 9 } }, telegramBots: { klient: { greeting: 'Добрый день!' } }, telegramGroups: { dezhurnye: { rules: [] } },
  telegram: { must: ['task'] }, replies: { privet: { text: 'Здравствуйте!' } }, learning: { off: [] }, deductions: { sbor: { percent: 4, monthLimit: null } }, payroll: { finalPay: 'separate', advance: { mode: 'off' } }, paySchemes: { pochasovaya: { hourRate: 20 } },
  knowledge: { pravila: { name: 'Порядок' } }, articles: { otpusk: { text: 'Новый текст статьи.' } }, papers: { schet: { title: 'Счёт на оплату' } }, reports: { prodazhi_mes: { name: 'Продажи' } }, sections: { otdel: { icon: 'house' } }, menu: { items: [{ kind: 'page', id: 'home', page: 'home' }] },
  webhooks: { sait: { url: 'https://example.com/other', bases: [] } }, inbox: { email: null }, processes: { novaya_zayavka: { name: 'Обращение' } }, rights: { menedzher: { caps: ['news'], bases: { klienty: { edit: 'own' } }, lead: { bonus: false } } }, server: { keep: { trash: 90 }, warn: { disk: null } },
  signin: { rules: { 'roles.menedzher': null }, rememberDays: 5 }, newFields: { crowd: 9, kinds: { email: { show: 'ask' } } }, cabinet: { fields: { '@photo': null } }, worktime: { shifts: false }, choices: { payrollSelf: false, bonusSelf: 'lead' }, company: { birthdays: true, keepMonths: null },
  oversight: { rules: { returns: 5, to: ['owners'] } }, watch: { processes: { 'processes.oplata_scheta': { hours: 'usual', tell: null } } }, commissionRules: { s_oplaty: { rate: 4, rates: [] } }, modules: { catalog: null, limits: { rate: 100 } }, portal: { on: false, title: 'Мои заказы' },
  promotionRules: { v_starshie: { waitDays: 10, match: 'all' } }, shiftKinds: { den: { rest: 30 } }, shiftNeeds: { dnem: { people: 5 } }, shiftRules: { minRest: 8, swaps: 'off' }, updates: { source: '' },
};
test('правка каждого раздела видна словами и возвращается ровно', async () => {
  const missing = configParts().map((p) => p.key).filter((k) => !(k in CHANGES) && k !== 'money');
  assert.deepEqual(missing, [], 'у нового раздела нет правки для проверки');
  let now = whole.parts;
  const wrong: string[] = [];
  const all = Object.entries(CHANGES);
  // По восемь разделов в документе: так же, как правят люди, и вшестеро быстрее, чем по одному.
  for (let i = 0; i < all.length; i += 8) {
    const parts = Object.fromEntries(all.slice(i, i + 8));
    const names = Object.keys(parts);
    const { plan, id } = await apply(t, { doc: { version: 1, parts } });
    for (const k of names) if (!plan.changes.some((c: any) => c.part === k && c.lines.length)) wrong.push(`${k}: правка не названа словами`);
    const next = (await exported(t)).parts;
    for (const k of names) if (isDeepStrictEqual(next[k], now[k])) wrong.push(`${k}: правка не применилась`);
    // Вместе с реквизитом уходят и его значения у компаний.
    const others = Object.keys(next).filter((k) => !names.includes(k) && k !== 'companies' && !isDeepStrictEqual(next[k], now[k]));
    if (others.length) wrong.push(`${names.join()}: заодно изменилось ${others.join()}`);
    const { items: [h] } = (await t.admin.get('/config/history?limit=1')).body;
    assert.equal(h.id, id);
    await apply(t, { undo: id });
    const restored = (await exported(t)).parts;
    wrong.push(...unlike(now, restored).map((x) => `откат не ровно: ${x}`));
    now = restored;
  }
  assert.deepEqual(wrong, []);
});

test('документ с ошибками: каждая названа вместе с адресом, а в системе ничего не изменилось', async () => {
  const says = async (parts: Parts, like: RegExp, remove?: string[]) => {
    const p = await t.admin.post('/config/plan', { doc: { version: 1, parts, ...(remove ? { remove } : {}) } });
    assert.match(JSON.stringify(p.body.problems ?? p.body), like);
    assert.equal(p.body.problems?.length > 0 || p.status !== 200, true, JSON.stringify(p.body));
  };
  await says({ accounts: { novyy: { name: 'Новый', kind: 'cash', currency: 'EUR', company: 'companies.net_takoy' } } }, /companies\.net_takoy/);
  await says({ commissionRules: { s_oplaty: { processes: ['processes.net_takogo'] } } }, /processes\.net_takogo/);
  await says({ signin: { rules: { menedzher: { second: false } } } }, /Ключ не подходит: Нужен адрес роли, например roles\.lead/);
  await says({ menu: { items: [{ kind: 'knopka', id: 'x' }] } }, /Подходит одно из значений: [^"]*base/);
  await says({ mailboxes: { info: { smtp: { port: 25 } } } }, /smtp\.host: Нужно передать/);
  await says({ projects: { novyy: { name: 'Ремонт офиса' } } }, /название «Ремонт офиса» уже занято, его ключ projects\.remont/);
  await says({ grades: { midl: { hourRate: 'много' } } }, /hourRate: .*число/);
  await says({ bases: { lidy: { fields: { status: { options: [{ id: 'a', label: 'Да' }, { id: 'a', label: 'Нет' }] } } } } }, /«Нет» тот же ключ, что у другого: a/);
  await says({}, /./, ['kinds.prodazhi']);
  assert.deepEqual(unlike(whole.parts, (await exported(t)).parts), []);
});

test('свойство чужого типа не принимается молча: план говорит, что оно не подействует', async () => {
  const notes = async (fields: Parts) => (await t.admin.post('/config/plan', { doc: { version: 1, parts: { bases: { klienty: { fields } } } } })).body.warnings.map((w: any) => w.text).filter((x: string) => x.includes('не действует'));
  const [made, ...rest] = await notes({ zametka_dlya: { name: 'Заметка', type: 'number', currency: 'USD', mask: 2, options: [{ id: 'da', label: 'Да' }] } });
  assert.match(made, /«Заметка»: у типа «.+» не действует и не сохранится .*currency/);
  assert.match(made, /options/);
  assert.match(made, /mask/);
  assert.deepEqual(rest, []);
  // Выгрузка самой системы таких замечаний не вызывает.
  const { warnings } = (await t.admin.post('/config/plan', { doc: { version: 1, parts: { bases: whole.parts.bases } } })).body;
  assert.deepEqual(warnings, []);
});

test('человек поправил то же место, пока смотрели план: чужая правка не затирается молча', async () => {
  const doc = { doc: { version: 1, parts: { teams: { prodazhi: { name: 'Имя из файла' } } } } };
  const plan = (await t.admin.post('/config/plan', doc)).body;
  const team = await t.id('teams', 'Продажи');
  assert.equal((await t.admin.patch(`/teams/${team}`, { name: 'Имя от человека' })).status, 200);
  const late = await t.admin.post('/config/apply', { ...doc, stamp: plan.stamp });
  assert.equal(late.status, 409, JSON.stringify(late.body));
  const done = await apply(t, doc);
  // Человек правит ещё раз, потом откатывают документ: об этом предупреждают до нажатия.
  assert.equal((await t.admin.patch(`/teams/${team}`, { name: 'Третье имя' })).status, 200);
  const back = (await t.admin.post('/config/plan', { undo: done.id })).body;
  assert.match(JSON.stringify(back.warnings), /были новые правки в том же месте/);
  await apply(t, { undo: done.id });
  assert.equal((await t.sql`select name from teams where id = ${team}`)[0].name, 'Имя от человека');
});

test('правка с любого экрана настройки попадает в историю', () => {
  const lost = covered().flatMap(([route, c]) => {
    if (!('part' in c)) return [];
    const path = route.split(' ')[1];
    const seen = [c.part].flat().some((k) => getPart(k)?.watch?.some((w) => path === w || path.startsWith(`${w}/`)));
    return seen ? [] : [`${route}: раздел ${[c.part].flat().join()} за ним не следит`];
  });
  assert.deepEqual(lost, []);
});
