// Карта полноты: у каждого меняющего маршрута есть решение, как то же самое делает ИИ-агент.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
import { changingRoutes, covered, coverProblems, type Known } from '../src/core/coverage.ts';
import { listOperations } from '../src/core/operations.ts';
import { TOOLS } from '../src/modules/agent/server.ts';
import { configParts } from '../src/modules/config/registry.ts';
import { agent, testApp, type AgentClient, type TestApp } from './agent-kit.ts';

let t: TestApp;
let a: AgentClient;
let known: Known;
before(async () => {
  t = await testApp();
  a = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  known = { ops: new Set(listOperations().map((o) => o.id)), parts: new Set(configParts().map((p) => p.key)), tools: new Set(TOOLS.map((x) => x.name)) };
});
after(() => t.close());

test('у каждого маршрута, который что-то меняет, есть решение', () => {
  const routes = changingRoutes(t.app);
  assert.ok(routes.length > 300, `маршрутов: ${routes.length}`);
  const problems = coverProblems(routes, known);
  assert.ok(!problems.length, `\n\n${problems.join('\n\n')}\n`);
});

test('новый маршрут без решения роняет проверку и объясняет, что сделать', () => {
  const text = coverProblems([...changingRoutes(t.app), 'POST /warehouse/move'], known).find((x) => x.includes('POST /warehouse/move'));
  assert.ok(text);
  assert.match(text, /coverRoutes/);
  assert.doesNotMatch(text, /POST \/users\b/);
});

test('«Что я могу» собрано из операций, настройки и причин', async () => {
  const text = await a.ok('get_guide', { topic: 'abilities' });
  assert.match(text, /Полный доступ/);
  assert.match(text, /people\.create/);
  assert.match(text, /bases \(Базы\)/);
  for (const [, c] of covered()) if ('human' in c) assert.ok(text.includes(c.human), c.human);
  assert.doesNotMatch(text, /\(спросит человека\)/);
  const asking = await agent(t, t.admin, { full: fullAccess() });
  assert.match(await asking.ok('get_guide', { topic: 'abilities' }), /money\.add [^;]*\(спросит человека\)/);
});

/** Первые найденные действия по фразе. */
const top = async (query: string): Promise<string[]> => [...(await a.ok('find_operations', { query })).matchAll(/^(?:(?:read|write|run) ([a-z.]+):|Настройка системы: apply_config, раздел (\w+))/gm)].map((m) => m[1] ?? `config:${m[2]}`);
test('нужное находится по обычным словам', async () => {
  const ask: [string, string, number][] = [
    ['добавь сотрудника', 'people.create', 1], ['кто вчера менял выплаты', 'journal.find', 3], ['сколько денег на счетах', 'money.balances', 1], ['удали старую базу', 'config:bases', 2],
    ['поставь логотип', 'brand.logo', 1], ['верни удалённую базу', 'trash.restore', 3], ['Анна уходит в отпуск, кто её заменит', 'people.away', 2], ['уволь Петра', 'people.access', 2], ['человек забыл пароль', 'people.reset', 1],
    ['утверди часы за неделю', 'worktime.approve', 1], ['поправь Анне часы за вчера', 'worktime.fix', 2], ['отклони просьбу исправить время', 'worktime.decide', 2], ['начни мою смену', 'worktime.shift', 2],
    ['сделай статью обязательной для продавцов', 'knowledge.require', 1], ['кто не прочитал инструкцию', 'knowledge.readers', 2], ['верни прошлую версию статьи', 'knowledge.revert', 2], ['загрузи инструкции из Notion', 'knowledge.folder', 2],
    ['создай чат отдела', 'chats.create', 1], ['добавь Петра в чат', 'chats.change', 2], ['убери объявление', 'news.remove', 1], ['закрепи объявление', 'news.change', 1], ['кто прочитал объявление', 'news.readers', 1],
    ['почта не работает', 'mail.check', 1], ['отправь новому сотруднику приглашение', 'people.invite', 1], ['отпиши клиента от рассылки', 'mail.unsubscribe', 2],
    ['подключи почтовый ящик', 'config:mailboxes', 2], ['включи учёт рабочего времени', 'config:worktime', 2], ['настрой личный кабинет', 'config:cabinet', 1],
    ['раздай лиды менеджеру', 'issued.give', 3], ['начисли премию', 'payroll.accrue', 2], ['поменяй курс доллара', 'rates.set', 2], ['сделай новую роль', 'config:roles', 3], ['утверди зарплату', 'payroll.move', 3], ['напиши клиенту', 'messages.send', 3], ['add employee', 'people.create', 2],
  ];
  const wrong = [];
  for (const [query, id, place] of ask) {
    const found = await top(query);
    if (!found.slice(0, place).includes(id)) wrong.push(`«${query}»: нужно ${id}, а нашлось ${found.join(', ')}`);
  }
  assert.deepEqual(wrong, []);
});
