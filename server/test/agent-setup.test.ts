// ИИ-агент настраивает систему: всё через настоящий клиент MCP, как это сделала бы программа.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { EXAMPLE_ANSWERS, EXAMPLE_EDITS, EXAMPLE_PROCESS, EXAMPLE_RIGHTS, EXAMPLE_SETUP } from '../src/modules/agent/examples.ts';
import { agent, connect, testApp, type AgentClient, type TestApp } from './agent-kit.ts';

let t: TestApp;
let a: AgentClient & { id: string; token: string };
before(async () => {
  t = await testApp({ empty: true });
  a = await agent(t, t.admin, { extras: ['roles', 'publish'] });
});
after(() => t.close());

test('примеры из руководства собирают мастерскую с нуля', async () => {
  assert.match(await a.ok('get_guide'), /create_process/);
  const plan = await a.ok('apply_config', { doc: EXAMPLE_SETUP, dry_run: true });
  assert.ok(plan.dry_run && plan.changes.length > 5);
  assert.ok(!('remonty' in (await a.ok('get_structure', { part: 'bases' })).parts.bases.items));
  await a.ok('apply_config', { doc: EXAMPLE_SETUP });
  await a.ok('apply_config', { doc: EXAMPLE_RIGHTS });
  const made = await a.ok('create_process', EXAMPLE_PROCESS);
  assert.deepEqual(made.issues, []);
  const walk = await a.ok('simulate_process', { process: 'Ремонт', answers: EXAMPLE_ANSWERS });
  assert.equal(walk.finished, true, JSON.stringify(walk));
  assert.equal(walk.path.filter((s: any) => s.step === 'osmotr').length, 2, 'отказ вернул на осмотр');
  assert.deepEqual(walk.not_visited, []);
  const next = await a.ok('update_process', { process: 'Ремонт', rev: made.rev, edits: EXAMPLE_EDITS });
  assert.deepEqual(next.issues, []);
  assert.ok(next.rev > made.rev);
});

const DEAL_BASE = {
  parts: {
    kinds: { p2p: { name: 'P2P', icon: 'arrow-left-right' } },
    roles: { operator: { name: 'Оператор' }, timlid: { name: 'Тимлид' } },
    currencies: { USDT: {} },
    categories: { komissiya: { name: 'Комиссия за сделки', kind: 'income' } },
    bases: { Сделки: { icon: 'arrow-left-right', title: 'Покупатель', fields: { Покупатель: { type: 'text', required: true }, 'Сумма USDT': { type: 'money', currency: 'USDT' }, Состояние: { type: 'list', options: ['Идёт', 'Закрыта', 'Отменена'] } } } },
  },
};
/** Так процесс напишет модель с первого раза: с опечатками в названиях и лишними свойствами. */
const DEAL = {
  name: 'P2P-сделка', about: 'Продажа USDT человеку снаружи', kind: 'P2P',
  def: {
    start: { kind: 'row', baseId: 'Сделка', on: 'create' }, title: 'Сделка: {{row.Покупатель}}',
    steps: [
      { id: 'kurs', kind: 'convert', amount: { ref: 'row.Сумма USDT' }, to: { value: 'KZT' }, rate: { kind: 'value', value: 510 }, field: { name: 'К оплате', type: 'money', currency: 'KZT' } },
      { id: 'oplata', kind: 'task', who: { kind: 'external', label: 'Покупатель' }, action: 'переводит {{data.К оплате}} и прикладывает чек', form: [{ name: 'Чек', type: 'file', required: true }], due: { n: 30, unit: 'min' } },
      { id: 'proverka', kind: 'approval', who: 'Операторы', action: 'проверяет поступление {{data.К оплате}}', reject: null, form: [{ name: 'Есть спор', type: 'bool' }] },
      {
        id: 'spor', kind: 'condition', question: 'Есть спор?',
        branches: [{ label: 'Да', rule: [{ field: 'data.Есть спр', op: 'eq', value: true }], steps: [{ id: 'reshenie', kind: 'approval', who: 'Тимлид', action: 'решает спор', reject: 'oplata' }] }, { label: 'Нет', rule: null, steps: [] }],
      },
      { id: 'komissiya', kind: 'calc', field: { name: 'Комиссия', type: 'money', currency: 'KZT' }, expr: '{data.К оплате} * 0.02' },
      { id: 'dohod', kind: 'money', op: 'income', categoryId: 'Комиссия за сделки', accountId: 'Касса', amount: { ref: 'data.Комиссия' }, comment: 'Сделка {{row.Покупатель}}', srochno: true },
      { id: 'zakryt', kind: 'record', op: 'update', baseId: 'Сделки', target: 'source', set: { Состояние: 'Закрыто' } },
    ],
  },
};

