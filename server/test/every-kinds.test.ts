// Каждый вид из кода: шаги, поля, блоки разделов, источники отчётов, вопросы «Правил», события веб-хуков, системные действия, разделы документа настройки, операции и инструменты агента.
// Списки берутся из самого кода: новый вид без проверки роняет первый тест, а странные данные остальные тесты дают ему сами.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { CHOICE_IDS, CHOICES, choiceDef, wrongChoice, type ChoiceId } from '@crm/shared/choices';
import { FIELD_TYPES, OPS, type FieldType } from '@crm/shared/fields';
import { EXTRA_IDS, HOOK_EVENT_IDS, noRights } from '@crm/shared/operations';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { KIND_NAME, makeStep } from '@crm/shared/steps';
import { routes, type Shot } from './every-read.ts';
import { jsonOf, ODD, rangeOf, sample, shooter, spoil, typed, worldOf, type Answer, type Range, type Shooter, type World } from './every-kit.ts';
import type { TestApp } from './helpers.ts';

const seed = Number(process.env.CRM_SEED) || Math.floor(Math.random() * 1e9);
/** Во сколько раз больше испорченных запросов на каждый вид. */
const times = Math.max(1, Math.round((Number(process.env.CRM_FUZZ) || 0) / 60));
delete process.env.CRM_FUZZ;
const { testApp } = await import('./helpers.ts');
const { listActions } = await import('../src/core/actions.ts');
const { listOperations, listScopes } = await import('../src/core/operations.ts');
const { TOOLS } = await import('../src/modules/agent/server.ts');
const { configParts } = await import('../src/modules/config/registry.ts');
const { blockSchema, blockTypes } = await import('../src/modules/views/blocks.ts');

let t: TestApp;
let w: World;
let range: Range;
let boss: Shooter;
/** С этим человеком шаги делают что угодно, вплоть до увольнения. */
let spare: string;
before(async () => {
  console.log(`Зерно ${seed}. Повторить: CRM_SEED=${seed} node --test server/test/every-kinds.test.ts`);
  t = await testApp();
  w = await worldOf(t, seed);
  range = await rangeOf(w);
  boss = await shooter(t, range, ['admin']);
  spare = (await t.user({ roles: ['junior'], name: 'Запасной' })).id;
  await t.admin.put('/finance/main', { currency: 'EUR' });
  await range.writes();
});
after(async () => {
  range?.stop();
  await t.close();
});
/** Один выстрел по адресу. Приговор выносит range: поломка, долгий ответ, непонятная причина, след после отказа. */
async function hit(method: string, route: string, url: string, body: unknown, how: string, headers?: Record<string, string>): Promise<Answer | null> {
  const s: Shot = { route: `${method} /api${route}`, method, url: `/api${url}`, headers: headers ?? { cookie: boss.cookie, 'x-crm': '1' }, ...(body === undefined ? {} : { body }) };
  const a = await range.shoot(s, how);
  if (!a || a.status === 401 || a.status === 403) await boss.check();
  return a;
}
/** Часть странных значений, каждый раз другая. В длинном прогоне все. */
const some = (n: number) => (times > 1 ? ODD : Array.from({ length: n }, () => w.r.of(ODD)));
const made = (a: Answer | null) => (a && a.status < 300 ? JSON.parse(a.text) : null);
const clean = async (what: string) => {
  await range.settle();
  await t.sql`delete from hits`;
  assert.equal(range.report(), '', what);
};

// ——— Полный список ———

