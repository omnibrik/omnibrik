// Страховой агент: расчёт, оформление, продление, взнос, комиссия и страховой случай под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { due, figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const office = async (): Promise<Stand> => { const x = await Stand.of('insurance', ['insurer', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });
const policy = async (s: Stand, n = 0) => (await s.rows('policies'))[n].data;
const PAPER = { ib_firm: 'Волна', ib_no: 'A-100', ib_from: day(0), ib_until: day(364), ib_price: 80_000_00, ib_fee: 12_000_00, ib_due: day(10) };

test('от заявки до продления: полис оформлен, за месяц до конца задача, новый заполнен данными прошлого, комиссия в финансах один раз', async () => {
  const s = await office();
  const { insurer, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.link('policy_lead', { il_name: 'Ким', il_phone: '+77010000001', il_kind: 'car', il_what: 'Седан, 2022 год', il_from: 'advice' })).status, 200);
  assert.deepEqual([(await policy(s)).ip_name, (await policy(s)).ip_status, (await policy(s)).ip_who], ['Авто: Ким', 'ask', insurer.id]);
  await s.done(insurer, 'звонит по заявке: Ким', { il_said: 'talk', il_day: day(1) });
  const [{ id }] = await s.rows('policies');
  await due(s, 'policies', id, 'ip_day');
  // Сейчас застрахован у других: система напомнит в тот день.
  await s.done(insurer, 'отправляет варианты или узнаёт, что решили: Авто: Ким', { iq_said: 'next', iq_day: day(200) });
  assert.equal((await policy(s)).ip_day, day(200));
  await due(s, 'policies', id, 'ip_day');
  await s.done(insurer, 'отправляет варианты', { iq_said: 'make' });
  // Даты перепутали: задача возвращается с подсказкой.
  await s.done(insurer, 'оформляет полис', { ...PAPER, ib_until: day(-3) });
  assert.match((await s.task(insurer, 'оформляет полис')).title, /раньше первого/);
  await s.done(insurer, 'оформляет полис', PAPER);
  // Год почти прошёл.
  await s.move('policies', id, 'ip_until', day(20));
  assert.deepEqual([(await policy(s)).ip_status, (await policy(s)).ip_firm, (await policy(s)).ip_until, (await policy(s)).ip_due], ['on', 'Волна', day(20), day(10)]);
  assert.equal((await s.rows('clients'))[0].data.ip_count, 1);

  // Полис на двадцать дней: внесли поздно, но задача продлить пришла сразу. Думает, потом согласился.
  await s.tick();
  await s.done(insurer, 'предлагает продлить: Авто: Ким', { ir_said: 'later', ir_day: day(5) });
  assert.deepEqual(await s.tasks(insurer), []);
  await wake(s);
  await s.done(insurer, 'предлагает продлить', { ir_said: 'yes' });
  assert.deepEqual((await s.rows('policies')).map((r) => r.data.ip_status), ['next', 'make']);
  const fresh = await policy(s, 1);
  assert.deepEqual([fresh.ip_client, fresh.ip_firm, fresh.ip_from, fresh.ip_price, fresh.ip_who], [(await policy(s)).ip_client, 'Волна', day(21), 80_000_00, insurer.id]);
  await s.done(insurer, 'оформляет полис', { ...PAPER, ib_from: fresh.ip_from, ib_until: fresh.ip_until, ib_fee: 0, ib_due: undefined });
  assert.equal((await policy(s, 1)).ip_status, 'on');

  // Комиссия не пришла: сверяет управляющий. Агент отметку о комиссии сам не ставит.
  const row = (await s.rows('policies'))[0];
  assert.notEqual((await insurer.patch(`/rows/${id}`, { version: row.version, data: await s.keyed('policies', { ip_got: true }) })).status, 200);
  await s.move('policies', id, 'ip_due', day(-2));
  await s.tick();
  await s.done(owner, 'сверяет комиссию с компанией Волна', { iz_said: 'got', iz_sum: 11_500_00 });
  assert.deepEqual(await s.money(), [['income', 11_500_00]]);
  await s.edit('policies', id, { ip_no: 'A-101' }, owner);
  assert.equal((await s.money()).length, 1);
  assert.notEqual((await insurer.get('/finance/operations')).status, 200);
  assert.deepEqual(await s.broken(), []);

  assert.deepEqual(Object.keys(await screens(s, insurer)), ['Мои полисы']);
  assert.ok('Страхование сегодня' in (await screens(s, owner)));
  assert.deepEqual(Object.keys(await figures(insurer)).sort(), ['Почему уходят от нас', 'Продлили и потеряли']);
  assert.deepEqual((await figures(owner))['Комиссия по страховым компаниям'].rows.map((r) => [r.label, ...r.cells.map((c) => c[0]?.v ?? 0)]), [['Волна', 11_500, 0]]);
});

