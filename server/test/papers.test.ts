// Документы по шаблону: содержимое файлов, номера, версии и права.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { PaperMade, PapersOf } from '@crm/shared/papers';
import { NO_BASE } from '@crm/shared/rights';
import { fileOf, makeDoc, ok, pdfPages, pdfText, publish, savePaper, shop, start, testApp, until, type Shop, type TestApp } from './papers-kit.ts';

let t: TestApp;
let s: Shop;
before(async () => {
  t = await testApp();
  s = await shop(t);
});
after(() => t.close());

test('счёт: кириллица, казахские буквы и знаки валют читаются из PDF, деньги и дата на языке шаблона', async () => {
  await s.item('Стол «Дуб»', 2, 1_250_050);
  await s.item('Доставка', 1, 9_900, 'RUB');
  await s.item('Лицензия', 1, 12_345, 'USD');
  await s.item('Знаки € £ ¥ ₴ ₹ ₫ №', 1, 100, 'EUR');
  const paperId = await savePaper(t, s.invoice());
  const d = await makeDoc(t.admin, { paperId, rowId: s.order });
  assert.equal(d.status, 'ready', d.error ?? '');
  assert.match(d.number, /^20\d\d-0001$/);
  assert.equal(d.title, `Счёт № ${d.number}`);
  const text = pdfText(await fileOf(t, d.pdf));
  for (const part of [`Счёт № ${d.number} от `, 'ИП Әлібек Қасымов', 'ИНН: 770012345678', 'Стол «Дуб»', '12 500,50 ₸', '99,00 ₽', '123,45 $', 'Знаки € £ ¥ ₴ ₹ ₫ №', 'Итого', '12 500,50 ₸ + 99,00 ₽ + 123,45 $ + 1,00 €', 'Двенадцать тысяч пятьсот тенге 50 тиын; Девяносто девять рублей 00 копеек; Сто двадцать три доллара США 45 центов; Один евро 00 центов', 'Страница 1 из 1']) assert.ok(text.includes(part), `нет «${part}» в:\n${text}`);

  const en = await savePaper(t, s.invoice({ lang: 'en', title: 'Invoice {{doc.no}}' }), 'Invoice');
  const e = pdfText(await fileOf(t, (await makeDoc(t.admin, { paperId: en, rowId: s.order })).pdf));
  for (const part of ['₸12,500.50', 'Twelve thousand five hundred tenge and 50 tiyn']) assert.ok(e.includes(part), `нет «${part}» в:\n${e}`);
});

test('двадцать счетов одновременно получают двадцать номеров подряд, а отменённый и несобранный номер не теряют', async () => {
  const paperId = await savePaper(t, s.invoice({ title: 'Счёт {{doc.no}}', number: { mask: 'СЧ-{year}-{no}', digits: 3, yearly: true, byCompany: false } }, [{ id: 'h', kind: 'heading', text: '{{doc.no}}', size: 'big', align: 'left' }]), 'Одновременно');
  const made = await Promise.all(Array.from({ length: 20 }, () => makeDoc(t.admin, { paperId, rowId: s.order })));
  const year = made[0].number.slice(3, 7);
  assert.deepEqual(made.map((d) => d.number).sort(), Array.from({ length: 20 }, (_, i) => `СЧ-${year}-${String(i + 1).padStart(3, '0')}`));
  assert.ok(made.every((d) => d.status === 'ready'));
  // Внутри файла тот же номер, что и в списке.
  assert.ok(pdfText(await fileOf(t, made[7].pdf)).startsWith(made[7].number));

  // Из текста не получается штрихкод: документ останется с понятной ошибкой, но его номер никому другому не достанется.
  const bad = s.invoice({ title: 'Код {{doc.no}}' }, [{ id: 'c', kind: 'code', type: 'ean13', text: `{{row.${s.orders.f.Номер}}}`, size: 30, caption: '', align: 'left' }]);
  const codeId = await savePaper(t, bad, 'Штрихкод');
  const failed = await makeDoc(t.admin, { paperId: codeId, rowId: s.order });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /EAN-13/);
  await ok(t.admin.patch(`/papers/${codeId}`, { def: { ...bad, blocks: [{ ...bad.blocks[0], text: '4600051000057' }] } }));
  const again = await ok<PaperMade>(t.admin.post(`/documents/${failed.id}/retry`));
  assert.deepEqual([again.status, again.number, again.paper.version], ['ready', failed.number, 2]);
  assert.equal((await makeDoc(t.admin, { paperId: codeId, rowId: s.order })).number.slice(-4), '0002');
});