test('каждый вид назван хотя бы в одной проверке', async (c) => {
  const text = readdirSync(import.meta.dirname).filter((x) => x.endsWith('.ts') && x !== 'every-kinds.test.ts').map((x) => readFileSync(resolve(import.meta.dirname, x), 'utf8')).join('\n');
  const has = (id: string) => new RegExp(`['"\`]${id.replaceAll('.', '\\.')}['"\`]`).test(text);
  const key = (id: string) => has(id) || new RegExp(`\\b${id}:|/choices/${id}\\b`).test(text);
  const sources = [...new Set(JSON.parse((await t.app.inject({ url: '/api/reports/sources', headers: { cookie: t.admin.cookie } })).body).map((x: { source: string }) => x.source))] as string[];
  const lists: Record<string, [string[], (id: string) => boolean]> = {
    'Адреса сервера': [[...routes.keys()].filter((r) => r.includes(' /api/')), () => true],
    'Операции API и агента': [listOperations().map((x) => x.id), has],
    'Инструменты агента': [TOOLS.map((x) => x.name), has],
    'Разделы документа настройки': [configParts().map((x) => x.key), key],
    'Виды шагов': [Object.keys(KIND_NAME), has],
    'Типы полей': [Object.keys(FIELD_TYPES), has],
    'Блоки разделов': [blockTypes().map((x) => x.kind), has],
    'Источники отчётов': [sources, has],
    'Вопросы «Правил»': [CHOICE_IDS, key],
    'События веб-хуков': [HOOK_EVENT_IDS, has],
    'Системные действия': [listActions().map((x) => x.id), has],
  };
  for (const [name, [ids]] of Object.entries(lists)) {
    assert.ok(ids.length, name);
    c.diagnostic(`${name}: ${ids.length}`);
  }
  const lost = Object.entries(lists).flatMap(([name, [ids, by]]) => ids.filter((x) => !by(x)).map((x) => `${name}: ${x}`));
  assert.deepEqual(lost, [], `Этого нет ни в одной проверке. Напишите её в server/test:\n${lost.join('\n')}`);
});

// ——— Правила ———

test('каждый вопрос «Правил»: любой свой ответ сохраняется, чужой отклоняется, без прав закрыт', async () => {
  const someone = await shooter(t, range, ['junior']);
  for (const id of CHOICE_IDS as ChoiceId[]) {
    const d = choiceDef(id);
    const good: unknown[] = d.kind === 'yes' ? [true, false] : d.kind === 'one' ? Object.keys(d.options) : d.kind === 'number' ? [d.min, d.max, ...(d.none ? [null] : [])] : d.kind === 'country' ? ['GB', null] : [{ from: '22:00', to: '07:00' }];
    const url = `/choices/${id}`;
    for (const value of [...good, d.usual]) {
      const a = await hit('PUT', '/choices/:id', url, { value }, 'свой ответ');
      assert.equal(a?.status, 200, `${id} ${JSON.stringify(value)}: ${a?.text}`);
      assert.deepEqual((JSON.parse((await t.app.inject({ url: '/api/choices', headers: { cookie: t.admin.cookie } })).body).values as Record<string, unknown>)[id], value, id);
    }
    for (const [how, make] of some(7)) {
      const value = make(w, d.usual);
      if (wrongChoice(id, value) === null) continue;
      const a = await hit('PUT', '/choices/:id', url, { value }, `${id}: ${how}`);
      assert.equal(a?.status, 400, `${id}: ${how}: ${a?.status}`);
    }
    const no = await range.shoot({ route: 'PUT /api/choices/:id', method: 'PUT', url: `/api${url}`, headers: { cookie: someone.cookie, 'x-crm': '1' }, body: { value: good[0] } }, 'без прав');
    assert.ok(no && [403, 429].includes(no.status), `${id} без прав: ${no?.status}`);
  }
  assert.deepEqual((await t.sql`select value from settings where key = 'choices'`)[0]?.value ?? {}, {}, 'обычные ответы не хранятся, отказы ничего не оставили');
  assert.ok(Object.keys(CHOICES).length === CHOICE_IDS.length);
  await clean('правила');
});

// ——— Поля ———

