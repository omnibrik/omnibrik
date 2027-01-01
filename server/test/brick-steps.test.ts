// Кто выполнил шаг, ветка «Отказ» и номер заявки: как это работает в настоящей заявке.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ApprovalStep, Branch, IssueStep, NotifyStep, ProcessDef, Step, TaskStep } from '@crm/shared/process';
import { everything, type Filter } from '@crm/shared/fields';
import { makeStep } from '@crm/shared/steps';
import { draft, makeBase, ok, publish, start, testApp, turn, view, when, type Client, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let role: string;
let [ann, bob, cat, dan, eve]: Client[] = [];
before(async () => {
  t = await testApp();
  role = await t.id('roles', 'junior');
  ann = await t.user({ roles: ['junior'], name: 'Анна' });
  bob = await t.user({ roles: ['junior'], name: 'Борис' });
  cat = await t.user({ roles: ['lead'], name: 'Вера' });
  dan = await t.user({ roles: ['lead'], name: 'Данил' });
  eve = await t.user({ roles: ['lead'], name: 'Ева' });
});
after(() => t?.close());

const by = (id: string) => `step.${id}.@by`;
const task = (id: string, o: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who: { kind: 'role', roleId: role, team: 'any' }, action: `Задача ${id}`, form: [], due: null, late: 'remind', watchers: [], ...o });
const vote = (id: string, o: Partial<ApprovalStep> = {}): ApprovalStep => ({ id, kind: 'approval', who: { kind: 'user', userId: cat.id }, action: `Решение ${id}`, form: [], mode: 'one', due: null, reject: null, watchers: [], ...o });
const note = (id: string, text = id): NotifyStep => ({ id, kind: 'notify', who: { kind: 'starter' }, text });
const lane = (id: string, label: string, steps: Step[] = [], rule: Filter | null = null): Branch => ({ id, label, rule, steps });
const fork = (yes: Step[] = [], no: Step[] = [], id = ''): Branch[] => [lane(`yes${id}`, 'Подтверждено', yes), lane(`no${id}`, 'Отказ', no)];
interface Open { id: string; step_id: string; assignee_id: string | null; title: string }
const tasks = (requestId: string, status = 'open') => t.sql<Open[]>`select id, step_id, assignee_id, title from tasks where request_id = ${requestId} and status = ${status} order by created_at, id`;
const only = async (requestId: string): Promise<Open> => { const list = await tasks(requestId); assert.equal(list.length, 1, JSON.stringify(list)); return list[0]; };
const complete = (u: Client, id: string) => ok(u.post(`/tasks/${id}/complete`, { data: {} }));
const decide = (u: Client, id: string, yes: boolean) => u.post(`/tasks/${id}/decide`, { ok: yes, comment: yes ? '' : 'Не подходит', data: {} });
const lines = async (requestId: string) => (await view(t, requestId)).log.map((x) => x.text);
const visits = async (requestId: string) => (await t.sql<{ visits: Record<string, number> }[]>`select state -> 'visits' as visits from requests where id = ${requestId}`)[0].visits;
const go = async (def: Partial<ProcessDef>, body: object = {}) => start(t.admin, await publish(t, def), body);
const end = async (requestId: string) => { const { status, result } = await view(t, requestId); return [status, result]; };

test('ремонт заканчивает тот, кто осматривал: повтор шага меняет исполнителя, уволенного заменяют с причиной', async () => {
  const r = await go({ steps: [
    task('look'), task('fix', { who: { kind: 'ref', ref: by('look') }, action: `Починить. Осматривал {{${by('look')}}}, {{step.look.@at}}` }), vote('check', { reject: 'look' }),
    { id: 'if', kind: 'condition', question: 'Кто?', branches: [lane('a', 'Борис', [note('n')], when(by('look'), 'eq', bob.id)), lane('b', 'Другой', [])] },
    task('last', { who: { kind: 'ref', ref: by('look') } }),
  ] });
  const first = await only(r);
  assert.equal(first.assignee_id, null, 'осмотр может взять любой');
  await complete(ann, first.id);
  const fix = await only(r);
  assert.equal(fix.assignee_id, ann.id, 'ремонт достался тому, кто осматривал');
  assert.match(fix.title, /^Починить\. Осматривал Анна, \d\d\.\d\d\.\d{4} \d\d:\d\d$/);
  assert.equal((await bob.post(`/tasks/${fix.id}/complete`, { data: {} })).status, 404, 'чужую задачу не видно и не закрыть');
  await complete(ann, fix.id);
  // Вернули на осмотр, и в этот раз его сделал другой: дальше считается последнее выполнение.
  await ok(decide(cat, (await only(r)).id, false));
  const again = await only(r);
  await ok(t.admin.post(`/tasks/${again.id}/reassign`, { userId: bob.id }));
  await complete(bob, again.id);
  const second = await only(r);
  assert.equal(second.assignee_id, bob.id);
  await complete(bob, second.id);
  await t.sql`update users set status = 'dismissed' where id = ${bob.id}`;
  await ok(decide(cat, (await only(r)).id, true));
  assert.equal((await visits(r)).n, 1, 'условие узнало последнего исполнителя');
  assert.notEqual((await only(r)).assignee_id, bob.id);
  assert.ok((await lines(r)).some((x) => /Борис больше не работает/.test(x)), (await lines(r)).join('\n'));
  await t.sql`update users set status = 'active' where id = ${bob.id}`;
});

