// Деньги людям: пока хозяин не назначил процент, никому ничего не начисляется, а о двойной оплате одного и того же говорят и процесс, и «Мотивация».
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { emptyCommission, type RuleOptions, type RuleRow } from '@crm/shared/motivation';
import { checkDef } from '@crm/shared/publish';
import type { SightWorld } from '@crm/shared/sight-check';
import { loadUser } from '../src/core/access.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { ok, Stand } from './business-kit.ts';

let s: Stand;
after(() => s?.close());

test('ни один шаблон не начисляет людям процент сам', () => {
  for (const b of BUILTIN) for (const [key, r] of Object.entries((b.parts().commissionRules ?? {}) as Record<string, { active: boolean; rate?: number; rates?: unknown[] }>)) {
    assert.deepEqual([r.active, r.rate ?? 0, r.rates ?? []], [false, 0, []], `${b.id}: ${key}`);
  }
  // Процент у услуги в примерах тоже пуст: его вписывает хозяин.
  for (const b of BUILTIN) for (const rows of Object.values(b.examples ?? {})) assert.ok(!rows.some((r) => 'sv_share' in r || 'grp_pay' in r), b.id);
});

test('правило комиссии за визит и процесс «Процент с визита» платят за одно и то же: об этом предупреждают с обеих сторон', async () => {
  s = await Stand.of('salon', ['desk', 'owner']);
  const { t } = s;
  const { access } = (await loadUser(t.sql, t.admin.id))!;
  const said = async (key: string) => {
    const id = await s.process(key);
    const [{ draft }] = await t.sql`select draft from processes where id = ${id}`;
    return checkDef(draft, await loadWorld(t.sql, access, id)).issues.filter((i) => /дважды/.test(i.text));
  };
  const [close, share, again] = [await s.process('visit_close'), await s.process('visit_share'), await s.process('visit_again')];
  assert.deepEqual([await said('visit_close'), await said('visit_share')], [[], []], 'правил нет, и предупреждать не о чем');

  // В конструкторе правила видно, кто уже платит за то же самое. У процесса, который записей не трогает, этого нет.
  const { processes } = await ok<RuleOptions>(t.admin.get('/motivation/options'));
  const paid = (id: string) => processes.find((p) => p.id === id)!.paid ?? [];
  assert.deepEqual([paid(close), paid(share), paid(again)], [['Процент с визита'], ['Процент с визита'], []]);

  // Выключенное правило без ставки сохраняется, но не включается, а включить сразу без ставки нельзя.
  const def = { ...emptyCommission(), processes: [close], who: 'step', steps: ['bf_mark'], of: ['data.bf_sum'] };
  assert.equal((await t.admin.post('/motivation/rules', { name: 'Мастеру за визит', def, ready: true })).status, 400);
  const { id } = await ok(t.admin.post('/motivation/rules', { name: 'Мастеру за визит', def }));
  const rule = async () => (await ok<RuleRow[]>(t.admin.get('/motivation/rules'))).find((r) => r.id === id)!;
  assert.deepEqual([(await rule()).broken, (await rule()).rateless], [null, true]);
  assert.match((await rule()).warn!, /«Процент с визита» уже сам начисляет/);
  assert.equal((await t.admin.post(`/motivation/rules/${id}/on`)).status, 400);
  assert.deepEqual(await said('visit_close'), [], 'выключенное правило не платит');

  await ok(t.admin.patch(`/motivation/rules/${id}`, { def: { ...def, rate: 40 } }));
  await ok(t.admin.post(`/motivation/rules/${id}/on`));
  // Включённому правилу ставку убрать нельзя.
  assert.equal((await t.admin.patch(`/motivation/rules/${id}`, { def })).status, 400);
  const [one, two, three] = [await said('visit_close'), await said('visit_share'), await said('visit_again')];
  assert.deepEqual([one.length, two.length, three.length], [1, 1, 0]);
  assert.ok([...one, ...two].every((i) => i.warn), 'публиковать можно');
  assert.match(one[0].text, /«Мастеру за визит» платит за этот процесс, а за это же сам начисляет процесс «Процент с визита»/);
  assert.deepEqual([one[0].stepId, two[0].stepId], ['start', 'bs_money']);
  // Браузер узнаёт то же самое ещё до публикации.
  const { pay } = await ok<SightWorld>(t.admin.get(`/processes/${close}/sight`));
  assert.deepEqual([pay!.rules.map((r) => r.name), pay!.others.map((p) => p.name)], [['Мастеру за визит'], ['Процент с визита']]);

  // Правило на весь вид процессов платит и за сам «Процент с визита».
  await ok(t.admin.patch(`/motivation/rules/${id}`, { def: { ...def, rate: 40, processes: [], kinds: [(await t.sql`select kind_id from processes where id = ${close}`)[0].kind_id] } }));
  assert.equal((await said('visit_share')).length, 1);
  await ok(t.admin.post(`/motivation/rules/${id}/archive`));
  assert.deepEqual(await said('visit_close'), []);
});