/** Как завести поле каждого типа. */
async function fieldOf(type: FieldType, base: string, other: { base: string; field: string }): Promise<object> {
  const own = JSON.parse((await t.app.inject({ url: `/api/bases/${base}`, headers: { cookie: t.admin.cookie } })).body).fields as { id: string; type: string }[];
  const extra: Partial<Record<FieldType, object>> = {
    list: { options: [{ id: 'one', label: 'Один' }, { id: 'two', label: 'Два' }] }, multi: { options: [{ id: 'one', label: 'Один' }, { id: 'two', label: 'Два' }] }, money: { currency: 'EUR' }, link: { linkBaseId: other.base },
    formula: { expr: '1 + 1', resultType: 'number' }, rollup: { via: own.find((f) => f.type === 'link')?.id, op: 'count', of: null }, lookup: { via: own.find((f) => f.type === 'link')?.id, of: other.field },
  };
  return { name: `Field ${type}`, type, ...extra[type] };
}
test('каждый тип поля: странное значение в строке, в поиске, в подсчёте и при смене типа', async (c) => {
  const other = made(await hit('POST', '/bases', '/bases', { name: 'Другая' }, 'база'))!.id as string;
  const [title] = (await t.admin.get(`/bases/${other}`)).body.fields;
  await t.admin.post(`/bases/${other}/rows`, { data: { [title.id]: 'Чужая строка' } });
  const base = made(await hit('POST', '/bases', '/bases', { name: 'Все поля' }, 'база'))!.id as string;
  const ids: Partial<Record<FieldType, string>> = {};
  for (const type of [...(Object.keys(FIELD_TYPES) as FieldType[])].sort((a, b) => Number(['rollup', 'lookup', 'formula'].includes(a)) - Number(['rollup', 'lookup', 'formula'].includes(b)))) {
    const r = await t.admin.post(`/bases/${base}/fields`, await fieldOf(type, base, { base: other, field: title.id }));
    assert.equal(r.status, 200, `поле ${type}: ${JSON.stringify(r.body)}`);
    ids[type] = r.body.id;
  }
  let [kept, refused] = [0, 0];
  const name = (await t.admin.get(`/bases/${base}`)).body.fields[0].id as string;
  const row = (await t.admin.post(`/bases/${base}/rows`, { data: { [name]: 'Строка' } })).body.row.id as string;
  await range.writes();
  for (const [type, id] of Object.entries(ids)) for (const [how, make] of ODD) {
    const value = make(w, 'слово');
    const a = await hit('POST', '/bases/:id/rows', `/bases/${base}/rows`, { data: { [name]: 'Ещё', [id]: value } }, `${type}: ${how}`);
    if (a && a.status < 300) kept++;
    else refused++;
    const [{ version }] = await t.sql`select version from rows where id = ${row}`;
    await hit('PATCH', '/rows/:id', `/rows/${row}`, { data: { [id]: value }, version }, `${type}: ${how}`);
  }
  c.diagnostic(`значений принято ${kept}, отклонено ${refused}`);
  // Всё принятое обязано читаться: список, поиск, условие, порядок, итоги, выгрузка.
  for (const [type, id] of Object.entries(ids)) {
    for (const dir of ['asc', 'desc']) await hit('POST', '/bases/:id/query', `/bases/${base}/query`, { sort: [{ field: id, dir }], limit: 500 }, `${type}: порядок`);
    for (const op of Object.keys(OPS)) for (const [how, make] of some(6)) await hit('POST', '/bases/:id/query', `/bases/${base}/query`, { filter: { match: 'all', items: [{ field: id, op, value: make(w, 'слово') }] } }, `${type} ${op}: ${how}`);
    for (const fn of ['count', 'sum', 'avg', 'min', 'max']) await hit('POST', '/bases/:id/totals', `/bases/${base}/totals`, { fields: [id], fns: { [id]: fn } }, `${type}: ${fn}`);
  }
  for (const [how, make] of ODD) {
    const q = make(w, '');
    if (typeof q === 'string' && q.length < 300) await hit('POST', '/bases/:id/query', `/bases/${base}/query`, { search: q }, `поиск: ${how}`);
  }
  for (const format of ['csv', 'xlsx']) assert.equal((await hit('POST', '/bases/:id/export', `/bases/${base}/export`, { format }, `выгрузка ${format}`))?.status, 200);
  const [{ n }] = await t.sql<{ n: number }[]>`select count(*)::int as n from rows where base_id = ${base}`;
  assert.equal(n, kept + 1, 'каждая принятая строка одна, отклонённых нет');
  // Смена типа на каждый другой со всем, что накопилось: сначала показ, потом перенос туда и показ обратно.
  for (const [from, id] of Object.entries(ids)) for (const to of Object.keys(FIELD_TYPES) as FieldType[]) {
    const { name: _, ...target } = (await fieldOf(to, base, { base: other, field: title.id })) as Record<string, unknown>;
    await hit('POST', '/fields/:id/convert', `/fields/${id}/convert`, { ...target, apply: false }, `${from} в ${to}: показ`);
  }
  for (const [from, id] of Object.entries(ids)) {
    const to = w.r.of(['text', 'number', 'date', 'multi', 'money', 'list'] as const);
    const { name: _, ...target } = (await fieldOf(to, base, { base: other, field: title.id })) as Record<string, unknown>;
    const plan = made(await hit('POST', '/fields/:id/convert', `/fields/${id}/convert`, { ...target, autoOptions: true, apply: false }, `${from} в ${to}: показ`));
    if (plan) await hit('POST', '/fields/:id/convert', `/fields/${id}/convert`, { ...target, autoOptions: true, apply: true, lost: plan.lost }, `${from} в ${to}: перенос`);
  }
  assert.equal((await hit('POST', '/bases/:id/query', `/bases/${base}/query`, { limit: 500 }, 'после смены типов'))?.status, 200);
  await clean('поля');
});