test('шаг пропустили: работа уходит тому, кого назвал автор, а без него по правилу компании и с причиной', async () => {
  const fix = (o: object = {}) => task('fix', { who: { kind: 'ref', ref: by('look'), ...o } });
  const steps = (last: Step): Step[] => [{ id: 'if', kind: 'condition', question: 'Нужен осмотр?', branches: [lane('a', 'Да', [task('look')], when('data.need', 'eq', true)), lane('b', 'Нет')] }, last];
  const form = [{ id: 'need', name: 'Нужен осмотр', type: 'bool' as const }];

  const named = await publish(t, { form, steps: steps(fix({ otherwise: { kind: 'user', userId: dan.id } })) });
  const skipped = await start(t.admin, named, { data: { need: false } });
  assert.equal((await only(skipped)).assignee_id, dan.id);
  const usual = await start(t.admin, named, { data: { need: true } });
  await complete(ann, (await only(usual)).id);
  assert.equal((await only(usual)).assignee_id, ann.id, 'осмотр был, запасной не нужен');

  const bare = await publish(t, { form, steps: steps(fix()) });
  const lost = await start(t.admin, bare, { data: { need: false } });
  assert.ok((await only(lost)).assignee_id, 'заявка не застряла');
  assert.ok((await lines(lost)).some((x) => /шаг «Задача look» никто из сотрудников не выполнял/.test(x)), (await lines(lost)).join('\n'));

  // Деньги замену сами не выбирают: заявка останавливается и говорит почему.
  const pay = { id: 'fix', kind: 'money', op: 'accrual', amount: { value: 1000 }, accountId: null, categoryId: null, comment: '', who: { kind: 'ref', ref: by('look') } } as unknown as Step;
  const money = await start(t.admin, await publish(t, { form, steps: steps(pay) }), { data: { need: false } });
  const stuck = await view(t, money);
  assert.equal(stuck.status, 'error');
  assert.match(stuck.error!, /Начислить некому: шаг «Задача look» никто из сотрудников не выполнял/);
});

test('кто выполнил: решали несколько, человек по ссылке, выдача строк', async () => {
  const lead = await t.id('roles', 'lead');
  const r = await go({ steps: [vote('board', { who: { kind: 'role', roleId: lead, team: 'any' }, mode: 'majority' }), task('sign', { who: { kind: 'ref', ref: by('board') } })] });
  const seats = await tasks(r);
  assert.equal(seats.length, 3, 'решают трое');
  const seat = (u: Client) => seats.find((x) => x.assignee_id === u.id)!.id;
  await ok(decide(eve, seat(eve), false));
  await ok(decide(cat, seat(cat), true));
  await ok(decide(dan, seat(dan), true));
  assert.equal((await only(r)).assignee_id, dan.id, 'берётся тот, чей голос решил');

  const link = await draft(t, { steps: [task('ask', { who: { kind: 'external', label: 'Клиент' } }), task('next', { who: { kind: 'ref', ref: by('ask') }, action: '{{step.ask.@at}}' })] });
  const issues = await link.issues();
  assert.match(issues, /next: Шаг выполняет человек без входа в CRM, поэтому сотрудника у него нет/);
  assert.doesNotMatch(issues, /@at/, 'когда ответили по ссылке, известно');
  assert.match(await (await draft(t, { steps: [task('self', { who: { kind: 'ref', ref: by('self') } })] })).issues(), /self: Кто выполнит этот же шаг/);

  const base = await makeBase(t, { Имя: { type: 'text' } });
  await base.add({ Имя: 'Лид' });
  const issue = { ...makeStep('issue'), id: 'give', baseId: base.id, who: { kind: 'user', userId: bob.id } } as IssueStep;
  const given = await go({ steps: [issue, task('call', { who: { kind: 'ref', ref: by('give') } })] });
  assert.equal((await only(given)).assignee_id, bob.id, 'звонит тот, кто получил строки');
});

