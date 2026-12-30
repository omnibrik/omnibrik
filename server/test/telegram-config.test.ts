// Телеграм в документе настройки: круг выгрузка, пустая система, повтор; и операции для ИИ-агента.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef, Step } from '@crm/shared/process';
import type { TelegramPage } from '@crm/shared/telegram';
import { config } from '../src/config.ts';
import { connect, ok, publishDef, telegram, testApp, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

let [a, b]: TestApp[] = [];
let tg: Telegram;
let bot: FakeBot;
const url = config.publicUrl;
before(async () => {
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  a = await testApp();
  b = await testApp({ empty: true });
  bot = tg.bot(9001, 'team_bot');
});
after(async () => {
  await a?.close();
  await b?.close();
  await tg?.close();
  config.publicUrl = url;
});

test('боты, меню, группы и правила переносятся на пустую систему, повтор ничего не меняет', async () => {
  const c = a.admin;
  const team = await a.id('teams', 'Команда 1');
  const lead = await a.id('roles', 'lead');
  const id = await connect(a, bot, { name: 'Бот команды', teamId: team });
  const { id: groupId } = await ok(c.post('/telegram/groups', { botId: id, name: 'Отдел продаж' }));
  const say = { id: 'say', kind: 'action', action: 'telegram.send', inputs: { to: { value: 'group' }, groupId: { value: groupId }, text: { value: 'Новая: {{data.what}}' } } } as unknown as Step;
  const work = { id: 'work', kind: 'task', who: { kind: 'role', roleId: lead, team: 'any', pick: 'pool' }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as unknown as Step;
  const processId = await publishDef(a, [say, work], { form: [{ id: 'what', name: 'Что', type: 'text' }] } as Partial<ProcessDef>);
  const item = { command: '', roleIds: [], processId: null, reportId: null, text: '', sums: false };
  await ok(c.patch(`/telegram/bots/${id}`, { menu: [{ ...item, kind: 'start', name: 'Заявка', command: 'new', processId, roleIds: [lead] }, { ...item, kind: 'text', name: 'График', text: 'С 9 до 18' }], greeting: 'Привет' }));
  await ok(c.patch(`/telegram/groups/${groupId}`, { rules: [{ processId, stepIds: ['work'], events: ['step', 'late'] }] }));
  await ok(c.put('/telegram/settings', { must: ['late'], details: [processId] }));

  const doc = await ok(c.post('/config/export'));
  const text = JSON.stringify(doc.parts);
  for (const x of [bot.token, id, groupId, processId, team, lead]) assert.ok(!text.includes(x), x);
  const [botKey] = Object.keys(doc.parts.telegramBots);
  const [groupKey] = Object.keys(doc.parts.telegramGroups);
  assert.equal(doc.parts.telegramGroups[groupKey].bot, `telegramBots.${botKey}`);
  assert.equal(doc.parts.telegramBots[botKey].menu[0].roles[0], 'roles.lead');
  assert.deepEqual(doc.parts.telegram.must, ['late']);
  const process = Object.values<any>(doc.parts.processes).find((p) => p.def.steps.some((s: any) => s.action === 'telegram.send'));
  assert.equal(process.def.steps[0].inputs.groupId.value, `telegramGroups.${groupKey}`);

  const body = { doc, publish: Object.keys(doc.parts.processes).map((k) => `processes.${k}`) };
  const p = await ok(b.admin.post('/config/plan', body));
  assert.deepEqual(p.problems, []);
  await ok(b.admin.post('/config/apply', { ...body, stamp: p.stamp }));
  await b.settle();
  const again = await ok(b.admin.post('/config/export'));
  for (const part of ['telegramBots', 'telegramGroups', 'telegram']) assert.deepEqual(again.parts[part], doc.parts[part], part);
  assert.deepEqual((await ok(b.admin.post('/config/plan', { ...body, doc }))).changes, []);
  const page = await ok<TelegramPage>(b.admin.get('/telegram'));
  assert.deepEqual([page.bots[0].hasToken, page.groups[0].chat, page.bots[0].menu.length], [false, null, 2]);

  // Токен вписывают на месте, и это тот же бот из документа.
  const other = tg.bot(9002, 'copy_bot');
  await ok(b.admin.patch(`/telegram/bots/${page.bots[0].id}`, { token: other.token }));
  assert.equal((await ok<TelegramPage>(b.admin.get('/telegram'))).bots[0].username, 'copy_bot');

  // Удаление документом и возврат.
  const less = structuredClone(doc);
  delete less.parts.telegramGroups[groupKey];
  const wrong = await ok(c.post('/config/plan', { doc: { ...less, remove: [`telegramGroups.${groupKey}`] } }));
  assert.ok(wrong.problems.length, 'в группу пишет процесс');
});
