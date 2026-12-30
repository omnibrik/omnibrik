// Обновление целиком: копия, репетиция, переход, проверка, возврат при ошибке и возврат к прежней версии потом.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { restore, update } from '../../deploy/lib/flow.ts';
import { State } from '../../deploy/lib/hands.ts';
import { company, print, type Company } from './upgrade-kit.ts';

let b: Company;
before(async () => { b = await company(); });
after(() => b?.shut());

test('ошибка на репетиции: рабочую систему не останавливают', async () => {
  const file = await b.release('1.1.0', { '1000_bad.sql': 'create table half (id int); select 1 / 0;' });
  b.did.length = 0;
  const was = await print(b.sql());
  const job = await update(b.h, { file });
  assert.equal(job.result, 'failed', b.text().slice(-1500));
  assert.equal(job.stage, 'rehearse');
  assert.match(job.error!.text, /division by zero/);
  assert.deepEqual(b.did, [], 'ни остановки, ни закрытого входа');
  assert.equal(await print(b.sql()), was);
  assert.equal(await b.h.base.exists(b.h.names.trial), false, 'временная база убрана');
  assert.equal(readdirSync(b.h.paths.backups).length, 0, 'копия для репетиции больше не нужна');
});

test('ошибка в середине настоящего перехода возвращает прежнее состояние целиком', async () => {
  // На репетиции этот переход проходит: временная база называется иначе.
  const file = await b.release('1.1.1', { '1000_real.sql': `create table half (id int); do $$ begin if current_database() not like '%trial' then raise exception 'не вышло'; end if; end $$;` });
  b.did.length = 0;
  const was = await print(b.sql());
  const job = await update(b.h, { file });
  assert.equal(job.result, 'undone', b.text().slice(-1500));
  assert.match(job.error!.text, /не вышло/);
  assert.deepEqual(b.did, ['close', 'stop', 'stop', 'use 1.0.0', 'start 1.0.0', 'open']);
  assert.equal(await print(b.sql()), was);
  assert.equal(await b.h.base.exists(b.h.names.old), false);
  assert.equal((await b.call('GET', '/me')).login, 'admin', 'прежняя версия работает, вход не потерян');
});

test('переход, который теряет данные, останавливает проверка', async () => {
  const file = await b.release('1.1.2', { '1000_loss.sql': 'delete from tasks;' });
  const job = await update(b.h, { file });
  assert.equal(job.result, 'failed');
  assert.match(JSON.stringify(job.error), /Поменялось число записей.*tasks/);
});

test('удачное обновление: начатая заявка доходит до конца, права, остатки и строки прежние', async () => {
  const file = await b.release('1.2.0', { '1000_wish.sql': `create table extra (id int primary key); insert into extra values (7);` });
  const { measure: was } = await b.h.run<any>('1.0.0', b.h.names.main, ['measure']);
  // Отменённое обновление оставило свою копию: с ней спокойнее, пока причина не найдена.
  const before = (await new State(b.h).backups()).map((x) => x.id);
  assert.equal(before.length, 1);
  b.did.length = 0;
  const job = await update(b.h, { file, by: 'Анна' });
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${b.text().slice(-1500)}`);
  assert.deepEqual(b.did, ['close', 'stop', 'use 1.2.0', 'start 1.2.0', 'open'], 'вход открывается после проверки');
  assert.ok(job.report!.length >= 8 && job.report!.every((x) => x.ok));
  const s = await new State(b.h).load();
  assert.equal(s.version, '1.2.0');
  assert.equal(s.previous?.version, '1.0.0');
  const { measure: now } = await b.h.run<any>('1.2.0', b.h.names.main, ['measure']);
  for (const k of ['rows', 'requests', 'balances', 'people', 'grants', 'processes']) assert.deepEqual(now[k], was[k], k);
  await b.finish('two');
  assert.equal(await b.status(), 'done');
  const made = (await new State(b.h).backups()).filter((x) => !before.includes(x.id));
  assert.deepEqual(made.map((x) => [x.kind, x.version]), [['update', '1.0.0']], `осталась копия, сделанная в миг обновления\n${b.text().slice(-1500)}`);
});

test('вернуть прежнюю версию: сделанное после обновления пропадает, но остаётся в копии', async () => {
  const { previous } = await new State(b.h).load();
  assert.equal(await b.status(), 'done');
  const job = await restore(b.h, { backup: previous!.backup, version: previous!.version });
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${b.text().slice(-1500)}`);
  assert.equal((await new State(b.h).load()).version, '1.0.0');
  assert.equal(await b.status(), 'active', 'заявка снова ждёт второй задачи');
  assert.equal((await b.sql()`select 1 from pg_class where relname = 'extra'`).length, 0);
  await b.login();
  await b.finish('two');
  assert.equal(await b.status(), 'done');
  const [saved] = await new State(b.h).backups();
  assert.deepEqual([saved.kind, saved.version], ['restore', '1.2.0']);
});