test('отказ идёт по своей ветке и закрывает заявку: соседние ветки сняты', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' }, Состояние: { type: 'text' } });
  const row = await base.add({ Имя: 'Велосипед', Состояние: 'Ждёт' });
  const mark: Step = { id: 'mark', kind: 'record', op: 'update', baseId: base.id, target: 'ref:data.item', filter: everything, set: [{ fieldId: base.f.Состояние, value: { value: 'Отказано' } }] };
  const p = await publish(t, {
    form: [{ id: 'item', name: 'Что', type: 'link', linkBaseId: base.id }],
    steps: [
      { id: 'par', kind: 'parallel', join: 'all', branches: [lane('l', 'Решение', [vote('ok', { branches: fork([], [mark, note('sorry', 'Причина: {{step.ok.decision}}'), task('call', { who: { kind: 'user', userId: ann.id } })]) }), note('after')]), lane('m', 'Работа', [task('work', { who: { kind: 'user', userId: bob.id } })])] },
      note('tail'),
    ],
  });
  const r = await start(t.admin, p, { data: { item: [row] } });
  const open = await tasks(r);
  assert.deepEqual(open.map((x) => x.step_id).sort(), ['ok', 'work']);
  await ok(decide(cat, open.find((x) => x.step_id === 'ok')!.id, false));
  assert.equal((await base.row(row)).Состояние, 'Отказано');
  assert.deepEqual((await tasks(r)).map((x) => x.step_id), ['call'], 'соседняя ветка снята, ветка «Отказ» работает');
  assert.deepEqual((await tasks(r, 'cancelled')).map((x) => x.step_id), ['work']);
  assert.equal((await view(t, r)).status, 'active');
  await complete(ann, (await only(r)).id);
  assert.deepEqual(await end(r), ['failed', 'Отказано: Не подходит']);
  const been = await visits(r);
  assert.deepEqual([been.sorry, been.after, been.tail], [1, undefined, undefined], 'после ветки «Отказ» дальше не идём');
  const said = await lines(r);
  assert.ok(said.some((x) => /Заявка идёт по ветке «Отказ»/.test(x)) && said.some((x) => /Отказ закрывает заявку, поэтому остальные ветки остановлены/.test(x)), said.join('\n'));

  const agreed = await start(t.admin, p, { data: { item: [row] } });
  for (const x of await tasks(agreed)) await (x.step_id === 'ok' ? ok(decide(cat, x.id, true)) : complete(bob, x.id));
  assert.equal((await view(t, agreed)).status, 'done');
  assert.deepEqual([(await visits(agreed)).after, (await visits(agreed)).sorry], [1, undefined]);
});

test('пустая ветка «Отказ», возврат из неё и «Продолжить дальше»', async () => {
  const empty = await go({ steps: [vote('ok', { branches: fork() }), note('tail')] });
  await ok(decide(cat, (await only(empty)).id, false));
  assert.deepEqual(await end(empty), ['failed', 'Отказано: Не подходит']);

  // Ветка возвращает заявку: соседняя ветка в это время продолжает работать.
  const back = await go({ steps: [{ id: 'par', kind: 'parallel', join: 'all', branches: [lane('l', 'Счёт', [task('bill', { who: { kind: 'user', userId: ann.id } }), vote('ok', { branches: fork([], [note('sorry'), { id: 'back', kind: 'goto', target: 'bill' }]) })]), lane('m', 'Работа', [task('work', { who: { kind: 'user', userId: bob.id } })])] }] });
  await complete(ann, (await tasks(back)).find((x) => x.step_id === 'bill')!.id);
  await ok(decide(cat, (await tasks(back)).find((x) => x.step_id === 'ok')!.id, false));
  assert.deepEqual((await tasks(back)).map((x) => x.step_id).sort(), ['bill', 'work']);

  const on = await go({ steps: [vote('ok', { branches: fork([note('good')], [note('bad')]), afterReject: 'next' }), { id: 'if', kind: 'condition', question: 'Решение?', branches: [lane('a', 'Отказали', [note('refused', '{{step.ok.decision}}, {{step.ok.@by}}')], when('step.ok.decision', 'eq', 'reject')), lane('b', 'Нет', [note('fine')])] }] });
  await ok(decide(cat, (await only(on)).id, false));
  const been = await visits(on);
  assert.deepEqual([been.bad, been.good, been.refused, been.fine], [1, undefined, 1, undefined]);
  assert.equal((await view(t, on)).status, 'done');
});

