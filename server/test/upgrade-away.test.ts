// Второе место для копий: оно не теряет копию вслед за первым, а взломанная CRM не вытеснит настоящие копии новыми.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import type { Backup, BackupKind } from '@crm/shared/upgrade/system';
import { dropBackups, outdated, sendAway } from '../../deploy/lib/backup.ts';
import { awayCalls } from '../../deploy/lib/files.ts';
import { State, type Hands } from '../../deploy/lib/hands.ts';
import { forget } from '../../deploy/lib/tend.ts';

const dir = mkdtempSync(resolve(tmpdir(), 'crm-away-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const DAY = 86_400_000;
const copyOf = (day: number, kind: BackupKind = 'daily', ok: boolean | null = true): Backup => {
  const at = new Date(Date.UTC(2027, 0, day, 3)).toISOString();
  return { id: `202701${String(day).padStart(2, '0')}-030000-${kind}`, at, version: '1.0.0', kind, bytes: 10, tried: ok === null ? null : { at, ok, error: null }, away: null };
};
/** Сервер с копиями и вторым местом из обычных папок. rsync повторён буквально: копирует всё, убирает только названное. */
async function server(name: string, list: Backup[], far: string) {
  const at = (x: string) => resolve(dir, name, x);
  const paths = { state: at('state'), backups: at('backups'), data: at('data'), temp: at('temp') };
  for (const x of Object.values(paths)) mkdirSync(x, { recursive: true });
  mkdirSync(far, { recursive: true });
  const o = { broken: false, asked: [] as string[][] };
  const h = {
    paths, current: async () => '1.0.0', log: () => {}, give: async () => {},
    away: {
      hold: 7,
      async send(gone: string[]) {
        if (o.broken) throw new Error('нет связи');
        o.asked.push(gone);
        for (const id of gone) rmSync(resolve(far, id), { recursive: true, force: true });
        cpSync(paths.backups, far, { recursive: true });
      },
    },
  } as unknown as Hands;
  for (const b of list) {
    mkdirSync(resolve(paths.backups, b.id));
    writeFileSync(resolve(paths.backups, b.id, 'db.dump'), b.id);
  }
  await new State(h).saveBackups(list);
  const later = (days: number) => {
    const file = resolve(paths.state, 'gone.json');
    writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, 'utf8')).map((x: { id: string; at: string }) => ({ ...x, at: new Date(Date.parse(x.at) - days * DAY).toISOString() }))));
  };
  return { h, o, paths, later, far: () => readdirSync(far).sort(), here: () => readdirSync(paths.backups).sort() };
}
const ids = (list: Backup[]) => list.map((b) => b.id).sort();

test('удалённое здесь исчезает на втором месте через неделю, остальное не исчезает никогда', async () => {
  const far = resolve(dir, 'far');
  const list = [copyOf(5), copyOf(4), copyOf(3), copyOf(2)];
  const s = await server('one', list, far);
  await sendAway(s.h, list[0].id);
  assert.deepEqual(s.far(), ids(list));

  await dropBackups(s.h, [list[3].id]);
  assert.deepEqual(s.here(), ids(list.slice(0, 3)));
  await sendAway(s.h, list[0].id);
  assert.deepEqual(s.far(), ids(list), 'сразу вслед за первым второе место копию не теряет');
  s.later(8);
  await sendAway(s.h, list[0].id);
  assert.deepEqual(s.far(), ids(list.slice(0, 3)));
  assert.deepEqual(await new State(s.h).gone(), []);

  // Папка с копиями пропала вместе с диском.
  rmSync(s.paths.backups, { recursive: true });
  mkdirSync(s.paths.backups);
  await sendAway(s.h, list[0].id);
  assert.deepEqual(s.far(), ids(list.slice(0, 3)));

  // Сервер новый, а второе место прежнее.
  const fresh = [copyOf(20)];
  const next = await server('two', fresh, far);
  await sendAway(next.h, fresh[0].id);
  await dropBackups(next.h, [list[0].id, '20200101-030000-daily']);
  next.later(8);
  await sendAway(next.h, fresh[0].id);
  assert.deepEqual(next.far(), ids([...list.slice(0, 3), ...fresh]), 'по чужому номеру со второго места ничего не убрать');
});

test('второе место не ответило: убрать удалённое система попробует в следующий раз', async () => {
  const list = [copyOf(5), copyOf(4)];
  const s = await server('three', list, resolve(dir, 'far3'));
  await sendAway(s.h, list[0].id);
  await dropBackups(s.h, [list[1].id]);
  s.later(8);
  s.o.broken = true;
  await sendAway(s.h, list[0].id);
  assert.equal((await new State(s.h).backups())[0].away?.ok, false);
  assert.equal((await new State(s.h).gone()).length, 1);
  s.o.broken = false;
  await sendAway(s.h, list[0].id);
  assert.deepEqual(s.o.asked.at(-1), [list[1].id]);
  assert.deepEqual(s.far(), [list[0].id]);
});

test('rsync: обычная отправка не умеет удалять, а удаление называет каждую копию', () => {
  const to = 'backup@203.0.113.5:/crm/main';
  const [send, ...more] = awayCalls('/var/backups/crm/main', to, { key: true });
  assert.deepEqual(more, []);
  assert.ok(!send.some((x) => x.startsWith('--delete')), send.join(' '));
  assert.deepEqual(send.slice(-3), ['--', '/var/backups/crm/main/', `${to}/`]);
  assert.ok(!send.includes('--exclude=secret.key'));
  assert.ok(awayCalls('/a', '/b', { key: false })[0].includes('--exclude=secret.key'));

  const [drop, again] = awayCalls('/var/backups/crm/main', to, { key: true, gone: ['20270101-030000-daily', '20270102-030000-daily'] });
  assert.deepEqual(again, send);
  assert.deepEqual(drop.filter((x) => /^--(delete|include|exclude)/.test(x)), ['--delete', '--include=/20270101-030000-daily/***', '--include=/20270102-030000-daily/***', '--exclude=*'], 'всё, что не названо, от удаления защищено');
  assert.throws(() => awayCalls('/a', '/b', { key: true, gone: ['*'] }));
});

test('взломанная CRM не вытеснит настоящие копии новыми: последние копии по расписанию остаются', async () => {
  const nights = [copyOf(10), copyOf(9), copyOf(8), copyOf(7)];
  const made = [11, 12, 13].map((d) => copyOf(d, 'hand')).reverse();
  const s = await server('four', [...made, ...nights], resolve(dir, 'far4'));
  for (const b of [...nights, ...made]) await forget(s.h, b.id);
  assert.deepEqual(s.here(), ids([...made, ...nights.slice(0, 3)]));
});

test('система долго стояла: три последние целые копии по сроку не удаляются', () => {
  const list = [copyOf(31), copyOf(5, 'daily', false), copyOf(4), copyOf(3), copyOf(2), copyOf(1)];
  const gone = outdated(list, { days: 3, months: null, keepBack: 30 }, null, Date.UTC(2027, 1, 20));
  assert.deepEqual(gone.sort(), ids([list[1], list[4], list[5]]));
  assert.ok(existsSync(dir));
});