test('таблица на 300 строк переходит на новые страницы, и шапка повторяется на каждой', async () => {
  const order = await s.orders.add({ Номер: 'Большой', Клиент: [s.client] });
  await t.sql`insert into rows (base_id, no, data) select ${s.items.id}, 10000 + i, jsonb_build_object(${s.items.f.Товар}::text, 'Товар ' || i, ${s.items.f.Заказ}::text, jsonb_build_array(${order}::text), ${s.items.f['Кол-во']}::text, i, ${s.items.f.Валюта}::text, 'KZT', ${s.items.f.Сумма}::text, 10000) from generate_series(1, 300) i`;
  const d = await makeDoc(t.admin, { paperId: await savePaper(t, s.invoice({ formats: ['pdf', 'word'] }), 'Большой счёт'), rowId: order });
  const pages = pdfPages(await fileOf(t, d.pdf));
  assert.ok(pages.length >= 8, `страниц ${pages.length}`);
  for (const [i, p] of pages.entries()) assert.ok(p.includes(`Страница ${i + 1} из ${pages.length}`) && (!/Товар \d/.test(p) || /№ Товар Кол- ?во Стоимость/.test(p)), p.slice(0, 300));
  const all = pages.join(' ');
  for (let i = 1; i <= 300; i++) assert.ok(all.includes(`Товар ${i} `), `пропала строка ${i}`);
  assert.ok(all.includes('30 000,00 ₸') && all.includes('Тридцать тысяч тенге 00 тиын'));
  assert.ok(d.word);
});

test('после правки шаблона прежний документ не меняется, новая версия это новый файл с тем же номером', async () => {
  const paperId = await savePaper(t, s.invoice({}, [{ id: 'h', kind: 'heading', text: 'Было {{doc.no}}', size: 'big', align: 'left' }]), 'Меняется');
  const first = await makeDoc(t.admin, { paperId, rowId: s.order });
  const bytes = await fileOf(t, first.pdf);
  await ok(t.admin.patch(`/papers/${paperId}`, { def: s.invoice({}, [{ id: 'h', kind: 'heading', text: 'Стало {{doc.no}}', size: 'big', align: 'left' }]) }));
  const second = await makeDoc(t.admin, { paperId, before: first.id });
  assert.deepEqual([second.number, second.edition, second.paper.version, first.paper.version], [first.number, 2, 2, 1]);
  assert.ok(pdfText(await fileOf(t, second.pdf)).startsWith('Стало'));
  assert.deepEqual(await fileOf(t, first.pdf), bytes);
  const { made } = await ok<PapersOf>(t.admin.get(`/papers/for?rowId=${s.order}`));
  assert.deepEqual(made.filter((d) => d.paper.id === paperId).map((d) => [d.edition, d.old, d.pdf]), [[2, false, second.pdf], [1, true, first.pdf]]);
  // Номер новой версии не потратил следующий.
  assert.match((await makeDoc(t.admin, { paperId, rowId: s.order })).number, /0002$/);
});

