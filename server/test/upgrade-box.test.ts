// Коробка: CRM в Docker или в своей папке. Первый запуск на готовой базе и обновление кнопкой.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { boxStand, FIRST, NEXT, type BoxStand } from './box-kit.ts';

let b: BoxStand;
before(async () => { b = await boxStand(); });
after(() => b?.shut());

test('первый запуск на готовой базе: копия до перевода, данные на месте', async () => {
  b.image('1.2.0', FIRST);
  await b.up();
  assert.deepEqual([b.mark().own, b.mark().current, b.mark().off], ['1.2.0', '1.2.0', null]);
  const [copy] = b.backups();
  assert.deepEqual([copy.kind, copy.version], ['update', '0.0.0'], b.log());
  assert.ok(existsSync(resolve(b.dir, 'data/system/backups', copy.id, 'db.dump')));
  await b.login();
  assert.equal(await b.version(), '1.2.0');
  assert.equal((await b.call('GET', '/system')).managed, true, 'страница знает, что кнопка есть');
  await b.start();
});

test('кнопка «Обновить»: страница «Обновляемся», новая версия, прежние данные, перезапуск её не теряет', async () => {
  const job = await b.ask({ kind: 'update', file: await b.release('1.3.0', NEXT) });
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${b.log().slice(-3000)}`);
  assert.deepEqual([...b.seen].sort(), ['/ text/html; charset=utf-8 страница', '/api/me application/json; charset=utf-8 ответ программе']);
  assert.ok(b.said().some((x) => JSON.parse(x).first === false), 'во время перехода видно, что CRM уже работала: контейнер здоров');
  assert.equal(await b.version(), '1.3.0', 'вход не потерян');
  assert.equal(await b.status(), 'active');
  assert.equal(b.state().previous?.version, '1.2.0');
  await b.down();
  await b.up();
  assert.deepEqual([await b.version(), b.mark().own], ['1.3.0', '1.2.0'], 'образ старше, а работает поставленная кнопкой');
});

test('сразу через много версий: первое число другое, образ прежний, хватает той же кнопки', async () => {
  const job = await b.ask({ kind: 'update', file: await b.release('13.0.0', { ...NEXT, '2002_later.sql': 'create table later_extra (id int);' }) });
  assert.deepEqual([job.result, job.from, job.to], ['ok', '1.3.0', '13.0.0'], `${JSON.stringify(job.error)}\n${b.log().slice(-3000)}`);
  assert.deepEqual([await b.version(), b.mark().own, await b.status()], ['13.0.0', '1.2.0', 'active']);
});
