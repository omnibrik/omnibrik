// Каждая операция: пример из описания, пустой ввод и лишнее поле. Компанию для примеров целиком собирает агент, ответы сверяются с документом OpenAPI.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { EXTRA_IDS } from '@crm/shared/operations';
import { listOperations, listScopes, schemaOf } from '../src/core/operations.ts';
import { agent, testApp, type AgentClient, type TestApp } from './agent-kit.ts';
import { makeKey, type Key } from './api-kit.ts';
import { buildCompany } from './check-outside-world.ts';

let t: TestApp;
let a: AgentClient;
let key: Key;
before(async () => {
  t = await testApp();
  a = await agent(t, t.admin, { extras: ['secrets'], full: { ask: [], trust: true, until: null } });
  await buildCompany(t, a);
  key = await makeKey(t, t.admin, { scopes: Object.fromEntries(listScopes().map((s) => [s.id, { '*': 'remove' }])), extras: [...EXTRA_IDS] });
});
after(() => t.close());

/** Так в примерах записан номер, которого у читающего ещё нет. */
const NONE = '0199f1c0-0000-7000-8000-000000000000';
/** Копия системы, служба обновлений и чужие сервисы в этих проверках не нужны: их проходят sandbox*, upgrade* и telegram*. */
const APART = /^(sandbox|system|telegram)\./;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('пример каждой операции проходит проверку полей, ответ совпадает с документом API, а чужой номер не открывает ничего', async () => {
  const make = (tool: 'write' | 'run', operation: string, input: object) => a.ok(tool, { operation, input });
  const find = async (base: string) => (await a.ok('read', { operation: 'rows.find', input: { base, limit: 5 } })).items;
  const [client, gone] = await find('Клиенты');
  const [lead] = await find('Лиды');
  await make('run', 'rows.remove', { rows: [gone.id] });
  await a.ok('apply_config', { doc: { remove: ['bases.sklad'] } });
  const request = await make('run', 'requests.start', { process: 'Новая заявка', fields: { 'Что нужно': 'Проверка', Телефон: '+12025550199' } });
  const comment = await make('write', 'comments.add', { request: request.id, text: 'Проверка' });
  const file = await make('write', 'files.add', { name: 'a.txt', mime: 'text/plain', content: 'eA==' });
  const logo = await make('write', 'files.add', { name: 'a.png', mime: 'image/png', content: PNG });
  const accrual = await make('run', 'payroll.accrue', { person: 'Анна', kind: 'bonus', amount: 50, comment: 'Проверка' });
  const news = await make('run', 'news.create', { title: 'Офис закрыт 1 января', text: 'Проверка' });
  const wish = await make('write', 'wishes.create', { kind: 'idea', text: 'Показывать остаток' });
  const call = await make('write', 'calls.save', { id: 'c-1', phone: '+1 202 555 01 77', state: 'ringing' });
  await make('write', 'chats.create', { name: 'Открытие филиала', people: ['Анна'] });
  const document = await make('write', 'documents.create', { template: 'Счёт', row: client.id });
  assert.ok(news.id);

  const real: Record<string, string> = { request: request.id, task: request.task, row: client.id, file: file.id, comment: comment.id, accrual: accrual.id, dialog: call.dialog, document: document.id };
  const own: Record<string, object> = { 'rows.remove': { rows: [client.id] }, 'rows.erase': { rows: [gone.id] }, 'rows.restore': { rows: [gone.id] }, 'requests.start.rows': { rows: [lead.id] }, 'brand.logo': { file: logo.id }, 'wishes.change': { id: wish.id } };
  const wrong: string[] = [];
  let good = 0;
  for (const op of listOperations()) {
    if (APART.test(op.id)) continue;
    const example = { ...(op.example as Record<string, unknown> | undefined) };
    for (const [k, v] of Object.entries(example)) if (v === NONE && real[k]) example[k] = real[k];
    // Ответ с незнакомым кодом или не той формы роняет сам call.
    const r = await key.call(op.id, { ...example, ...own[op.id] }, op.own && op.kind !== 'read' ? {} : { 'dry-run': 'true' });
    if (r.status === 200) good++;
    else if (r.status >= 500 && r.body.error.code === 'crash') wrong.push(`${op.id}: ${JSON.stringify(r.body)}`);
    else if (r.status === 400 && /^Проверьте поля запроса/.test(r.body.error.message)) wrong.push(`${op.id}: ${r.body.error.message}`);
  }
  // Те же запросы от тех, кому это не открыто.
  await a.ok('apply_config', { doc: { parts: { roles: { storonniy: { name: 'Только ключи' } }, rights: { storonniy: { caps: ['agents'] } } } } });
  const nobody = await makeKey(t, await t.user({ roles: ['storonniy'], name: 'Посторонний' }), { scopes: Object.fromEntries(listScopes().map((s) => [s.id, { '*': 'remove' }])), extras: [] });
  const part = await makeKey(t, t.admin, { scopes: { bases: { [await t.id('bases', 'Записи')]: 'remove' }, processes: { [await t.id('processes', 'Обзвон')]: 'remove' } }, extras: [] });
  for (const [who, k] of [['посторонний', nobody], ['часть', part]] as const) for (const op of listOperations()) {
    if (APART.test(op.id)) continue;
    const example = { ...(op.example as Record<string, unknown> | undefined) };
    const named = Object.entries(example).filter(([n, v]) => v === NONE && real[n]).map(([n]) => n);
    for (const n of named) example[n] = real[n];
    const r = await k.call(op.id, { ...example, ...own[op.id] }, op.own && op.kind !== 'read' ? {} : { 'dry-run': 'true' });
    if (r.status >= 500 || (r.status === 200 && (named.length || own[op.id]))) wrong.push(`${op.id}, ${who}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  assert.deepEqual(wrong, []);
  // Остальным нужны ящик, модуль или прошлые смены: их отказ называет причину.
  assert.ok(good > 120, `удалось ${good}`);
});

test('пустой ввод и лишнее поле: ошибка называет поле и говорит, что сделать', async () => {
  const wrong: string[] = [];
  for (const op of listOperations()) {
    const known = key.call(op.id, { ...op.example, лишнее: 1 }, op.own && op.kind !== 'read' ? {} : { 'dry-run': 'true' });
    const extra = await known;
    if (/^channels\.(receive|status|change|address)$/.test(op.id)) assert.match(extra.body.error.message, /вызывает только модуль/);
    else if (extra.status !== 400 || !/лишнее: Такого поля у операции нет/.test(extra.body.error.message)) wrong.push(`${op.id}, лишнее поле: ${JSON.stringify(extra.body)}`);
    if (Object.keys(op.example ?? {}).length === 0 || (op.own && op.kind !== 'read')) continue;
    const empty = await key.call(op.id, {}, { 'dry-run': 'true' });
    if (empty.status >= 500 || /undefined|Неверные входные|Invalid/.test(JSON.stringify(empty.body.error ?? ''))) wrong.push(`${op.id}, пусто: ${JSON.stringify(empty.body)}`);
  }
  assert.deepEqual(wrong, []);
});

test('опечатка внутри вложенного объекта не проходит молча', () => {
  const loose: string[] = [];
  const walk = (n: unknown, id: string): void => {
    if (typeof n !== 'object' || n === null) return;
    if ('properties' in n && (n as { additionalProperties?: unknown }).additionalProperties !== false) loose.push(`${id}: ${Object.keys(n.properties as object).join()}`);
    for (const x of Object.values(n)) walk(x, id);
  };
  for (const op of listOperations()) walk(schemaOf(op.input, 'input'), op.id);
  assert.deepEqual(loose, []);
});