test('P2P с нуля: ошибки исправлены по тексту ответа, прогон дошёл до конца, черновик без замечаний', async () => {
  await a.ok('apply_config', { doc: DEAL_BASE });
  const wrong = await a.fails('create_process', DEAL, /Процесс не создан/);
  // Всё сразу, с местом и подсказкой, чем заменить.
  for (const like of [/baseId.*«Сделка».*bases\.sdelki/, /Операторы.*roles\.operator/, /Есть спр.*data\.est_spor/, /srochno/, /Закрыто.*«Закрыта»/]) assert.match(wrong, like);
  const fixed = JSON.parse(JSON.stringify(DEAL).replace('"baseId":"Сделка"', '"baseId":"Сделки"').replace('"Операторы"', '"Оператор"').replace('data.Есть спр"', 'data.Есть спор"').replace(',"srochno":true', '').replace('"Закрыто"', '"Закрыта"'));
  const made = await a.ok('create_process', fixed);
  assert.deepEqual(made.issues, []);
  await a.fails('create_process', fixed, /уже есть, его ключ p2p_sdelka/);

  const good = await a.ok('simulate_process', { process: 'P2P-сделка' });
  assert.equal(good.finished, true, JSON.stringify(good));
  const dispute = await a.ok('simulate_process', { process: 'P2P-сделка', answers: { proverka: { approve: true, values: { 'Есть спор': true } }, reshenie: [{ approve: false }, { approve: true }] } });
  assert.deepEqual([dispute.finished, dispute.not_visited, dispute.path.filter((s: any) => s.step === 'oplata').length], [true, [], 2]);

  // Человек открывает черновик в конструкторе: замечаний нет, публикуется его кнопкой.
  const id = await t.id('processes', 'P2P-сделка');
  const seen = await t.admin.get(`/processes/${id}`);
  assert.deepEqual([seen.status, seen.body.issues ?? [], seen.body.published], [200, [], null]);
  const live = await a.ok('publish_process', { process: 'P2P-сделка', rev: made.rev });
  assert.equal(live.working_version, 1);
  assert.match((await a.call('publish_process', { process: 'P2P-сделка', rev: live.rev })).text, /уже работает/);
});

test('человек поправил процесс в конструкторе: агент видит правку и дополняет, не затирая', async () => {
  const id = await t.id('processes', 'P2P-сделка');
  const before = await a.ok('get_process', { process: 'P2P-сделка' });
  const { body } = await t.admin.get(`/processes/${id}`);
  body.def.steps.find((s: any) => s.id === 'oplata').due = { n: 45, unit: 'min' };
  assert.equal((await t.admin.put(`/processes/${id}/draft`, { def: body.def, rev: body.rev ?? body.draftRev })).status, 200);

  const edits = [{ do: 'add', after: 'zakryt', step: { id: 'soobshit', kind: 'notify', who: 'Тимлид', text: 'Сделка закрыта: {{row.Покупатель}}' } }];
  await a.fails('update_process', { process: 'P2P-сделка', rev: before.rev, edits }, /изменил человек.*get_process/s);
  const now = await a.ok('get_process', { process: 'P2P-сделка' });
  assert.equal(now.def.steps.find((s: any) => s.id === 'oplata').due.n, 45);
  const done = await a.ok('update_process', { process: 'P2P-сделка', rev: now.rev, edits });
  const after = (await a.ok('get_process', { process: 'P2P-сделка' })).def;
  assert.deepEqual([after.steps.find((s: any) => s.id === 'oplata').due.n, after.steps.at(-1).id], [45, 'soobshit']);

  // Возврат по номеру истории убирает только своё.
  await a.ok('undo_config', { history: done.history });
  const back = (await a.ok('get_process', { process: 'P2P-сделка' })).def;
  assert.deepEqual([back.steps.find((s: any) => s.id === 'oplata').due.n, back.steps.at(-1).id], [45, 'zakryt']);
  assert.match(await a.fails('undo_config', { history: done.history }, /уже вернули/), /./);
});

test('удаление и потеря значений достаются человеку: он видит сравнение и нажимает сам', async () => {
  const id = await t.id('bases', 'Сделки');
  const [f] = await t.sql`select id from fields where base_id = ${id} and name = 'Покупатель'`;
  await t.admin.post(`/bases/${id}/rows`, { data: { [f.id]: 'Алия' } });
  const doc = { parts: {}, remove: ['bases.Сделки'] };
  await a.fails('apply_config', { doc }, /только человек.*ask_human/s);
  const asked = await a.ok('apply_config', { doc, ask_human: true, note: 'База больше не нужна' });
  assert.equal((await t.admin.get(`/bases/${id}`)).status, 200);
  const ask = await t.admin.get(`/agents/asks/${asked.ask}`);
  assert.deepEqual([ask.body.state, ask.body.note, ask.body.doc.remove], ['waiting', 'База больше не нужна', ['bases.sdelki']]);
  assert.match((await t.admin.get('/notifications')).body.items?.[0]?.text ?? JSON.stringify((await t.admin.get('/notifications')).body), /просит подтвердить/);
  assert.equal((await t.admin.post(`/agents/asks/${asked.ask}/decline`)).status, 200);
  assert.equal((await t.admin.post(`/agents/asks/${asked.ask}/accept`, {})).status, 409);
});