// ——— Шаги и системные действия ———

const TEXT = { ref: 'data.text' };
const person = { kind: 'starter' as const };
/** Чем заполнить шаг, чтобы он был похож на настоящий. Нет вида: шаг берётся пустым, каким его ставит конструктор. */
const filled = (base: string, field: string): Record<string, object> => ({
  task: { who: person, action: 'делает', form: [{ id: 'more', name: 'Ещё', type: 'text' }] }, approval: { who: person, action: 'решает' }, issue: { baseId: base, who: person, perTake: 1 }, record: { op: 'create', baseId: base, set: [{ fieldId: field, value: TEXT }] },
  calc: { expr: '{data.sum} * 2', field: { id: 'calc', name: 'Расчёт', type: 'money', currency: 'EUR' } }, code: { code: 'return { a: 1 }', outputs: [{ id: 'a', name: 'А', type: 'number' }] }, http: { url: 'https://service.example.invalid/x', body: '{"a": "{{data.text}}"}', method: 'POST' },
  condition: { question: 'Много?', branches: [{ id: 'b1', label: 'Да', rule: { match: 'all', items: [{ field: 'data.sum', op: 'gt', value: 10 }] }, steps: [] }, { id: 'b2', label: 'Нет', rule: null, steps: [] }] },
  each: { baseId: base, branches: [{ id: 'e1', label: 'С каждой', rule: null, steps: [{ ...makeStep('notify'), id: 'in', who: person, text: 'Строка' }] }] }, total: { baseId: base, op: 'count', field: { id: 'total', name: 'Всего', type: 'number' } },
  wait: { mode: 'time', due: { n: 1, unit: 'minute' } }, notify: { who: person, text: 'Привет, {{data.text}}' }, convert: { amount: { ref: 'data.sum' }, from: { value: 'EUR' }, to: { value: 'USD' }, field: { id: 'conv', name: 'После', type: 'money', currency: 'USD' } },
  end: { label: 'Готово' }, answer: { accept: [{ path: 'ok', op: 'eq', value: '1' }] }, action: { action: 'user.block', inputs: { userId: { ref: 'data.who' } } },
});
async function launch(def: ProcessDef, how: string): Promise<'нет' | 'черновик' | 'вышел'> {
  const kindId = w.ids.get('process_kinds')![0];
  const p = made(await hit('POST', '/processes', '/processes', { kindId, name: `Проверка ${how}`.slice(0, 80), def }, how));
  if (!p) return 'нет';
  const out = await hit('POST', '/processes/:id/publish', `/processes/${p.id}/publish`, { rev: 1 }, `${how}, публикация`);
  if (!out || out.status >= 300) return 'черновик';
  const data = { text: 'слово', sum: 25, day: '2026-12-29', who: spare };
  await hit('POST', '/processes/:id/start', `/processes/${p.id}/start`, { data }, `${how}, запуск`);
  await hit('POST', '/processes/:id/start', `/processes/${p.id}/start`, { data: spoil(w, data).body }, `${how}, запуск с испорченной формой`);
  return 'вышел';
}
/** Чем кончились заявки: у остановленной причина словами, а не строкой из программы. */
async function told(): Promise<void> {
  await range.settle();
  for (const x of await t.sql<{ error: unknown }[]>`select error from requests where status = 'error' or error is not null`) {
    const text = JSON.stringify(x.error);
    if (/TypeError|undefined|\[object|Cannot read|PostgresError|Внутренняя ошибка|Internal server/.test(text)) range.fault('заявка остановилась без понятной причины', text.slice(0, 600));
  }
}
const FORM = [{ id: 'text', name: 'Текст', type: 'text' }, { id: 'sum', name: 'Сумма', type: 'money', currency: 'EUR' }, { id: 'day', name: 'День', type: 'date' }, { id: 'who', name: 'Кто', type: 'user' }] as ProcessDef['form'];

test('каждый вид шага: испорченное описание не роняет ни сохранение, ни публикацию, ни заявку', async (c) => {
  const base = made(await hit('POST', '/bases', '/bases', { name: 'Для шагов' }, 'база'))!.id as string;
  const [f] = (await t.admin.get(`/bases/${base}`)).body.fields;
  for (let i = 0; i < 3; i++) await t.admin.post(`/bases/${base}/rows`, { data: { [f.id]: `Строка ${i}` } });
  const ready = filled(base, f.id);
  const out: string[] = [];
  for (const kind of Object.keys(KIND_NAME) as (keyof typeof KIND_NAME)[]) {
    const step = { ...makeStep(kind), id: 'one', ...ready[kind] };
    const def = { ...emptyDef(), title: 'Проверка', form: FORM, steps: [step, { ...makeStep('notify'), id: 'last', who: person, text: 'Конец' }] } as unknown as ProcessDef;
    const plain = await launch(def, kind);
    const [n, live] = [6 * times, { n: 0 }];
    for (let i = 0; i < n; i++) {
      const bad = spoil(w, { steps: [step] });
      if ((await launch({ ...def, ...(bad.body as object) } as ProcessDef, `${kind}: ${bad.how}`)) === 'вышел') live.n++;
    }
    out.push(`${kind} ${plain}, испорченных вышло ${live.n} из ${n}`);
  }
  c.diagnostic(out.join('; '));
  await told();
  await clean('шаги');
});
test('каждое системное действие: странные значения останавливают заявку с причиной, а не роняют её', async () => {
  for (const a of listActions()) {
    for (let i = 0; i < 4 * times; i++) {
      const inputs = Object.fromEntries(a.inputs.map((x) => {
        const [, make] = w.r.of(ODD);
        const own = x.type === 'user' ? { ref: 'data.who' } : x.type === 'money' || x.type === 'number' ? { ref: 'data.sum' } : x.type === 'date' ? { ref: 'data.day' } : TEXT;
        return [x.id, w.r.is(0.5) ? own : { value: make(w, 'слово') }];
      }));
      await launch({ ...emptyDef(), title: a.id, form: FORM, steps: [{ ...makeStep('action'), id: 'one', action: a.id, inputs }] } as unknown as ProcessDef, a.id);
    }
  }
  await told();
  await boss.check();
  await clean('системные действия');
});

// ——— Блоки, отчёты, документ настройки ———

test('каждый блок раздела и каждый источник отчёта', async () => {
  const section = made(await hit('POST', '/sections', '/sections', { name: 'Все блоки', icon: 'users' }, 'раздел'))!.id as string;
  const js = jsonOf(blockSchema())!;
  for (const { kind } of blockTypes()) {
    const own = (js.oneOf ?? js.anyOf).find((x: any) => x.properties.kind.const === kind);
    for (let i = 0; i < 8 * times; i++) {
      const block = { ...(sample(w, own, '', {}, js) as object), id: 'b1' };
      const bad = i % 2 ? spoil(w, [block]) : { body: [block], how: 'похож на настоящий' };
      const a = await hit('PATCH', '/sections/:id', `/sections/${section}`, { blocks: bad.body }, `${kind}: ${bad.how}`);
      if (a && a.status < 300) for (const q of ['', '?edit=1']) {
        const page = await hit('GET', '/sections/:id', `/sections/${section}${q}`, undefined, `${kind}: показ`);
        if (page?.status !== 200) range.fault(`страница с блоком ${kind} сохранилась, а открыть её нельзя: ${page?.status}`, `${JSON.stringify(bad.body).slice(0, 900)}\n    ${page?.message}`);
      }
    }
  }
  const sources = (await t.admin.get('/reports/sources')).body as { source: string; of: string | null }[];
  for (const [source, all] of Map.groupBy(sources, (x) => x.source)) for (const x of all.slice(0, 3)) {
    const info = await hit('GET', '/reports/source', `/reports/source?source=${source}${x.of ? `&of=${x.of}` : ''}`, undefined, source);
    const fields = info && info.status < 300 ? (JSON.parse(info.text).fields as { id: string }[]) : [];
    const plain = { source, of: x.of ?? null, period: { field: null, kind: 'all' }, measures: [{ id: 'n', name: 'Сколько', fn: 'count' }], view: 'table' };
    assert.equal((await hit('POST', '/data/reports/run', '/data/reports/run', { config: plain }, source))?.status, 200, `источник ${source}`);
    for (const { id } of fields.slice(0, 12)) for (const fn of ['count', 'sum', 'avg', 'min', 'max', 'share']) await hit('POST', '/data/reports/run', '/data/reports/run', { config: { ...plain, groups: [{ field: id, ...(w.r.is(0.3) ? { step: 'week' } : {}) }], measures: [{ id: 'n', name: 'Счёт', fn, field: id }] } }, `${source} ${id} ${fn}`);
    for (let i = 0; i < 25 * times; i++) {
      const bad = spoil(w, { ...plain, groups: fields.length ? [{ field: w.r.of(fields).id }] : [], filter: { match: 'all', items: fields.length ? [{ field: w.r.of(fields).id, op: w.r.of(Object.keys(OPS)), value: 1 }] : [] } });
      await hit('POST', '/data/reports/run', '/data/reports/run', { config: bad.body }, `${source}: ${bad.how}`);
    }
  }
  await clean('блоки и отчёты');
});
test('каждый раздел документа настройки: испорченный не применяется наполовину', async () => {
  const whole = await t.admin.post('/config/export', {});
  assert.equal(whole.status, 200, JSON.stringify(whole.body).slice(0, 500));
  const doc = whole.body as { version: number; parts: Record<string, unknown> };
  for (const { key, single, schema } of configParts()) {
    const js = jsonOf(schema as never);
    for (let i = 0; i < 4 * times; i++) {
      const own = doc.parts[key] ?? (js ? sample(w, js) : {});
      const x = !single && js && !Object.keys(own as object).length ? sample(w, js) : own;
      const bad = spoil(w, { [key]: x });
      const part = { doc: { version: doc.version, parts: bad.body } };
      const plan = made(await hit('POST', '/config/plan', '/config/plan', part, `${key}: ${bad.how}`));
      if (plan?.stamp) await hit('POST', '/config/apply', '/config/apply', { ...part, stamp: plan.stamp }, `${key}: ${bad.how}, применить`);
    }
  }
  await boss.check();
  await clean('документ настройки');
});

// ——— Операции ———

test('каждая операция API: странные поля получают отказ с причиной, пробный запуск ничего не пишет', async (c) => {
  const key = await t.app.inject({ method: 'POST', url: '/api/keys', headers: { cookie: boss.cookie, 'x-crm': '1' }, payload: { name: 'Проверка', rate: 10_000, rights: { ...noRights(), scopes: Object.fromEntries(listScopes().map((s) => [s.id, { '*': 'remove' }])), extras: [...EXTRA_IDS] } } });
  const token = key.statusCode === 200 ? key.json().token : null;
  assert.ok(token, key.body);
  const headers = { authorization: `Bearer ${token}` };
  let good = 0;
  const words = (x: unknown): void => void (typeof x === 'string' ? typed.add(x) : x && typeof x === 'object' && Object.values(x).forEach(words));
  listOperations().forEach((op) => words(op.example));
  for (const op of listOperations()) {
    // Обновление, восстановление и пробная копия управляют самим сервером.
    if (/^(system|sandbox)\./.test(op.id)) continue;
    const js = jsonOf(op.input)!;
    for (let i = 0; i < 5 * times; i++) {
      const input = i === 0 && op.example ? op.example : sample(w, js);
      const bad = i < 2 ? { body: input, how: 'похож на настоящий' } : spoil(w, input);
      const dry = !op.own && w.r.is(0.4);
      const a = await hit('POST', '/v1/:operation', `/v1/${op.id}`, bad.body, `${op.id}: ${bad.how}`, { ...headers, ...(dry ? { 'dry-run': 'true' } : {}) });
      if (a && a.status < 300) good++;
      if (a?.status === 401) return assert.fail(`${op.id}: ключ перестал работать: ${a.text}`);
    }
    await t.sql`delete from hits`;
  }
  c.diagnostic(`удачных вызовов ${good}`);
  await clean('операции');
});
