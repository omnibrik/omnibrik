// Коробка, когда всё идёт не так: ошибка в середине перехода, выключение сервера, чужая база на дороге.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { boxStand, FIRST, NEXT, type BoxStand } from './box-kit.ts';

let b: BoxStand;
before(async () => {
  b = await boxStand();
  b.image('1.2.0', FIRST);
  await b.up();
  await b.login();
  await b.start();
});
after(() => b?.shut());
/** На репетиции переход удаётся, на рабочей базе нет. */
const only = (what: string) => `do $$ begin if current_database() not like '%rehearsal' then ${what} end if; end $$;`;

test('чужая база с нужным именем: переход не начинается, базу никто не трогает', async () => {
  await b.root.unsafe(`create database ${b.names.old}`);
  const job = await b.ask({ kind: 'update', file: await b.release('1.3.0', NEXT) });
  assert.equal(job.result, 'failed');
  assert.match(JSON.stringify(job.error), /уже есть база/);
  assert.equal((await b.root`select 1 from pg_database where datname = ${b.names.old}`).length, 1);
  await b.root.unsafe(`drop database ${b.names.old}`);
});

test('просьба пришла, пока служба заканчивала прошлую: минуту она не ждёт', async () => {
  await b.ask({ kind: 'backup' });
  const asked = Date.now();
  const job = await b.ask({ kind: 'backup' });
  assert.equal(job.result, 'ok', JSON.stringify(job.error));
  assert.ok(Date.parse(job.startedAt) - asked < 30_000, `началась через ${Math.round((Date.parse(job.startedAt) - asked) / 1000)} с`);
});

test('ошибка в середине перехода: сама возвращается прежняя версия', async () => {
  const job = await b.ask({ kind: 'update', file: await b.release('1.3.1', { ...FIRST, '2001_bad.sql': only("raise exception 'не вышло';") }) });
  assert.equal(job.result, 'undone', b.log().slice(-3000));
  assert.match(JSON.stringify(job.error), /не вышло/);
  assert.deepEqual([await b.version(), await b.status(), b.mark().current], ['1.2.0', 'active', '1.2.0']);
});

test('сервер выключился в середине перехода: при запуске данные возвращаются на место', async () => {
  await b.ask({ kind: 'update', file: await b.release('1.3.2', { ...FIRST, '2001_slow.sql': `create table half (id int); ${only('perform pg_sleep(25);')}` }) }, false);
  await b.until('начался перевод', () => b.state()?.job?.stage === 'move');
  await b.until('прежняя база отложена', async () => (await b.root`select 1 from pg_database where datname = ${b.names.old}`).length);
  await b.kill();
  await b.up();
  assert.deepEqual([await b.version(), await b.status()], ['1.2.0', 'active']);
  assert.equal((await b.root`select 1 from pg_database where datname = ${b.names.old}`).length, 0);
  const [last] = b.history();
  assert.equal(last.result, 'undone', JSON.stringify(last));
});
