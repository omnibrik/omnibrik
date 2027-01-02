// Программа моста для сквозных проверок (bridges-path-kit.ts): поддельный мост из messengers-kit.ts отдельным процессом. Настройку, ключи и запреты берёт там же, где настоящий, номера помнит в своей базе.
// Что «случилось в мессенджере», рассказывает проверка: по второму сокету, рядом с сокетом моста.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { BridgeDoor, BridgeNet } from '@crm/shared/upgrade/bridges';
import { FakeInsta } from './messengers-ig-kit.ts';
import { FakeBridge } from './messengers-kit.ts';

const cfg = JSON.parse(readFileSync(process.argv[process.argv.indexOf('-c') + 1], 'utf8'));
// Чей это мост, видно по его боту.
const net = ({ whatsappbot: 'wa', telegrambot: 'tg', instagrambot: 'ig' } as Record<string, BridgeNet>)[cfg.appservice.bot.username];
// Так же без ключей закрывается и настоящий.
if (net === 'tg' && (!cfg.network.api_id || !cfg.network.api_hash)) process.exit(11);
const db = String(cfg.database.uri).replace(/^file:/, '').replace(/\?.*/, '');
const door: BridgeDoor = { net, bridge: cfg.appservice.hostname, crm: cfg.homeserver.address.replace('unix:', ''), pulse: '', needs: '', asToken: cfg.appservice.as_token, hsToken: cfg.appservice.hs_token, shared: cfg.provisioning.shared_secret, prefix: cfg.bridge.command_prefix };
const b = net === 'ig' ? new FakeInsta(door) : new FakeBridge(door);
// Строки журнала, по которым присмотр узнаёт о «Запросах»: вид у них тот же, что у настоящих.
if (b instanceof FakeInsta) b.print = (x) => console.log(JSON.stringify(x));
const list = cfg.bridge.portal_create_filter.list as (string | { id: string; receiver: string })[];
// Закрыто только то, что стоит в самой настройке: по ответу моста на повторную просьбу CRM это и узнаёт.
if (net === 'tg') b.closed = list.filter((x) => typeof x === 'string');
if (existsSync(db)) {
  const was = JSON.parse(readFileSync(db, 'utf8'));
  b.logins = new Map(was.logins);
  b.rooms = new Set(was.rooms);
  b.told = new Map(was.told);
  if (b instanceof FakeInsta) b.chats = new Map(was.chats);
}
// Переписки у Instagram лежат в самом Instagram: перезапуск моста их не стирает.
// Целиком или никак: мост останавливают в любой миг, и с недописанной базой он больше не запустился бы.
const save = () => {
  writeFileSync(`${db}.new`, JSON.stringify({ logins: [...b.logins], rooms: [...b.rooms], told: [...b.told], ...(b instanceof FakeInsta ? { chats: [...b.chats] } : {}) }));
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
      // Чем встретит следующий вход: { do: 'set', with: { steps: [...] } }.
      : x.do === 'set' ? void Object.assign(b, x.with)
      // Остальное умеет только мост Instagram: { do: 'insta', call: 'request', args: [...] }.
      : x.do === 'insta' ? await (b as unknown as Record<string, (...a: unknown[]) => unknown>)[x.call](...x.args)
      : { waiting: b.waiting(), filter: [...b.filter], commands: b.commands, asked: b.asked, got: b.got, reached: b.reached, logins: [...b.logins.values()], app: cfg.network.api_id ?? null, broken: b.broken, ...(b instanceof FakeInsta ? { tries: b.tries, accepted: b.accepted, searches: b.searches, marks: b.marks.length } : {}) };
    save();
    res.end(JSON.stringify(out ?? null));
  })().catch((e) => res.writeHead(500).end(String(e))));
}).listen(say);
setInterval(save, 100);
// Настоящий после запуска сам рассказывает, какие номера вернулись на связь.
for (const user of b.logins.keys()) void b.tell(user, 'CONNECTED');