test('вносим готовый полис: взнос не забыт, не продлил это причина, чужие полисы закрыты', async () => {
  const s = await office();
  const { insurer } = s.as;
  await s.start('policy_new', { im_name: 'Дана', im_phone: '+77010000002', im_kind: 'home', im_what: 'Абая 10', im_how: 'make' }, insurer);
  await s.done(insurer, 'оформляет полис: Жильё: Дана', { ...PAPER, ib_until: day(300), ib_part: day(3), ib_part_sum: 20_000_00 });
  const second = await s.t.user({ roles: ['insurer'], name: 'Вера' });
  for (const base of ['clients', 'policies']) assert.deepEqual(await s.rows(base, second), [], base);
  // Тот же клиент у второго агента остаётся за первым.
  await s.start('policy_new', { im_name: 'Дана', im_phone: '+77010000002', im_kind: 'trip', im_how: 'ask', im_day: day(4) }, second);
  assert.deepEqual([(await s.rows('clients')).length, (await policy(s, 1)).ip_who], [1, insurer.id]);

  await s.tick();
  await s.done(insurer, 'напоминает клиенту о взносе: Жильё: Дана');
  await s.done(insurer, 'проверяет, что взнос оплачен', { ix_said: 'paid', ix_next: day(4) });
  assert.equal((await policy(s)).ip_part, day(4));
  const line = letters();
  await s.tick();
  assert.match(line.sent[0].text, /^Здравствуйте! До .* нужно оплатить взнос по полису: 20/);
  line.off();
  await s.done(insurer, 'проверяет, что взнос оплачен', { ix_said: 'paid' });
  assert.equal((await policy(s)).ip_part ?? null, null);

  const [{ id }] = await s.rows('policies');
  await s.move('policies', id, 'ip_until', day(25));
  await s.tick();
  assert.notEqual((await insurer.post(`/tasks/${(await s.task(insurer, 'предлагает продлить')).id}/complete`, { data: { ir_said: 'no' } })).status, 200, 'без причины не закрыть');
  await s.done(insurer, 'предлагает продлить', { ir_said: 'no', ir_why: 'price' });
  assert.deepEqual([(await policy(s)).ip_status, (await policy(s)).ip_why], ['off', 'price']);
  assert.deepEqual(await s.broken(), []);
});

test('страховой случай: по ссылке и от агента, документы к сроку, решение дошло до клиента, подробностей в уведомлениях нет', async () => {
  const s = await office();
  const { insurer, owner } = s.as;
  await s.start('policy_new', { im_name: 'Марат', im_phone: '+77010000003', im_kind: 'car', im_how: 'make' }, insurer);
  await s.done(insurer, 'оформляет полис', { ...PAPER, ib_until: day(300) });
  const [mine] = await s.rows('policies');
  assert.equal((await s.link('claim_link', { ik_name: 'Марат', ik_phone: '+77010000003', ik_when: day(0), ik_what: 'Перелом руки в аварии' })).status, 200);
  const one = async () => (await s.rows('claims'))[0].data;
  assert.deepEqual([(await one()).ic_name, (await one()).ic_status, (await one()).ic_who, (await one()).ic_client], ['Случай: Марат', 'new', insurer.id, mine.data.ip_client]);
  assert.ok(![...(await s.requests()).map((r) => r.title), ...(await s.tasks(insurer)).map((x) => x.title), ...(await s.notices(insurer))].some((x) => x.includes('Перелом')));
  await s.done(insurer, 'звонит клиенту и объясняет, что делать', { ia_policy: [mine.id], ia_until: day(5), ia_docs: 'Справка' });
  assert.deepEqual([(await one()).ic_status, (await one()).ic_until, (await one()).ic_policy], ['docs', day(5), [mine.id]]);
  await s.done(insurer, 'собирает документы и подаёт в компанию', { ia_sent: 'no', ia_more: 'Фото документов', ia_day: day(2) });
  assert.equal((await one()).ic_docs, 'Фото документов');
  await wake(s);
  await s.done(insurer, 'Не хватает: Фото документов', { ia_sent: 'yes' });
  assert.equal((await one()).ic_status, 'sent');
  await s.done(insurer, 'узнаёт решение компании', { ia_said: 'wait', ia_next: day(7) });
  await wake(s);
  await s.done(insurer, 'узнаёт решение компании', { ia_said: 'paid', ia_sum: 150_000_00 });
  assert.deepEqual([(await one()).ic_status, (await one()).ic_paid], ['paid', 150_000_00]);
  await s.done(insurer, 'сообщает клиенту о выплате');
  // Агент записал случай сам, компания отказала: клиенту это объясняет человек, а не письмо.
  await s.add('claims', { ic_name: 'Залили квартиру', ic_client: mine.data.ip_client, ic_when: day(0) }, insurer);
  await s.done(insurer, 'звонит клиенту и объясняет, что делать: Залили квартиру', { ia_until: day(3) });
  await s.done(insurer, 'собирает документы', { ia_sent: 'yes' });
  await s.done(insurer, 'узнаёт решение компании', { ia_said: 'no' });
  await s.done(insurer, 'объясняет клиенту отказ');
  assert.equal((await s.rows('claims'))[1].data.ic_status, 'no');
  // Выплата клиенту это не деньги агентства.
  assert.deepEqual([await s.money(), (await s.rows('claims', owner)).length], [[], 2]);
  assert.deepEqual(await s.broken(), []);
});