test('публикация замечает: не те ветки, деньги после отказа, запасной исполнитель', async () => {
  const issues = async (steps: Step[]) => (await draft(t, { steps })).issues();
  assert.match(await issues([vote('ok', { branches: [lane('a', 'Одна')] })]), /ok: У подтверждения с веткой «Отказ» должно быть две ветки/);
  assert.match(await issues([task('a'), vote('ok', { reject: 'a', branches: fork() })]), /ok: Выберите что-то одно/);
  const { checkDef } = await import('@crm/shared/publish');
  const { loadWorld } = await import('../src/modules/processes/world.ts');
  const { loadUser } = await import('../src/core/access.ts');
  const { emptyDef } = await import('@crm/shared/process');
  const world = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  const warns = (steps: Step[]) => checkDef({ ...emptyDef(), steps }, world).issues.filter((x) => x.warn).map((x) => `${x.stepId}: ${x.text}`).join('\n');
  const pay = { id: 'pay', kind: 'money', op: 'accrual', amount: { value: 1 }, accountId: null, categoryId: null, comment: '', who: { kind: 'starter' } } as unknown as Step;
  assert.match(warns([vote('ok', { branches: fork(), afterReject: 'next' }), pay]), /pay: Этот шаг выполнится и после отказа на шаге «Решение ok»/);
  assert.doesNotMatch(warns([vote('ok', { branches: fork() }), pay]), /после отказа/);
  assert.match(warns([vote('ok', { branches: fork() })]), /ok: В ветке «Отказ» нет шагов: заявка сразу закроется отказом/);
  const maybe = (o: object = {}): Step[] => [vote('ok', { branches: fork([task('look')], [note('n')]), afterReject: 'next' }), task('fix', { who: { kind: 'ref', ref: by('look'), ...o } })];
  assert.match(warns(maybe()), /fix: Заявка может прийти сюда, минуя шаг «Задача look»/);
  assert.doesNotMatch(warns(maybe({ otherwise: { kind: 'starter' } })), /минуя/);
  assert.doesNotMatch(warns([task('look'), task('fix', { who: { kind: 'ref', ref: by('look') } })]), /минуя/, 'шаг не пропустить, спрашивать нечего');
});

test('голоса одновременно: решение одно, ветка пройдена один раз', async () => {
  const lead = await t.id('roles', 'lead');
  const p = await publish(t, { steps: [vote('board', { who: { kind: 'role', roleId: lead, team: 'any' }, mode: 'majority', branches: fork([note('good')], [note('bad'), task('call', { who: { kind: 'user', userId: ann.id } })]) }), note('tail')] });
  for (const [no, want] of [[2, 'reject'], [1, 'ok'], [3, 'reject']] as const) {
    const r = await start(t.admin, p);
    const seats = await tasks(r);
    const done = await Promise.all([cat, dan, eve].map((u, i) => decide(u, seats.find((x) => x.assignee_id === u.id)!.id, i >= no)));
    assert.ok(done.every((x) => [200, 409].includes(x.status)), JSON.stringify(done.map((x) => x.body)));
    const [{ decision }] = await t.sql<{ decision: string }[]>`select steps -> 'board' ->> 'decision' as decision from requests where id = ${r}`;
    assert.equal(decision, want);
    const been = await visits(r);
    assert.deepEqual([been.bad, been.good, been.tail], want === 'ok' ? [undefined, 1, 1] : [1, undefined, undefined]);
    if (want === 'reject') {
      // Две кнопки «Готово» разом: заявка закрывается отказом один раз.
      const call = (await only(r)).id;
      const both = await Promise.all([1, 2, 3].map(() => ann.post(`/tasks/${call}/complete`, { data: {} })));
      assert.equal(both.filter((x) => x.status === 200).length, 1);
      assert.deepEqual(await end(r), ['failed', 'Отказано: Не подходит']);
      assert.equal((await lines(r)).filter((x) => /^Заявка закрыта/.test(x)).length, 1);
    }
  }
});

