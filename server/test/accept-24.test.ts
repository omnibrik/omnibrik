// Приёмка, пункт 24. Сервера больше нет, осталась только папка с копией: её приносят на другой сервер, где пустая CRM и свой ключ шифрования.
// Всё как в docs/ru/server.md, «Сервера больше нет?»: настоящие процессы, две отдельные установки, ничего общего между ними.
import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { backup, restore } from '../../deploy/lib/flow.ts';
import { migrate } from '../src/db.ts';
import { seed } from '../src/seed/index.ts';
import { bench, company, print, type Bench, type Company } from './upgrade-kit.ts';

const PASSWORD = 'проверка-2026';
const SECRET = 'пароль-от-склада-7731';
const PAPER = 'Договор № 17, подписан обеими сторонами';

/** Браузер человека на этом сервере. */
function browser(port: number) {
  let cookie = '';
  const call = async (method: string, url: string, body?: unknown): Promise<{ status: number; body: any; bytes: Buffer }> => {
    const form = body instanceof FormData;
    const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { method, headers: { 'x-crm': '1', cookie, connection: 'close', ...(body === undefined || form ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }) });
    const set = r.headers.getSetCookie().find((x) => x.startsWith('crm_session='));
    if (set) cookie = set.split(';')[0];
    const bytes = Buffer.from(await r.arrayBuffer());
    return { status: r.status, bytes, body: String(r.headers.get('content-type')).includes('json') ? JSON.parse(bytes.toString()) : null };
  };
  const ok = async (method: string, url: string, body?: unknown) => {
    const r = await call(method, url, body);
    assert.equal(r.status, 200, `${method} ${url}: ${r.bytes.toString().slice(0, 500)}`);
    return r.body;
  };
  return { call, ok, login: (login: string, password: string) => call('POST', '/login', { login, password }) };
}

