// Команда crm: всё, что хозяин сервера делает с копиями CRM. Подробно: deploy/README.md.
import { readdir, readFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { langFrom, phrase, tr, type Lang } from '@crm/shared/i18n';
import { BRIDGE_MEMORY, BRIDGES, isBridgeNet, type BridgeDo, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { compareVersions, type Job } from '@crm/shared/upgrade/system';
import { AppError, bad } from '../server/src/core/errors.ts';
// Вместе с ним загружаются переводы.
import '../server/src/core/lang.ts';
import { needSign, openRelease } from '../server/src/modules/system/release.ts';
import { bridgeUnit, READY_NETS, wordsFor } from './lib/bridge-files.ts';
import { bridgeHands, bridgeSays } from './lib/bridge-linux.ts';
import { BridgeState, mendBridges, readyBridge, serveBridge } from './lib/bridges.ts';
import { checkSite } from './lib/check.ts';
import { changeSite, createSite, exportSite, halt, importSite, KEEP_DAYS, keepSite, launch, purge, purgeOld, removeSite, restartSite, sweepReleases, type NewSite } from './lib/copies.ts';
import { BACKUPS, isFar, needPlace, needUrl, postgresFile, processesFor, TOOL, VAR, type Site } from './lib/files.ts';
import { backup, exists, repair, restore, undoData, update } from './lib/flow.ts';
import { State } from './lib/hands.ts';
import { knock, READY } from './lib/knock.ts';
import { cores, handsOf, isActive, listSites, loadSite, locked, memoryMb, onlyAway, onOtherDisk, placeUnits, quiet, releasesHere, unit, useTool, versionOf } from './lib/linux.ts';
import { loadRules, tend } from './lib/tend.ts';

// У хозяина сервера могут стоять строгие права для новых файлов, тогда программу не прочла бы сама CRM. Закрытые файлы называют свои права сами.
process.umask(0o022);

/** Язык сервера: CRM_LANG, потом выбранный при установке, потом LC_ALL и LANG. Тем же языком заговорит новая система. */
const chosen = (await readFile('/etc/crm/lang', 'utf8').catch(() => '')).trim();
const own: Lang = /^ru/i.test(process.env.CRM_LANG || chosen || process.env.LC_ALL || process.env.LANG || '') ? 'ru' : 'en';
langFrom(() => own);

const help = () => tr(`crm list                                      все копии: адрес, версия, место, состояние
crm new <имя> <адрес>                         завести копию: --memory 4G --processes 3 --lang ru|en --seed full
        --from <файл>                         …и заполнить её данными, которые передала другая копия
crm start|stop|restart <имя>
crm logs <имя>                                журнал, --follow: следить
crm check [имя]                               самопроверка установки
crm set <имя> --url … --memory … --processes … --env CRM_OFFICE=/usr/bin/soffice

crm update <имя> --file crm-1.2.0.tar         обновить: копия, репетиция, переход, проверка, возврат при ошибке
crm update --all --file crm-1.2.0.tar         все копии по очереди; остановится на первой, у которой не вышло
crm rehearse <имя> --file crm-1.2.0.tar       только репетиция, рабочая система не меняется
crm back <имя>                                вернуть прежнюю версию
crm repair <имя>                              вернуть систему, если обновление прервалось

crm backup <имя>|--all                        сделать копию сейчас
crm backups <имя>                             список копий
crm restore <имя> <копия>                     восстановить
crm backup-to <имя> <папка>|off               ещё и на другой диск или сервер: root@host:/папка; --without-key: без ключа шифрования
        --hold 7                              сколько дней хранить там то, что здесь уже удалено

crm export <имя> <файл>                       вся компания одним файлом, чтобы перенести на другой сервер
crm remove <имя>                              остановить и удалить через {days} дней; --now: сразу
crm keep <имя>                                передумали удалять
crm admin reset <имя> [логин]                 новый пароль администратору, второй шаг снят; --unblock: и открыть вход

Если копия на сервере одна, имя можно не писать.`, { days: KEEP_DAYS }) + '\n\n' + tr(`Мост: отдельная программа, через которую CRM пишет с обычного номера компании. Её скачивает этот сервер у авторов.
crm bridge <имя> <мост>                           что стоит и работает ли. Мост: wa это WhatsApp, tg это Телеграм, ig это Instagram
crm bridge <имя> <мост> install|update            поставить или обновить: --file: скачанный вами файл, --list: список проверенных версий
crm bridge <имя> <мост> start|stop|restart|back   включить, выключить, перезапустить, вернуть прежнюю версию
crm bridge <имя> <мост> remove                    убрать вместе с ключами номеров, их придётся подключить заново
crm logs <имя> <мост>                             журнал моста, в нём нет ни имён, ни номеров, ни текстов`);

const { values: o, positionals: words } = parseArgs({
  allowPositionals: true,
  options: {
    all: { type: 'boolean' }, file: { type: 'string' }, list: { type: 'string' }, from: { type: 'string' }, memory: { type: 'string' }, processes: { type: 'string' }, lang: { type: 'string' }, seed: { type: 'string' }, url: { type: 'string' }, env: { type: 'string', multiple: true },
    follow: { type: 'boolean' }, now: { type: 'boolean' }, yes: { type: 'boolean' }, unblock: { type: 'boolean' }, 'without-key': { type: 'boolean' }, hold: { type: 'string' }, help: { type: 'boolean' },
  },
});
const say = (text: string) => console.log(text);
const size = (bytes: number) => (bytes >= 1024 ** 3 ? tr('{n} ГБ', { n: (bytes / 1024 ** 3).toFixed(1) }) : tr('{n} МБ', { n: Math.max(1, Math.round(bytes / 1024 ** 2)) }));
/** «4G», «1500M» → МБ. */
function megabytes(text: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([GM])B?$/i.exec(text);
  const n = m ? Math.round(Number(m[1]) * (m[2].toUpperCase() === 'G' ? 1024 : 1)) : NaN;
  if (!(n >= 512)) throw bad('Память указывают так: 4G или 1500M, не меньше 512M');
  return n;
}
function daysOf(text: string): number {
  if (!/^\d{1,3}$/.test(text)) throw bad('Срок указывают в днях: --hold 7');
  return Number(text);
}
async function pick(name: string | undefined): Promise<Site> {
  if (name) return loadSite(name);
  const all = await listSites();
  if (all.length === 1) return all[0];
  throw bad(all.length ? tr('Копий несколько, назовите одну: {names}', { names: all.map((s) => s.name).join(', ') }) : 'На этом сервере ещё нет ни одной копии. Заведите её: crm new <имя> <адрес>');
}
/** «main wa», «main» или «wa»: имя копии можно не писать, если она одна. Копию могут звать и так же, как мост: тогда это копия. */
async function pickBridge([a, b]: string[]): Promise<[Site, BridgeNet | null]> {
  const net = b ?? (isBridgeNet(a) && !(await listSites()).some((s) => s.name === a) ? a : undefined);
  if (net !== undefined && !isBridgeNet(net)) throw bad(tr('Моста «{name}» нет. Есть: {names}', { name: net, names: READY_NETS.join(', ') }));
  return [await pick(b === undefined && net ? undefined : a), net ?? null];
}
const live = (list: Site[]) => list.filter((s) => !s.removeAt);
/** Опасное переспрашивается словом, а не клавишей: сюда попадают и по ошибке. */
async function sure(text: string, word: string): Promise<void> {
  if (o.yes) return;
  if (!process.stdin.isTTY) throw bad('Это действие нужно подтвердить: добавьте --yes');
  const { createInterface } = await import('node:readline/promises');
  const line = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await line.question(`${text}\n${tr('Чтобы продолжить, напишите: {word}', { word })}\n> `);
  line.close();
  if (answer.trim() !== word) throw bad('Ничего не сделано');
}
function tell(site: string, job: Job): boolean {
  for (const x of job.report ?? []) say(`  ${x.ok ? '✓' : '✗'} ${tr(x.text.text, x.text.params)}`);
  const why = job.error ? tr(job.error.text, job.error.params) : '';
  const text: Record<string, string> = {
    ok: job.kind === 'update' ? tr('{site}: готово, работает версия {version}', { site, version: job.to }) : tr('{site}: готово', { site }),
    failed: tr('{site}: не сделано. Рабочую систему не трогали. {why}', { site, why }),
    undone: tr('{site}: не вышло, система возвращена как была. {why}', { site, why }),
    broken: `${site}: ${why}`,
  };
  say(text[job.result ?? 'broken']);
  return job.result === 'ok';
}
async function freshTool(): Promise<void> {
  await useTool((await releasesHere()).sort(compareVersions).at(-1)!);
  await sweepReleases();
}
const need = <T extends string>(x: T | null | undefined, what: string): T => {
  if (!x) throw bad(what);
  return x;
};
async function updateOne(s: Site, only = false): Promise<boolean> {
  const file = resolve(need(o.file, tr('Назовите файл выпуска: --file crm-1.2.0.tar')));
  const job = await locked(s.name, async () => update(await handsOf(s), { file, only }));
  if (job.result === 'ok' && !only) await freshTool();
  return tell(s.name, job);
}

const BRIDGE_DOES: readonly string[] = ['install', 'start', 'stop', 'restart', 'update', 'back', 'remove'] satisfies BridgeDo[];
async function showBridges(s: Site, nets: readonly BridgeNet[]): Promise<void> {
  const [h, b] = [await handsOf(s), bridgeHands(s)];
  const state = await new BridgeState(h, b).load();
  for (const net of nets) {
    const now = state.nets[net];
    const [name, last] = [BRIDGES[net].program, state.last[net]];
    if (!now) say(tr('{site}: мост {name} не поставлен', { site: s.name, name }));
    else {
      const active = (await quiet('/usr/bin/systemctl', ['is-active', bridgeUnit(s.name, net)])) === 'active';
      say(`${s.name}: ${name} ${now.version}, ${bridgeSays(now.on, active, active ? await knock(b.at(net).door.bridge, READY) : 0)}${now.previous ? `, ${tr('прежняя версия {version}', { version: now.previous })}` : ''}`);
    }
    if (state.job?.net === net) say(`  ${tr('служба им занята')}`);
    else if (last?.error) say(`  ${tr(last.error.text, last.error.params)}`);
  }
  if (state.off === 'closed') say(tr('На этом сервере разрешены только официальные подключения: так решает CRM_MESSENGERS'));
}

type Command = (args: string[]) => Promise<unknown>;
const COMMANDS: Record<string, Command> = {
  async list() {
    const all = await listSites();
    if (!all.length) return say(tr('Копий пока нет. Заведите первую: crm new <имя> <адрес>'));
    const rows = await Promise.all(all.map(async (s) => {
      const state = new State(await handsOf(s));
      const { job } = await state.load();
      const [last] = await state.backups();
      const data = await quiet('/usr/bin/du', ['-sb', `${VAR}/${s.name}`, `${BACKUPS}/${s.name}`]);
      const base = await (await handsOf(s)).base.size((await handsOf(s)).names.main).catch(() => 0);
      const files = (data ?? '').split('\n').reduce((n, x) => n + (Number(x.split('\t')[0]) || 0), 0);
      const now = s.removeAt ? tr('удалится {date}', { date: s.removeAt.slice(0, 10) }) : job && !job.result ? tr('идёт работа: {kind}', { kind: job.kind }) : (await isActive(s.name)) ? tr('работает') : tr('остановлена');
      return [s.name, s.url, await versionOf(s.name).catch(() => '?'), now, size(files + base), last ? `${last.at.slice(0, 16).replace('T', ' ')}${last.tried?.ok === false ? ` (${tr('испорчена')})` : ''}` : tr('копий нет')];
    }));
    const table = [[tr('Имя'), tr('Адрес'), tr('Версия'), tr('Состояние'), tr('Место⟨на диске⟩'), tr('Последняя копия')], ...rows];
    const wide = table[0].map((_x, i) => Math.max(...table.map((r) => r[i].length)));
    for (const r of table) say(r.map((x, i) => x.padEnd(wide[i])).join('  '));
  },
  async new([name, address]) {
    const url = needUrl(need(address, tr('Напишите имя и адрес: crm new main crm.example.com')));
    const memory = o.memory ? megabytes(o.memory) : Math.max(1024, Math.min(8192, Math.floor(memoryMb() / 3)));
    const site: NewSite = { name: need(name, tr('Напишите имя копии')), url, processes: o.processes ? Number(o.processes) : processesFor(cores(), memoryMb()), pool: 10, memory, lang: o.lang === 'en' || o.lang === 'ru' ? o.lang : own, seed: o.seed === 'full' ? 'full' : '', extra: {} };
    const version = (await quiet('/usr/bin/readlink', [TOOL]))?.split('/').at(-1);
    await locked(site.name, async () => {
      const s = await createSite(site, need(version, tr('Программа CRM не установлена')));
      await launch(s);
      if (o.from) {
        const { job, url: old } = await importSite(s.name, resolve(o.from));
        if (!tell(s.name, job)) throw bad(tr('Копия «{name}» создана пустой: данные из файла не подошли', { name: s.name }));
        say(tr('Входят прежними логинами и паролями. Остановите систему на старом месте: иначе обе будут отвечать клиентам и слать письма.'));
        if (old && old !== s.url) say(tr('Адрес был {old}, стал {now}. Ключи входа (Face ID, отпечаток) работают только со старым адресом: люди войдут паролем и добавят новые. ИИ-агентов нужно подключить заново.', { old, now: s.url }));
      } else {
        say(`\n${tr('Готово: {url}', { url: s.url })}\n\n${(await readFile(`${VAR}/${s.name}/data/admin.txt`, 'utf8').catch(() => tr('Логин и пароль: crm logs'))).trim()}\n`);
        say(tr('Адрес лучше выбрать один раз: к нему привязаны ключи входа (Face ID, отпечаток) и подключения ИИ-агентов.'));
      }
    });
    say(tr('Проверьте установку: crm check'));
  },
  async start([name]) {
    const s = await pick(name);
    if (s.removeAt) throw bad(tr('Копия «{name}» удаляется. Чтобы оставить её: crm keep {name}', { name: s.name }));
    await launch(s);
    say(tr('{site}: работает', { site: s.name }));
  },
  async stop([name]) {
    const s = await pick(name);
    await locked(s.name, () => halt(s.name));
    say(tr('{site}: остановлена. Копии тоже не делаются', { site: s.name }));
  },
  async restart([name]) {
    const s = await pick(name);
    await restartSite(s);
    say(tr('{site}: перезапущена', { site: s.name }));
  },
  async logs(args) {
    const [s, net] = await pickBridge(args);
    const { spawnSync } = await import('node:child_process');
    const units = net ? [bridgeUnit(s.name, net)] : [unit(s.name), `crm-tend@${s.name}.service`];
    spawnSync('/usr/bin/journalctl', [...units.flatMap((u) => ['-u', u]), '-n', '200', ...(o.follow ? ['-f'] : ['--no-pager'])], { stdio: 'inherit' });
  },
  async check([name]) {
    let bads = 0;
    for (const s of name ? [await loadSite(name)] : live(await listSites())) {
      say(`${s.name}, ${s.url}`);
      for (const x of await checkSite(s)) {
        say(`  ${x.ok ? '✓' : '✗'} ${x.text}${x.fix ? `\n    ${x.fix}` : ''}`);
        if (!x.ok) bads++;
      }
    }
    if (bads) process.exitCode = 1;
  },
  async set([name]) {
    const s = await pick(name);
    const extra = { ...s.extra };
    for (const x of o.env ?? []) {
      const [k, ...v] = x.split('=');
      if (v.join('=')) extra[k] = v.join('=');
      else delete extra[k];
    }
    const url = o.url ? needUrl(o.url) : s.url;
    if (url !== s.url) await sure(tr('Адрес сменится с {old} на {now}. Ключи входа (Face ID, отпечаток) перестанут подходить всем, ссылки в старых письмах сломаются, ИИ-агентов придётся подключить заново.', { old: s.url, now: url }), s.name);
    await locked(s.name, () => changeSite(s.name, { url, extra, ...(o.memory ? { memory: megabytes(o.memory) } : {}), ...(o.processes ? { processes: Number(o.processes) } : {}) }));
    say(tr('{site}: настройки изменены', { site: s.name }));
  },

  async update([name]) {
    if (!o.all) return void ((await updateOne(await pick(name))) || (process.exitCode = 1));
    const all = live(await listSites());
    for (const [i, s] of all.entries()) {
      if (await updateOne(s)) continue;
      const left = all.slice(i + 1).map((x) => x.name).join(', ');
      if (left) say(tr('Остальные не обновлялись: {names}', { names: left }));
      process.exitCode = 1;
      return;
    }
  },
  rehearse: async ([name]) => void ((await updateOne(await pick(name), true)) || (process.exitCode = 1)),
  async back([name]) {
    const s = await pick(name);
    const h = await handsOf(s);
    const { previous } = await new State(h).load();
    if (!previous) throw bad('Прежней версии на сервере нет');
    await sure(tr('Вернётся версия {version} и данные на миг обновления. Всё, что сделали после, останется только в копии.', { version: previous.version }), s.name);
    tell(s.name, await locked(s.name, () => restore(h, { backup: previous.backup, version: previous.version }))) || (process.exitCode = 1);
  },
  async repair([name]) {
    const s = await pick(name);
    const job = await locked(s.name, async () => repair(await handsOf(s)));
    if (!job) return say(tr('{site}: чинить нечего', { site: s.name }));
    tell(s.name, job) || (process.exitCode = 1);
  },

  async backup([name]) {
    for (const s of o.all ? live(await listSites()) : [await pick(name)]) {
      const h = await handsOf(s);
      const { job, made } = await locked(s.name, async () => backup(h, await loadRules(h), { kind: 'hand' }));
      if (!tell(s.name, job)) process.exitCode = 1;
      else say(`  ${made!.id}, ${size(made!.bytes)}, ${h.paths.backups}/${made!.id}`);
    }
  },
  async backups([name]) {
    const list = await new State(await handsOf(await pick(name))).backups();
    if (!list.length) return say(tr('Копий ещё нет'));
    for (const b of list) say([b.id, b.version, size(b.bytes), b.tried ? (b.tried.ok ? tr('проверена') : tr('испорчена')) : tr('не проверялась'), b.away ? (b.away.ok ? tr('есть и в другом месте') : tr('в другое место не ушла')) : ''].filter(Boolean).join('  '));
  },
  async restore([a, b]) {
    const [name, id] = b ? [a, b] : [undefined, a];
    const s = await pick(name);
    await sure(tr('Данные вернутся на {id}. Всё, что сделали после, останется только в копии, которая сделается сейчас. Войти всем придётся заново.', { id: need(id, tr('Назовите копию: crm backups')) }), s.name);
    tell(s.name, await locked(s.name, async () => restore(await handsOf(s), { backup: id }))) || (process.exitCode = 1);
  },
  async 'backup-to'([a, b]) {
    const [name, to] = b ? [a, b] : [undefined, a];
    const s = await pick(name);
    if (need(to, tr('Назовите папку или «off»')) === 'off') {
      await changeSite(s.name, { away: null });
      return say(tr('{site}: копии остаются только на этом диске', { site: s.name }));
    }
    const other = isFar(needPlace(to)) || (await onOtherDisk(to));
    const away = { to, key: !o['without-key'], hold: o.hold === undefined ? s.away?.hold ?? 7 : daysOf(o.hold), apart: other && !isFar(to) };
    await locked(s.name, async () => (await handsOf({ ...s, away })).away!.send([])).catch((e) => {
      if (e instanceof AppError || !isFar(to)) throw e;
      console.error((e as Error).message);
      throw bad(tr('Сервер не принял копии. Он должен пускать без пароля и вопросов, а папка на нём уже быть. Проверьте: sudo ssh {host}', { host: to.split(':')[0] }));
    });
    await changeSite(s.name, { away });
    say(tr('{site}: копии отправлены в {to}, дальше будут уходить сами', { site: s.name, to }));
    say(away.key ? tr('Вместе с ними уходит ключ шифрования: кто прочитает эту папку, прочитает всё. Держите её закрытой.') : tr('Ключ шифрования туда не отправляется. Сохраните его отдельно: {path}. Без него секреты из копии не прочитать.', { path: `${VAR}/${s.name}/data/secret.key` }));
    if (!other) say(tr('Эта папка на том же диске, что и CRM: поломка диска унесёт и её. Назовите другой диск или другой сервер.'));
    const old = await onlyAway({ ...s, away });
    if (old.length) say(tr('Там лежат и другие копии, которых нет на этом сервере: {n}. Система их не тронет, ненужные удалите сами.', { n: old.length }));
  },

  async bridge(args) {
    const does = args.findIndex((x) => BRIDGE_DOES.includes(x));
    const what = args[does] as BridgeDo | undefined;
    const [s, named] = await pickBridge(what ? args.slice(0, does) : args);
    if (!what) return showBridges(s, named ? [named] : READY_NETS);
    // Поставить не тот мост хуже, чем переспросить.
    if (!named && READY_NETS.length > 1) throw bad(tr('Мостов несколько, назовите один: {names}', { names: READY_NETS.join(', ') }));
    const net = named ?? READY_NETS[0];
    const b = bridgeHands(s);
    if (what === 'remove') await sure(tr(wordsFor(net).remove), s.name);
    const job = await locked(s.name, async () => {
      const h = await handsOf(s);
      await mendBridges(h, b);
      // Не запрет: обычно мост занимает намного меньше.
      const near = Object.keys((await new BridgeState(h, b).load()).nets).some((x) => x !== net);
      if (what === 'install' && near) say(tr('Это не первый мост на сервере. Памяти свободно {free} МБ, а занять он может до {most} МБ', { free: Math.floor(freemem() / 1024 ** 2), most: BRIDGE_MEMORY }));
      return serveBridge(h, b, { net, do: what, by: null, ...(o.file ? { file: resolve(o.file) } : {}), ...(o.list ? { list: resolve(o.list) } : {}) });
    });
    const why = job.error ? tr(job.error.text, job.error.params) : '';
    if (job.result === 'ok') return say(job.to && what !== 'remove' ? tr('{site}: готово, работает версия {version}', { site: s.name, version: job.to }) : tr('{site}: готово', { site: s.name }));
    say(tr('{site}: не сделано. {why}', { site: s.name, why }));
    process.exitCode = 1;
  },

  async export([a, b]) {
    const [name, file] = b ? [a, b] : [undefined, a];
    const s = await pick(name);
    const to = resolve(need(file, tr('Назовите файл: crm export main /root/main.tar.gz')));
    if (await exists(to)) throw bad('Такой файл уже есть');
    const bytes = await locked(s.name, () => exportSite(s.name, to));
    say(`${to}, ${size(bytes)}\n${tr('Внутри вся компания вместе с ключом шифрования. Передайте файл закрытым способом и удалите его здесь.')}\n${tr('На новом сервере: {command}', { command: `crm new ${s.name} crm.example.com --from ${file}` })}`);
  },
  async remove([name]) {
    const s = await loadSite(need(name, tr('Назовите копию')));
    if (o.now) {
      await sure(tr('Копия «{site}» ({url}) удалится сейчас и навсегда: база, файлы, ключ и все резервные копии на этом сервере.', { site: s.name, url: s.url }), s.name);
      await locked(s.name, () => purge(s));
      return say(tr('{site}: удалена', { site: s.name }));
    }
    await sure(tr('Копия «{site}» ({url}) остановится, а через {days} дней удалится насовсем вместе с резервными копиями.', { site: s.name, url: s.url, days: KEEP_DAYS }), s.name);
    const at = await locked(s.name, () => removeSite(s.name));
    say(tr('{site}: остановлена, удалится {date}. Передумали: crm keep {site}', { site: s.name, date: at.toISOString().slice(0, 10) }));
  },
  async keep([name]) {
    await locked(need(name, tr('Назовите копию')), () => keepSite(name));
    say(tr('{site}: снова работает', { site: name }));
  },
  async admin([what, a, b]) {
    if (what !== 'reset') throw bad('Есть одна команда: crm admin reset <имя> [логин]');
    // Один довод это и имя копии, и логин: копия с таким именем важнее.
    const all = await listSites();
    const site = all.some((s) => s.name === a) ? await loadSite(a) : await pick(b ? a : undefined);
    const login = b ?? (a !== site.name ? a : undefined);
    const h = await handsOf(site);
    const r = await h.run<{ login: string; name: string; password: string }>(await h.current(), h.names.main, ['reset', ...(login ? [login] : []), ...(o.unblock ? ['--unblock'] : [])]);
    say(`${tr('{name}: вход восстановлен', { name: r.name })}\n\n  ${tr('Адрес: {url}', { url: site.url })}\n  ${tr('Логин: {login}', { login: r.login })}\n  ${tr('Одноразовый пароль: {password}', { password: r.password })}\n\n${tr('При входе система попросит сменить пароль. Второй шаг снят, все прежние входы закрыты, остальные администраторы получили уведомление.')}`);
  },

  // ——— Для systemd и установки ———

  async tend([name]) {
    const site = need(name, tr('Назовите копию'));
    const asks = () => readdir(`${VAR}/${site}/data/ask`).catch((): string[] => []);
    const before = await asks();
    try {
      // Ждёт, пока закончится работа, начатая руками. Иначе systemd поднимал бы службу по кругу и скоро отказался бы от неё совсем.
      await locked(site, async () => {
        const s = await loadSite(site);
        if (!s.removeAt) await tend(await handsOf(s), bridgeHands(s));
      }, Infinity);
      await freshTool();
      await purgeOld();
    } finally {
      // Просьба осталась неразобранной: следующая попытка через минуту, а не сразу. Ту, что пришла за это время, берём через миг: человек уже ждёт.
      const left = await asks();
      if (left.length) await sleep(before.some((x) => left.includes(x)) ? 60_000 : 3000);
    }
  },
  /** Перед каждым запуском CRM: переход, который прервался вместе с сервером, отменяется раньше, чем кто-то начнёт работать. */
  async ready([name]) {
    const h = await handsOf(await loadSite(need(name, tr('Назовите копию'))));
    const state = new State(h);
    const m = await state.moving();
    if (!m || (m.boot === (await h.boot()) && h.alive(m.pid))) return;
    await undoData(h);
    await state.setMoving(null);
    await h.open();
    const { job } = await state.load();
    if (job && !job.result) {
      const done: Job = { ...job, result: 'undone', finishedAt: new Date().toISOString(), error: phrase('Сервер выключился во время перехода') };
      await state.change((x) => void (x.job = done));
      await state.remember(done);
    }
  },
  /** Перед каждым запуском моста: main-wa. Замок не берём: этот запуск начала работа, которая его держит. */
  async 'bridge-ready'([name]) {
    const [s, net] = await pickBridge(need(name, tr('Назовите копию')).split('-'));
    await readyBridge(await handsOf(s), bridgeHands(s), need(net, tr('Мост не поставлен')));
  },
  /** Из install.sh: программа уже распакована и проверена подписью. */
  async setup([version]) {
    needSign(await readFile(resolve(TOOL, 'release.json')), await readFile(resolve(TOOL, 'release.sig'), 'utf8'));
    await placeUnits();
    say(tr('Программа {version} готова', { version }));
  },
  postgres: async () => process.stdout.write(postgresFile(memoryMb(), Math.max(1, (await listSites()).length))),
  async version() {
    say((await quiet('/usr/bin/readlink', [TOOL]))?.split('/').at(-1) ?? tr('не установлена'));
    if (o.file) say(JSON.stringify((await openRelease(resolve(o.file))).info.version));
  },
};

const [command, ...args] = words;
if (o.help || !command || !Object.hasOwn(COMMANDS, command)) {
  say(help());
  process.exit(command && !o.help ? 2 : 0);
}
try {
  if (process.getuid?.() !== 0) throw bad('Команде crm нужны права администратора: sudo crm …');
  await COMMANDS[command](args);
} catch (e) {
  // Ожидаемая ошибка это одна понятная строка, остальное нужно целиком: его увидит тот, кто чинит сервер.
  console.error(e instanceof AppError ? e.message : e);
  process.exit(1);
}