test('номер заявки не тратится, пока форма не принята, и номера идут подряд при одновременных запусках', async () => {
  const p = await publish(t, { form: [{ id: 'name', name: 'Имя', type: 'text', required: true }], title: 'Заявка {{req.no}}: {{data.name}}', steps: [task('do')] });
  const nos = async (ids: string[]) => (await t.sql<{ no: number }[]>`select no from requests where id = any(${ids}::uuid[]) order by no`).map((x) => x.no);
  const [first] = await nos([await start(t.admin, p, { data: { name: 'А' } })]);
  for (let i = 0; i < 3; i++) assert.equal((await t.admin.post(`/processes/${p}/start`, { data: {} })).status, 400);
  const mixed = await Promise.all(Array.from({ length: 12 }, (_, i) => t.admin.post(`/processes/${p}/start`, { data: i % 3 ? { name: `Б${i}` } : {} })));
  assert.equal(mixed.filter((x) => x.status === 200).length, 8);
  const made = await nos(mixed.filter((x) => x.status === 200).map((x) => x.body.requestId));
  assert.deepEqual(made, Array.from({ length: 8 }, (_, i) => first + 1 + i), 'дыр нет');
  const [{ title, low }] = await t.sql<{ title: string; low: number }[]>`select (select title from requests where no = ${first}) as title, (select count(*) from requests where no < 1) as low`;
  assert.deepEqual([title, low], [`Заявка ${first}: А`, 0]);
  // Номер стоит в самой форме: тогда он нужен сразу.
  const early = await go({ form: [{ id: 'no', name: 'Номер', type: 'text', default: { ref: 'req.no' } }], steps: [task('do')] });
  const [{ no, data }] = await t.sql<{ no: number; data: { no: string } }[]>`select no, data from requests where id = ${early}`;
  assert.equal(data.no, String(no));
  await turn(t);
});

test('«Вернули на доработку» пишут тому, чью работу вернули, а не тому, кто сам продолжает свою', async () => {
  const why = { id: 'why', name: 'Что ещё нужно', type: 'long' as const };
  const loop = (id: string, steps: Step[]): Step => ({ id: `if_${id}`, kind: 'condition', question: 'Готово?', branches: [lane(`more_${id}`, 'Нет', steps, when('data.why', 'filled')), lane(`done_${id}`, 'Да')] });
  const back = (id: string, target: string): Step => ({ id, kind: 'goto', target } as Step);
  const write = (u: Client, id: string, text: string | null) => ok(u.post(`/tasks/${id}/complete`, { data: { why: text } }));
  const note = async (requestId: string) => (await t.sql<{ returned_with: string | null }[]>`select returned_with from tasks where request_id = ${requestId} and status = 'open'`)[0].returned_with;
  const news = async (u: Client) => (await ok(u.get('/notifications')))[0].text as string;
  const mine = { kind: 'user', userId: ann.id } as const;

  // Мастер сам пишет, что ещё осталось, и продолжает: его никто не возвращал.
  const own = await go({ form: [], steps: [task('do', { who: mine, form: [why] }), loop('own', [back('b', 'do')])] });
  await write(ann, (await only(own)).id, 'Нужна ещё деталь');
  assert.equal(await note(own), null);
  assert.match(await news(ann), /^Новая задача: «Задача do»/);

  // Проверяющий вернул чужую работу: исполнитель читает, что исправить. А его ответ проверяющему это уже не возврат.
  const other = await go({ form: [], steps: [task('do', { who: mine }), task('look', { who: { kind: 'user', userId: bob.id }, form: [why] }), loop('other', [back('b', 'do')])] });
  await complete(ann, (await only(other)).id);
  await write(bob, (await only(other)).id, 'Окна остались грязными');
  assert.equal(await note(other), 'Что ещё нужно: Окна остались грязными');
  assert.match(await news(ann), /^Вернули на доработку: «Задача do»/);

  // После ожидания прежние слова уже ни при чём.
  const later = await go({ form: [], steps: [task('do', { who: mine }), task('look', { who: { kind: 'user', userId: bob.id }, form: [why] }), loop('later', [{ id: 'w', kind: 'wait', mode: 'time', due: { n: 1, unit: 'day' }, until: null, filter: everything } as Step, back('b', 'do')])] });
  await complete(ann, (await only(later)).id);
  await write(bob, (await only(later)).id, 'Зайти через день');
  await t.sql`update timers set fire_at = now() - interval '1 minute' where request_id = ${later} and done_at is null`;
  await turn(t);
  assert.equal(await note(later), null);
  assert.match(await news(ann), /^Новая задача: «Задача do»/);
});