test('случай от незнакомого телефона: агент видит, куда звонить, и открывает карточку клиента', async () => {
  const s = await office();
  const { insurer } = s.as;
  assert.equal((await s.link('claim_link', { ik_name: 'Марат', ik_phone: '+77010000099', ik_when: day(0), ik_what: 'Разбили стекло' })).status, 200);
  assert.match((await s.task(insurer, 'звонит клиенту и объясняет')).title, /Случай: Марат, .*77010000099/);
  assert.deepEqual((await s.rows('clients', insurer)).map((r) => r.data.cl_name), ['Марат']);
  // Тот же клиент без ответственного, например из старой таблицы: его тоже отдают агенту.
  await s.t.sql`update rows set owner_id = null where base_id = ${await s.base('clients')}`;
  await s.link('claim_link', { ik_name: 'Марат', ik_phone: '+77010000099', ik_when: day(0), ik_what: 'Ещё раз' });
  assert.equal((await s.rows('clients', insurer)).length, 1);
  assert.deepEqual(await s.broken(), []);
});

test('короткий полис продлевать не просят, кончившийся не принимают, срок нового как у прошлого, исправленная комиссия доходит до финансов', async () => {
  const s = await office();
  const { insurer, owner } = s.as;
  const make = async (kind: string, name: string, phone: string, dates: object, fee = 0) => {
    await s.start('policy_new', { im_name: name, im_phone: phone, im_kind: kind, im_how: 'make' }, insurer);
    await s.done(insurer, `оформляет полис`, { ib_firm: 'Щит', ib_price: 10_000_00, ib_fee: fee, ...(fee ? { ib_due: day(5) } : {}), ...dates });
    return (await s.rows('policies')).at(-1)!.id;
  };
  const trip = await make('trip', 'Анна', '+77010000011', { ib_from: day(0), ib_until: day(6) });
  await s.tick();
  assert.deepEqual(await s.tasks(insurer), []);
  await s.move('policies', trip, 'ip_until', day(-1));
  await wake(s);
  assert.equal((await s.rows('policies'))[0].data.ip_status, 'over');
  // Полис, который кончился вчера, не вносят: продлить его уже нельзя.
  await s.start('policy_new', { im_name: 'Олег', im_email: 'oleg@example.com', im_kind: 'car', im_how: 'make' }, insurer);
  const yesterday = { ib_firm: 'Щит', ib_from: day(-180), ib_until: day(-1), ib_price: 10_000_00, ib_fee: 1_000_00, ib_due: day(5) };
  await s.done(insurer, 'оформляет полис', yesterday);
  await s.done(insurer, 'или уже прошёл', { ...yesterday, ib_until: day(3) });
  const old = (await s.rows('policies')).at(-1)!;
  await s.tick();
  await s.done(insurer, 'предлагает продлить', { ir_said: 'yes' });
  const next = (await s.rows('policies')).at(-1)!.data;
  const months = Math.round((Date.parse(next.ip_until) - Date.parse(day(3))) / 86_400_000 / 30.4368);
  assert.deepEqual([next.ip_from, months], [day(4), 6]);
  // Комиссию отметили, потом нашли ошибку в сумме.
  await s.edit('policies', old.id, { ip_got: true });
  assert.deepEqual(await s.money(), [['income', 1_000_00]]);
  await s.edit('policies', old.id, { ip_fee: 800_00 });
  await s.done(owner, 'исправляет комиссию', { iw_done: true });
  assert.equal((await s.rows('policies')).find((r) => r.id === old.id)!.data.ip_booked, 800_00);
  assert.deepEqual(await s.broken(), []);
});
