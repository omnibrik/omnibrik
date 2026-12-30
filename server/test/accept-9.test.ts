// Приёмка, пункт 9. Зарплатная ведомость проходит тимлида, HR и финансиста. Без решения финдиректора выплату отметить нельзя.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { decide, hire, lead, mine, ok, only, request, shut, start, testApp, work, type Client, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [boss, hr, finance, findir, anna, boris]: Person[] = [];
let account = '';
let id = '';
const today = new Date();
/** Процесс собирает прошлый месяц, какой бы сегодня ни был. */
const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const usd = (n: number) => n * 100;
const sheet = async (who: Client = finance) => ok(who.get(`/finance/payrolls/${month}`));
const status = async () => (await sheet()).payroll.status;
const salary = async () => (await ok(finance.get('/finance/operations'))).items.filter((o: any) => o.kind === 'expense').map((o: any) => o.amount);
/** Карточку и ставку ведёт HR, как на экране сотрудника. */
const pay = async (who: Person, rate: string) => {
  const { id: card } = await ok(hr.post(`/users/${who.id}/card`));
  const { row } = await ok(hr.get(`/rows/${card}`));
  await ok(hr.patch(`/rows/${card}`, { version: row.version, data: { st_rate: rate, st_hired: '2020-01-01' } }));
};
before(async () => {
  t = await testApp();
  hr = await hire(t, 'Анна Кадры', ['hr']);
  [boss, finance, findir] = [await hire(t, 'Тимлид', ['lead'], 'Команда 1'), await hire(t, 'Финансист', ['finance']), await hire(t, 'Финдиректор', ['findir'])];
  // Сотрудников нанимает уже HR, а не администратор.
  [anna, boris] = [await hire(t, 'Анна Джун', ['junior'], 'Команда 1', hr), await hire(t, 'Борис Джун', ['junior'], 'Команда 1', hr)];
  await lead(t, 'Команда 1', boss);
  await ok(findir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  account = await t.id('accounts', 'Основной');
  await pay(anna, '2000');
  await pay(boris, '1500');
  await ok(boss.post('/finance/accruals', { userId: anna.id, kind: 'bonus', amount: '100', month, comment: 'За скорость' }));
  await ok(boss.post('/finance/accruals', { userId: boris.id, kind: 'penalty', amount: '50', month, comment: 'Опоздал' }));
});
after(() => t.close());
const TOTAL = usd(2000 + 100 + 1500 - 50);

test('ведомость собралась сама, тимлид и HR проверяют одновременно, каждый свою часть', async () => {
  id = await start(finance, await t.id('processes', 'payroll'));
  await t.settle();
  const s = await sheet();
  const of = (who: Person) => s.people.find((p: any) => p.userId === who.id)?.total;
  assert.deepEqual([s.payroll.status, s.total, s.people.length, of(anna), of(boris)], ['review', TOTAL, 2, usd(2100), usd(1450)]);
  assert.deepEqual([(await mine(boss, id)).length, (await mine(hr, id)).length, (await mine(finance, id)).length, (await mine(findir, id)).length], [1, 1, 0, 0]);
  // Тимлид видит премии своих людей, но не оклады.
  const seen = await sheet(boss);
  assert.ok(!JSON.stringify(seen).includes(String(usd(2000))) && seen.total === null, 'окладов в ответе тимлиду нет');
  await decide(t, boss, id, true, '', { pr_lead_note: 'Верно' });
  assert.equal((await mine(finance, id)).length, 0, 'финансист ждёт и HR');
  await work(t, hr, id, {});
});

test('пока финдиректор не решил, выплату не отметить ни одним путём', async () => {
  const { payroll } = await sheet();
  const refuse = async (when: string) => {
    for (const who of [finance, boss, hr, anna]) {
      const x = await who.post(`/finance/payrolls/${payroll.id}/pay`, { accountId: account });
      assert.ok([403, 409].includes(x.status), `${when}: выплата ответила ${x.status}`);
      await shut(who.post(`/finance/payrolls/${payroll.id}/approve`, { rev: (await sheet()).payroll.rev }), `${when}: чужое утверждение`);
    }
    // Утвердить может только финдиректор, но выплатить неутверждённое не может и он.
    assert.ok([403, 409].includes((await findir.post(`/finance/payrolls/${payroll.id}/pay`, { accountId: account })).status));
    assert.deepEqual([await status(), await salary()], ['review', []], when);
  };
  await refuse('финансист ещё сверяет');
  await work(t, finance, id, { pr_total: '3 550' });
  const task = await only(t, findir, id);
  await refuse('ждёт финдиректора');
  for (const who of [finance, boss, hr]) await shut(who.post(`/tasks/${task.id}/decide`, { ok: true }), 'решить за финдиректора');
  // Отказ возвращает финансисту с причиной, и платить по-прежнему нечем.
  await decide(t, findir, id, false, 'Проверьте штраф Бориса');
  assert.equal((await ok(finance.get(`/tasks/${(await only(t, finance, id)).id}`))).returnedWith, 'Проверьте штраф Бориса');
  await refuse('после отказа');
});

test('финдиректор утвердил, финансист выплатил: один расход, у людей расчётные листки, в отчёте та же сумма', async () => {
  await work(t, finance, id, { pr_total: '3 550' });
  await decide(t, findir, id, true);
  assert.deepEqual([await status(), await salary()], ['approved', []], 'утверждение ещё не выплата');
  await work(t, finance, id, {});
  assert.deepEqual([await status(), await salary(), (await request(finance, id)).status], ['paid', [TOTAL], 'done']);
  assert.equal((await finance.post(`/finance/payrolls/${(await sheet()).payroll.id}/pay`, { accountId: account })).status, 409, 'второй раз не выплатить');
  assert.deepEqual(await salary(), [TOTAL]);

  const now = new Date().toISOString().slice(0, 7);
  const report = await ok(findir.get(`/finance/cashflow?from=${now}&to=${now}`));
  assert.deepEqual(report.rows.map((r: any) => [r.name, r.total]), [['Зарплата', TOTAL]]);
  const slip = (await ok(anna.get('/finance/mine'))).slips[0];
  assert.deepEqual([slip.status, slip.item.total], ['paid', usd(2100)]);
  await shut(anna.get(`/finance/payrolls/${(await sheet()).payroll.id}/people/${boris.id}`), 'чужой листок');
});
