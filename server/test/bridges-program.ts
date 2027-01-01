// Программа моста для bridges-path.test.ts: поддельный мост из messengers-kit.ts отдельным процессом. Настройку и ключи берёт там же, где настоящий, номера помнит в своей базе.
// Что «случилось в WhatsApp», рассказывает проверка: по второму сокету, рядом с сокетом моста.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { FakeBridge } from './messengers-kit.ts';

const cfg = JSON.parse(readFileSync(process.argv[process.argv.indexOf('-c') + 1], 'utf8'));
const db = String(cfg.database.uri).replace(/^file:/, '').replace(/\?.*/, '');
const door: BridgeDoor = { net: 'wa', bridge: cfg.appservice.hostname, crm: cfg.homeserver.address.replace('unix:', ''), pulse: '', needs: '', asToken: cfg.appservice.as_token, hsToken: cfg.appservice.hs_token, shared: cfg.provisioning.shared_secret, prefix: cfg.bridge.command_prefix };
const b = new FakeBridge(door);
const deny = (cfg.bridge.portal_create_filter.list as (string | { id: string; receiver: string })[]).flatMap((x) => (typeof x === 'string' ? [] : [`${x.id} ${x.receiver}`]));
if (existsSync(db)) {
  const was = JSON.parse(readFileSync(db, 'utf8'));
  b.logins = new Map(was.logins);
  b.rooms = new Set(was.rooms);
  b.told = new Map(was.told);
}
for (const x of deny) b.filter.add(x);
const save = () => writeFileSync(db, JSON.stringify({ logins: [...b.logins], rooms: [...b.rooms], told: [...b.told] }));
await b.start();
const say = `${door.bridge}-say`;
// Свой сокет убирает присмотр, а этот остался бы от прошлого запуска. В Windows это канал, и файла у него нет.
if (process.platform !== 'win32') rmSync(say, { force: true });
createServer((req, res) => {
  let text = '';
  req.on('data', (x) => (text += x)).on('end', () => void (async () => {
    const x = JSON.parse(text);
    const out = x.do === 'scan' ? b.scan(x.phone) : x.do === 'says' ? await b.happen(x.own, x.news) : { waiting: b.waiting(), filter: [...b.filter], got: b.got, reached: b.reached, logins: [...b.logins.values()] };
    save();
    res.end(JSON.stringify(out ?? null));
  })().catch((e) => res.writeHead(500).end(String(e))));
}).listen(say);
setInterval(save, 100);
// Настоящий после запуска сам рассказывает, какие номера вернулись на связь.
for (const user of b.logins.keys()) void b.tell(user, 'CONNECTED');