test('копия поднимается на пустом сервере: вход, секреты, файлы, деньги и начатая заявка те же, а от пустой системы не остаётся ничего', { timeout: 600_000 }, async () => {
  let old: Company | null = null;
  let fresh: Bench | null = null;
  try {
    // ——— Живая компания: сотрудник, секрет, файл, операция, начатая заявка ———
    old = await company(true);
    const boss = browser(old.port);
    assert.equal((await boss.login('admin', PASSWORD)).status, 200);
    const roles = await boss.ok('GET', '/roles');
    const made = await boss.ok('POST', '/users', { name: 'Анна', login: 'anna', roleIds: [roles.find((r: any) => r.name === 'Финансист').id] });
    const anna = browser(old.port);
    assert.equal((await anna.login('anna', made.password)).status, 200);
    await anna.ok('POST', '/me/password', { current: made.password, next: 'свой-надёжный-ключ-47' });

    const base = (await boss.ok('POST', '/bases', { name: 'Доступы' })).id;
    const title = (await boss.ok('GET', `/bases/${base}`)).titleField;
    const secret = (await boss.ok('POST', `/bases/${base}/fields`, { name: 'Пароль', type: 'secret' })).id;
    const scan = (await boss.ok('POST', `/bases/${base}/fields`, { name: 'Скан', type: 'file' })).id;
    const form = new FormData();
    form.append('file', new Blob([PAPER], { type: 'text/plain' }), 'договор.txt');
    const file = (await boss.ok('POST', '/files', form)).id;
    const row = (await boss.ok('POST', `/bases/${base}/rows`, { data: { [title]: 'Склад', [secret]: SECRET, [scan]: [file] } })).row.id;
    const { accounts, categories } = await boss.ok('GET', '/directory');
    const account = accounts[0].id;
    await boss.ok('POST', '/finance/operations', { kind: 'income', date: ourToday(), accountId: account, categoryId: categories.find((c: any) => c.kind === 'income').id, amount: '1234.56', comment: 'Оплата' });
    const balance = (await boss.ok('GET', '/finance/accounts')).find((a: any) => a.id === account).balance;
    assert.ok(balance);

    const { job, made: copy } = await backup(old.h, { try: 'each' }, { kind: 'daily' });
    assert.equal(job.result, 'ok', JSON.stringify(job.error));
    await old.h.stop();
    const was = await print(old.sql());
    const key = readFileSync(resolve(old.h.paths.data, 'secret.key'));

    // ——— Другой сервер: та же версия CRM, пустая система, свой ключ и своя запись ———
    fresh = await bench('1.0.0', true);
    await fresh.h.base.create(fresh.h.names.main);
    await migrate(fresh.sql());
    await seed(fresh.sql(), { password: 'другой-пароль-2027', empty: true });
    await fresh.sql()`update users set must_change_password = false`;
    await fresh.h.start();
    const first = browser(fresh.port);
    assert.equal((await first.login('admin', 'другой-пароль-2027')).status, 200);
    await first.ok('POST', '/bases', { name: 'Случайная база пустой системы' });
    await first.ok('POST', '/secrets', { name: 'any', value: 'чтобы у пустой системы был свой ключ' });
    assert.ok(!readFileSync(resolve(fresh.h.paths.data, 'secret.key')).equals(key), 'ключи у двух установок разные');

    cpSync(resolve(old.h.paths.backups, copy!.id), resolve(fresh.h.paths.backups, copy!.id), { recursive: true });
    // Прежний сервер сгорел: от него не осталось ни базы, ни папки.
    await old.shut();
    old = null;
    const back = await restore(fresh.h, { backup: copy!.id });
    assert.equal(back.result, 'ok', `${JSON.stringify(back.error)}\n${fresh.text().slice(-3000)}`);
    assert.ok(back.report!.every((x) => x.ok));

    // ——— Люди приходят на работу ———
    assert.equal((await first.call('GET', '/me')).status, 401, 'вход в пустую систему больше не действует');
    assert.equal((await first.login('admin', 'другой-пароль-2027')).status, 401);
    const admin = browser(fresh.port);
    assert.equal((await admin.login('admin', PASSWORD)).status, 200);
    const worker = browser(fresh.port);
    assert.equal((await worker.login('anna', 'свой-надёжный-ключ-47')).status, 200, 'сотрудник входит своим паролем');
    assert.equal((await worker.ok('GET', '/me')).name, 'Анна');
    assert.equal((await admin.ok('POST', `/rows/${row}/reveal`, { field: secret })).value, SECRET, 'секрет расшифрован прежним ключом');
    assert.equal((await admin.call('GET', `/files/${file}`)).bytes.toString(), PAPER);
    assert.equal((await admin.ok('GET', '/finance/accounts')).find((a: any) => a.id === account).balance, balance);
    assert.ok(!(await admin.ok('GET', '/bases')).bases.some((b: any) => b.name.startsWith('Случайная')));

    const [task] = await fresh.sql()<{ id: string; request_id: string }[]>`select id, request_id from tasks where step_id = 'two' and status = 'open'`;
    await admin.ok('POST', `/tasks/${task.id}/complete`, { data: {} });
    assert.equal((await admin.ok('GET', `/requests/${task.request_id}`)).status, 'done', 'начатая до поломки заявка дошла до конца');

    // Что лежало в копии, то и лежит в базе: отличаются только таблицы, которых коснулись сам переезд и эта проверка.
    const now = new Map((await print(fresh.sql())).split('\n').map((x) => x.split(' ') as [string, string]));
    const moved = was.split('\n').map((x) => x.split(' ') as [string, string]).filter(([name, hash]) => now.get(name) !== hash).map(([name]) => name);
    for (const name of ['rows', 'row_history', 'sealed_values', 'operations', 'grants', 'roles', 'bases', 'fields', 'processes', 'process_versions', 'files']) assert.ok(!moved.includes(name), `таблица ${name} изменилась: ${moved.join(', ')}`);
    assert.ok(existsSync(resolve(fresh.h.paths.backups, copy!.id, 'meta.json')));
  } finally {
    await old?.shut();
    await fresh?.shut();
  }
});