test('права: документ видит тот, кто видит строку; скрытое выходит с точками; закрытое автору поле в шаблон не попадёт', async () => {
  const masked = `row.${s.orders.f.Клиент}.${s.clients.f.Почта}`;
  const blocks = [{ id: 'p', kind: 'text' as const, text: `{{${masked}}}`, align: 'left' as const, size: 0 }];
  const paperId = await savePaper(t, s.invoice({}, blocks), 'С почтой');
  const closed = await makeDoc(t.admin, { paperId, rowId: s.order });
  const text = pdfText(await fileOf(t, closed.pdf));
  assert.ok(text.includes('•••') && !text.includes('client@example.com'), text);
  await ok(t.admin.patch(`/papers/${paperId}`, { def: s.invoice({ open: [masked] }, blocks) }));
  assert.ok(pdfText(await fileOf(t, (await makeDoc(t.admin, { paperId, rowId: s.order })).pdf)).includes('client@example.com'));

  const stranger = await t.user({ roles: ['junior'] });
  assert.equal((await stranger.get(`/documents/${closed.id}`)).status, 404);
  assert.equal((await stranger.get(`/files/${closed.pdf}`)).status, 404);
  assert.equal((await stranger.get(`/papers/for?rowId=${s.order}`)).status, 404);
  assert.equal((await stranger.post('/documents', { paperId, rowId: s.order })).status, 404);
  assert.equal((await stranger.get('/papers')).status, 403);

  // Роль видит заказы, но не меняет: документы ей открыты, а создать новый нельзя. И в шаблон она не вставит то, чего не видит сама.
  const look = { ...NO_BASE, view: 'all' };
  const [role] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('reader', 'Читатель') returning id`;
  for (const [object, id, rights] of [['cap', 'processes', true], ['base', s.orders.id, look], ['base', s.clients.id, { ...look, hidden: [s.clients.f.ИНН] }]] as const) await t.sql`insert into grants (role_id, object, object_id, rights) values (${role.id}, ${object}, ${id}, ${t.sql.json(rights as never)})`;
  const reader = await t.user({ roles: ['reader'] });
  assert.equal((await reader.get(`/files/${closed.pdf}`)).status, 200);
  const seen = await ok<PapersOf>(reader.get(`/papers/for?rowId=${s.order}`));
  assert.deepEqual([seen.can, seen.papers, seen.made.some((d) => d.id === closed.id)], [false, [], true]);
  assert.equal((await reader.post('/documents', { paperId, rowId: s.order })).status, 403);
  const refused = await reader.post('/papers', { name: 'Чужое', def: s.invoice({}, [{ id: 'p', kind: 'text', text: `{{row.${s.orders.f.Клиент}.${s.clients.f.ИНН}}}`, align: 'left', size: 0 }]) });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error.message, /не видно поле «ИНН»/);
});

test('шаг процесса кладёт файл в заявку и строку, а возврат на шаг даёт новую версию вместо второго документа', async () => {
  const paperId = await savePaper(t, s.invoice({ formats: ['pdf', 'word'] }), 'Из процесса');
  const processId = await publish(t, {
    form: [{ id: 'of', name: 'Заказ', type: 'link', linkBaseId: s.orders.id, required: true }],
    steps: [
      { id: 'doc', kind: 'paper', paperId, row: 'data.of', format: 'both', field: { id: 'file', name: 'Счёт', type: 'file' }, rowField: s.orders.f.Файлы, consent: null },
      { id: 'ok', kind: 'approval', who: { kind: 'starter' }, action: 'проверяет счёт {{step.doc.number}}', form: [], mode: 'one', due: null, reject: 'doc', watchers: [] },
    ],
  });
  const other = await s.orders.add({ Номер: 'Для процесса', Клиент: [s.client] });
  const id = await start(t.admin, processId, { data: { of: [other] } });
  await until(t, 'счёт готов и ждёт проверки', async () => (await t.sql`select 1 from tasks where request_id = ${id} and status = 'open'`).length === 1);
  const read = async () => (await t.sql<{ data: { file: string[] }; steps: { doc: { number: string } } }[]>`select data, steps from requests where id = ${id}`)[0];
  const before = await read();
  assert.equal(before.data.file.length, 2);
  assert.deepEqual((await s.orders.row(other)).Файлы, before.data.file);
  const [task] = await t.sql<{ id: string; title: string }[]>`select id, title from tasks where request_id = ${id} and status = 'open'`;
  assert.ok(task.title.includes(before.steps.doc.number), task.title);

  await ok(t.admin.post(`/tasks/${task.id}/decide`, { ok: false, comment: 'Не та дата' }));
  await until(t, 'счёт переделан', async () => (await t.sql`select 1 from documents where request_id = ${id} and status = 'ready'`).length === 2 && (await t.sql`select 1 from tasks where request_id = ${id} and status = 'open'`).length === 1);
  const after = await read();
  assert.equal(after.steps.doc.number, before.steps.doc.number);
  assert.notDeepEqual(after.data.file, before.data.file);
  // В поле строки стоит только новая версия, прежняя осталась в списке документов.
  assert.deepEqual((await s.orders.row(other)).Файлы, after.data.file);
  assert.equal((await ok<PapersOf>(t.admin.get(`/papers/for?requestId=${id}`))).made.length, 2);

  // Шаблон сломался после публикации: заявка останавливается с причиной, а «Повторить» собирает документ под тем же номером.
  await ok(t.admin.post(`/papers/${paperId}/archive`));
  const stuck = await start(t.admin, processId, { data: { of: [other] } });
  assert.match((await t.sql`select error from requests where id = ${stuck}`)[0].error, /в архиве/);
  await ok(t.admin.post(`/papers/${paperId}/restore`));
  await ok(t.admin.post(`/requests/${stuck}/retry`));
  await until(t, 'после повтора счёт готов', async () => (await t.sql`select 1 from tasks where request_id = ${stuck} and status = 'open'`).length === 1);
  const [{ number }] = await t.sql`select number from documents where request_id = ${stuck}`;
  assert.match(number, /0002$/);
});
