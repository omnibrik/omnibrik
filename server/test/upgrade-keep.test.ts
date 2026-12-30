// Служба обновлений: прерванный переход, проверка копий, просьбы из CRM, переход через несколько версий.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { Meta } from '../../deploy/lib/backup.ts';
import { backup, repair, restore } from '../../deploy/lib/flow.ts';
import { State } from '../../deploy/lib/hands.ts';
import { tend } from '../../deploy/lib/tend.ts';
import { databaseUrl } from '../src/config.ts';
import { connect, migrate } from '../src/db.ts';
import { company, print, type Company } from './upgrade-kit.ts';

let b: Company;
before(async () => { b = await company(); });
after(() => b?.shut());

test('сервер выключился посреди перехода: следующий запуск возвращает прежнее', async () => {
  const was = await print(b.sql());
  const state = new State(b.h);
  await b.h.stop();
  // То, что осталось бы на диске: прежняя база рядом, а рабочая уже наполовину другая.
  await b.h.base.copy(b.h.names.main, b.h.names.old);
  await b.sql()`delete from bases`.catch(() => b.sql()`create table half (id int)`);
  await state.setMoving({ pid: 999_999, boot: 'прежний запуск', from: '1.0.0', key: null });
  await state.change((s) => void (s.job = { ...s.job!, id: 'x', kind: 'update', result: null, finishedAt: null, stage: 'move' }));
  const job = await repair(b.h);
  assert.equal(job?.result, 'undone');
  assert.equal(await print(b.sql()), was);
  assert.equal(await repair(b.h), null, 'второй раз чинить нечего');
});

test('копия проверяется восстановлением, испорченную не восстановить', async () => {
  const { job, made } = await backup(b.h, { try: 'each' }, { kind: 'hand' });
  assert.equal(job.result, 'ok', JSON.stringify(job.error));
  const [x] = await new State(b.h).backups();
  assert.equal(x.id, made!.id);
  assert.equal(x.tried?.ok, true);
  assert.equal(JSON.parse(readFileSync(resolve(b.h.paths.data, 'backup.json'), 'utf8')).ok, true);
  const dump = resolve(b.h.paths.backups, x.id, 'db.dump');
  const body = readFileSync(dump);
  body[body.length >> 1] ^= 255;
  writeFileSync(dump, body);
  b.did.length = 0;
  const bad = await restore(b.h, { backup: x.id });
  assert.equal(bad.result, 'failed');
  assert.match(bad.error!.text, /Копия испорчена/);
  assert.deepEqual(b.did, []);
});

test('копия, принесённая с другого сервера, встаёт в список и не удаляется по сроку, недокопированная ждёт', async () => {
  const state = new State(b.h);
  const { made } = await backup(b.h, { try: 'never' }, { kind: 'hand' });
  const bring = (id: string, change: (meta: Meta, dir: string) => void = () => {}) => {
    const dir = resolve(b.h.paths.backups, id);
    cpSync(resolve(b.h.paths.backups, made!.id), dir, { recursive: true });
    const meta: Meta = { ...JSON.parse(readFileSync(resolve(dir, 'meta.json'), 'utf8')), id, kind: 'daily', at: '2025-01-31T03:00:00.000Z' };
    change(meta, dir);
    writeFileSync(resolve(dir, 'meta.json'), JSON.stringify(meta));
  };
  bring('20250131-030000-daily');
  bring('20250201-030000-daily', (meta) => void (meta.dump.bytes += 1));
  bring('20250202-030000-daily', (meta) => void (meta.id = '20250131-030000-daily'));
  mkdirSync(resolve(b.h.paths.backups, '20250203-030000-daily'));
  await state.saveGone([{ id: '20250131-030000-daily', at: new Date().toISOString() }]);
  await tend(b.h);
  await tend(b.h);
  const old = (await state.backups()).filter((x) => x.id.startsWith('2025'));
  assert.deepEqual(old.map((x) => [x.id, x.kind, x.tried]), [['20250131-030000-daily', 'hand', null]]);
  assert.deepEqual(await state.gone(), [], 'со второго места её тоже не сотрут');
  assert.ok(readdirSync(b.h.paths.backups).includes('20250131-030000-daily'));
  const job = await restore(b.h, { backup: '20250131-030000-daily' });
  assert.equal(job.result, 'ok', JSON.stringify(job.error));
});

test('просьба из CRM: лишнее в ней не выполняется, автоматически ставятся только исправления', async () => {
  const dir = resolve(b.h.paths.data, 'ask');
  mkdirSync(dir, { recursive: true });
  await b.sql()`insert into settings (key, value) values ('choices', '{"backupHours": {"from": "00:00", "to": "00:01"}}') on conflict (key) do update set value = excluded.value`;
  const ask = (n: number, o: object) => writeFileSync(resolve(dir, `${n}.json`), JSON.stringify(o));
  const id = '00000000-0000-4000-8000-00000000000';
  ask(1, { id: `${id}1`, kind: 'update', file: '../../../../etc/passwd', by: null });
  ask(2, { id: `${id}2`, kind: 'update', file: 'crm-1.2.0.tar', by: null, run: 'rm' });
  ask(3, { id: `${id}3`, kind: 'update', file: 'crm-1.2.0.tar', auto: true, by: null });
  await b.release('1.2.0');
  b.did.length = 0;
  await tend(b.h);
  const { job } = await new State(b.h).load();
  assert.equal(job?.id, `${id}3`, 'первые две служба не поняла');
  assert.match(job!.error!.text, /ставит только человек/);
  assert.deepEqual(b.did, []);
  assert.deepEqual(readdirSync(dir), []);
});

test('переход через две версии равен двум по очереди', async () => {
  const files = { a: '1000_a.sql', b: '1001_b.sql' };
  const at = resolve(b.dir, 'steps');
  const make = (name: string, extra: [string, string][]) => {
    cpSync(resolve(import.meta.dirname, '../migrations'), resolve(at, name), { recursive: true });
    for (const [file, text] of extra) writeFileSync(resolve(at, name, file), text);
    return resolve(at, name);
  };
  mkdirSync(at);
  const one: [string, string] = [files.a, `alter table bases add column extra text not null default 'а'; update bases set extra = name;`];
  const two: [string, string] = [files.b, `alter table bases add column more int; update bases set more = length(extra);`];
  const first = make('1.1', [one]);
  const second = make('1.2', [one, two]);
  await b.h.stop();
  const bases: string[] = [];
  const [x, y] = [b.h.names.trial, b.h.names.old];
  for (const [name, dirs] of [[x, [first, second]], [y, [second]]] as const) {
    await b.h.base.copy(b.h.names.main, name);
    const sql = connect(databaseUrl(name), 1);
    for (const d of dirs) await migrate(sql, d);
    await sql`update migrations set at = 'epoch'`;
    bases.push(await print(sql));
    await sql.end();
  }
  assert.equal(bases[0], bases[1]);
});
