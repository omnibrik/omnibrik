// Программа моста для сквозных проверок (bridges-path-kit.ts): поддельный мост из messengers-kit.ts отдельным процессом. Настройку, ключи и запреты берёт там же, где настоящий, номера помнит в своей базе.
// Что «случилось в мессенджере», рассказывает проверка: по второму сокету, рядом с сокетом моста.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { BridgeDoor, BridgeNet } from '@crm/shared/upgrade/bridges';
import { FakeBridge } from './messengers-kit.ts';

const cfg = JSON.parse(readFileSync(process.argv[process.argv.indexOf('-c') + 1], 'utf8'));
// Чей это мост, видно по его боту.
const net = ({ whatsappbot: 'wa', telegrambot: 'tg' } as Record<string, BridgeNet>)[cfg.appservice.bot.username];
// Так же без ключей закрывается и настоящий.
if (net === 'tg' && (!cfg.network.api_id || !cfg.network.api_hash)) process.exit(11);
const db = String(cfg.database.uri).replace(/^file:/, '').replace(/\?.*/, '');
const door: BridgeDoor = { net, bridge: cfg.appservice.hostname, crm: cfg.homeserver.address.replace('unix:', ''), pulse: '', needs: '', asToken: cfg.appservice.as_token, hsToken: cfg.appservice.hs_token, shared: cfg.provisioning.shared_secret, prefix: cfg.bridge.command_prefix };
const b = new FakeBridge(door);
const list = cfg.bridge.portal_create_filter.list as (string | { id: string; receiver: string })[];
// Закрыто только то, что стоит в самой настройке: по ответу моста на повторную просьбу CRM это и узнаёт.
if (net === 'tg') b.closed = list.filter((x) => typeof x === 'string');
if (existsSync(db)) {
  const was = JSON.parse(readFileSync(db, 'utf8'));
  b.logins = new Map(was.logins);
  b.rooms = new Set(was.rooms);
  b.told = new Map(was.told);
}
// Целиком или никак: мост останавливают в любой миг, и с недописанной базой он больше не запустился бы.
const save = () => {
  writeFileSync(`${db}.new`, JSON.stringify({ logins: [...b.logins], rooms: [...b.rooms], told: [...b.told] }));
  renameSync(`${db}.new`, db);
};
// Настоящий пишет в свой журнал и лишнее: наружу присмотр такого не пропускает.
console.log(JSON.stringify({ level: 'info', message: `Loaded config ${JSON.stringify(cfg.network)}` }));
await b.start();
for (const x of list) if (typeof x !== 'string') b.filter.add(`${x.id} ${x.receiver}`);
const say = `${door.bridge}-say`;
// Свой сокет убирает присмотр, а этот остался бы от прошлого запуска. В Windows это канал, и файла у него нет.
if (process.platform !== 'win32') rmSync(say, { force: true });
createServer((req, res) => {
  let text = '';
  req.on('data', (x) => (text += x)).on('end', () => void (async () => {
    const x = JSON.parse(text);
    const out = x.do === 'scan' ? b.scan(x.phone) : x.do === 'says' ? await b.happen(x.own, x.news) : x.do === 'reads' ? await b.reads(x.own, x.chat, x.event) : x.do === 'asks' ? void Object.assign(b, { questions: x.questions, self: x.self })
      : { waiting: b.waiting(), filter: [...b.filter], commands: b.commands, asked: b.asked, got: b.got, reached: b.reached, logins: [...b.logins.values()], app: cfg.network.api_id ?? null, broken: b.broken };
    save();
    res.end(JSON.stringify(out ?? null));
  })().catch((e) => res.writeHead(500).end(String(e))));
}).listen(say);
setInterval(save, 100);
// Настоящий после запуска сам рассказывает, какие номера вернулись на связь.
for (const user of b.logins.keys()) void b.tell(user, 'CONNECTED');