test('без разрешения: не публикует, не меняет права, не добавляет код, не трогает веб-хуки', async () => {
  const b = await agent(t, t.admin, {});
  const tools = await b.tools();
  assert.ok(tools.includes('create_process') && !tools.includes('publish_process') && !tools.includes('read') && !tools.includes('run'));
  await b.fails('apply_config', { doc: { parts: { rights: { Оператор: { caps: ['settings'] } } } } }, /не разрешено/);
  await b.fails('apply_config', { doc: { parts: { roles: { hitraya: { name: 'Хитрая', hireable: true } } } } }, /не разрешено|права/i);
  await b.fails('create_process', { name: 'С кодом', kind: 'P2P', def: { start: 'button', steps: [{ id: 'k', kind: 'code', code: 'return { x: 1 }', inputs: [], outputs: [{ key: 'x', field: { name: 'Икс', type: 'number' } }] }] } }, /код/i);
  await a.fails('apply_config', { doc: { parts: { webhooks: { naruzhu: { name: 'Наружу', url: 'https://example.com/hook', events: ['row.created'] } } } } }, /за пределы CRM/);
  await a.fails('apply_config', { doc: { parts: { signin: { idleMinutes: 20 } } } }, /применяет их человек/);
  await a.fails('apply_config', { doc: { parts: { bases: { remonty: { fields: { telefon: { personal: false } } } } } } }, /«Личное».*«Телефон»/);
  // Только смотреть: меняющих инструментов нет вовсе.
  const c = await connect(t, { token: (await t.admin.post('/keys', { name: 'Смотрит', source: 'agent', rights: { scopes: { config: { '*': 'read' } }, extras: [] } })).body.token }, false);
  assert.deepEqual((await c.tools()).filter((x) => /create|update|apply|undo|publish|write|run/.test(x)), []);
});

test('меню и раздел собираются тоже, а запрос наружу публикует человек', async () => {
  await a.ok('apply_config', { doc: { parts: {
    sections: { priemka: { name: 'Приёмка', icon: 'wrench', blocks: [{ id: 'tasks', kind: 'tasks', width: 'half', title: 'Мои задачи' }, { id: 'list', kind: 'base', width: 'full', title: 'Ремонты', baseId: 'bases.Ремонты', view: 'table', field: null, columns: ['chto', 'status'] }] } },
    menu: { standard: false, items: [{ id: 'home', kind: 'page', page: 'home' }, { id: 'pr', kind: 'section', sectionId: 'sections.Приёмка' }, { id: 'set', kind: 'page', page: 'settings' }] },
  } } });
  await a.fails('apply_config', { doc: { parts: { menu: { items: [{ id: 'x', kind: 'section', section: 'Приёмка' }] } } } }, /items\.0\.sectionId/);
  const { menu } = await a.ok('get_config', { pick: ['Боковое меню'] });
  assert.deepEqual([menu.standard, menu.items.map((x: any) => x.sectionId ?? x.page)], [false, ['home', 'sections.priemka', 'settings']]);
  // Отчёт, который агент собрал сам, считает числа тому, кому открыты данные.
  const looks = await agent(t, t.admin, { scopes: { bases: { '*': 'read' }, reports: { '*': 'read' } } });
  const sums = await looks.ok('read', { operation: 'reports.run', input: { report: 'Ремонты за месяц' } });
  assert.deepEqual(sums.measures, ['Ремонтов', 'Сумма']);
  const made = await a.ok('create_process', { name: 'Наружу', kind: 'Сервис', def: { start: 'button', form: [{ name: 'Клиент', type: 'text' }], steps: [{ id: 'send', kind: 'http', method: 'POST', url: 'https://example.com/in', body: '{"client":"{{data.Клиент}}"}' }] } });
  assert.deepEqual(made.issues.filter((i: any) => !i.warning), []);
  await a.fails('publish_process', { process: 'Наружу', rev: made.rev }, /example\.com.*публикует её человек.*processes/s);
});

test('подсказки инструментов верные, просьбы на месте, описания без содержимого системы', async () => {
  const { tools } = await a.client.listTools();
  for (const x of tools) {
    const h = x.annotations!;
    assert.equal(h.readOnlyHint, !/^(create|update|publish|apply|undo|write|run)/.test(x.name), x.name);
    if (h.readOnlyHint) assert.equal(h.destructiveHint, false);
    if (!h.readOnlyHint) assert.ok('dry_run' in (x.inputSchema.properties ?? {}), `${x.name}: нет dry_run`);
    assert.doesNotMatch(JSON.stringify(x), /Покупатель|Мастерская|P2P-сделка/, `${x.name}: в описании названия из системы`);
  }
  const { prompts } = await a.client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ['build_process', 'check_before_launch', 'import_process', 'setup_business']);
  const p = await a.client.getPrompt({ name: 'build_process', arguments: { description: 'Приём товара' } });
  assert.match((p.messages[0].content as { text: string }).text, /Приём товара/);
  await a.fails('update_process', { process: 'Ремонт' }, /rev: Нужно передать/);
  await a.fails('get_config', { pick: ['bases.Сделка'] }, /Похожие: bases\.sdelki/);
});
