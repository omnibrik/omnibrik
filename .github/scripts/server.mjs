// Проходит обновление на сервере, который поставили одной командой: кнопка «Обновить» через службу systemd, возврат и команда crm update.
//   node .github/scripts/server.mjs next [big]                    вписать в списки изменений следующий номер: из него собирают второй пробный выпуск. big: растёт первое число
//   node .github/scripts/server.mjs walk <адрес> <имя> <файл>     от root там, где компания создана, но в неё ещё не входили
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { big, client, need, NEWS, numbers, passwordIn, step, withNews } from './client.mjs';

const root = resolve(import.meta.dirname, '../..');
const [act, at, name, file] = process.argv.slice(2);
const command = (...args) => execFileSync('/usr/local/bin/crm', args, { stdio: 'inherit' });

async function walk() {
  const crm = client(at);
  const pass = `Proverka-${randomUUID()}`;
  step('Первый вход с временным паролем');
  const given = passwordIn(readFileSync(`/var/lib/crm/${name}/data/admin.txt`, 'utf8'));
  await crm.login(given);
  await crm.call('POST', '/me/password', { current: given, next: pass });
  await crm.call('PUT', '/brand', { name: 'До обновления' });
  const first = await crm.version();

  step('Кнопка «Обновить»: файл идёт кусками, службу будит systemd');
  const next = await crm.upload(file);
  need(next !== first, `Подпись верна, это ${next} вместо ${first}`);
  await crm.call('POST', '/system/asks', { kind: 'update', version: next });
  const closed = await crm.until(next);
  need(closed > 0, `Во время перехода отвечала страница «Обновляемся» (${closed})`);
  need((await crm.brand()) === 'До обновления', 'Данные на месте, вход остался');
  await sleep(4000);
  const after = await crm.system();
  need(after.job?.result === 'ok' && after.previous?.version === first && after.backups.some((b) => b.kind === 'update'), 'Работа закончена, копия прежней версии есть');
  await crm.call('PUT', '/brand', { name: 'После обновления' });

  step('Вернуть прежнюю версию: crm back');
  command('back', name, '--yes');
  await crm.until(null);
  await crm.login(pass);
  need((await crm.version()) === first && (await crm.brand()) === 'До обновления', 'Вернулись и версия, и данные');

  step('Обновить из файла: crm update');
  command('rehearse', name, '--file', file);
  need((await crm.version()) === first, 'Репетиция рабочую систему не меняет');
  command('update', name, '--file', file);
  need((await crm.version()) === next && (await crm.brand()) === 'До обновления', `Работает ${next}, данные и вход на месте`);
}

if (act === 'next') {
  const version = at === 'big' ? big(root) : numbers(root)(1);
  for (const f of Object.values(NEWS)) writeFileSync(resolve(root, f), withNews(root, f, version));
  console.log(version);
} else if (act === 'walk' && file) await walk();
else {
  console.error('server.mjs next [big] | walk <адрес> <имя> <файл>');
  process.exit(2);
}
