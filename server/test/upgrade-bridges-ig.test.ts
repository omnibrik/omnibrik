// Третий мост рядом с двумя: Instagram ставится без ключей, обновляется, возвращается и уходит, а WhatsApp и Телеграм ничего не замечают. И отметки о «Запросах»: из журнала моста в пульс, без единого личного слова.
// Программы мостов поддельные, остальное настоящее.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { BRIDGE_REQUESTS, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { APP, bridgeBench, entry, fakeBridge, PRIVATE, type BridgeBench } from './upgrade-bridges-kit.ts';

let t: BridgeBench;
beforeEach(async () => { t = await bridgeBench(); });
afterEach(() => t.shut());

/** Программы разные, поэтому и суммы у них разные. */
const own = (name: string, ...x: Parameters<typeof fakeBridge>) => Buffer.concat([Buffer.from(`// ${name}\n`), fakeBridge(...x)]);
const wa1 = fakeBridge('0.2612.0');
const tg1 = own('Телеграм', '0.2612.0');
const [ig1, ig2] = [own('Instagram', '0.2612.0'), own('Instagram', '0.2701.0')];
const good = (job: { result: unknown; error: unknown }) => assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${t.log()}`);
/** Кладёт один список на всех и файлы каждой сети. */
function give(no: number, ...ig: [string, Buffer][]): void {
  const nets = { wa: [entry('0.2612.0', wa1)], tg: [entry('0.2612.0', tg1, {}, 'tg')], ig: ig.map(([version, body]) => entry(version, body, {}, 'ig')) };
  for (const [net, files] of [['wa', { '0.2612.0': wa1 }], ['tg', { '0.2612.0': tg1 }], ['ig', Object.fromEntries(ig)]] as const) t.give(no, nets, files, net);
}
/** Всё, что у соседнего моста могло бы поменяться от чужой работы. */
const near = (net: BridgeNet) => JSON.stringify([t.pulse(net)!.startedAt, t.seen(net).pid, t.runs(net), t.door(net), readFileSync(resolve(t.dir, `bridge/${net}/config.json`), 'utf8'), readFileSync(resolve(t.dir, `bridge/${net}/run.json`), 'utf8'), readdirSync(resolve(t.dir, 'programs', net)), t.state().nets[net], t.state().last[net]]);
/** Строка журнала, как её написал бы мост. */
const say = async (x: object) => assert.equal(await t.tell('/say', x, 'ig'), 200);
/** Файл как раз переписывают: прочтём в следующий раз. */
const marks = () => t.pulse('ig')?.requests ?? [];
/** Одно сообщение в «Запросах» нового человека: строки те же, что у настоящего моста. */
async function wrote(chat: string): Promise<void> {
  const about = { component: 'instameow', resync_source: 'native request', portal_id: chat, ghost_name: 'Иван Петров' };
  await say({ ...about, message: 'Creating Matrix room', action: 'create matrix room' });
  await say({ ...about, message: 'Matrix room created' });
  await say({ ...about, message: 'Fetching messages for forward backfill' });
  await say({ ...about, level: 'debug', message: 'Not handling chat resync event further as portal was created by it' });
}

test('мост Instagram встаёт третьим без ключей приложения. Обновление, возврат и удаление двух других не трогают', async () => {
  give(1, ['0.2612.0', ig1]);
  t.giveApp(APP);
  good(await t.ask('install', '0.2612.0'));
  good(await t.ask('install', '0.2612.0', {}, 'tg'));
  await t.until('двое на связи', () => t.crm.written === 1 && t.crmTg.written === 1);
  const before = [near('wa'), near('tg')];
  good(await t.ask('install', '0.2612.0', {}, 'ig'));
  await t.until('Instagram на связи', () => t.crmIg.written === 1);
  const home = resolve(t.dir, 'programs/ig/0.2612.0');
  assert.deepEqual(readdirSync(home).sort(), ['LICENSE', 'SOURCE.txt', 'mautrix-instagram']);
  assert.match(readFileSync(resolve(home, 'SOURCE.txt'), 'utf8'), /^mautrix-instagram 0\.2612\.0[^]*github\.com\/mautrix\/meta\/tree\/v0\.2612\.0/);
  const [c, d] = [t.config('ig'), t.door('ig')!];
  assert.deepEqual([c.appservice.bot.username, c.logging.min_level, c.bridge.portal_create_filter.list, t.seen('ig').list], ['instagrambot', 'debug', [], []]);
  for (const net of ['wa', 'tg'] as const) assert.ok(['asToken', 'hsToken', 'shared', 'prefix', 'bridge', 'crm', 'pulse', 'needs'].every((k) => d[k as 'bridge'] !== t.door(net)![k as 'bridge']), `с мостом ${net} ничего общего`);
  assert.ok(!JSON.stringify(c).includes(APP.hash), 'ключи Телеграма другому мосту не достались');
  if (process.platform !== 'win32') assert.equal(statSync(resolve(t.dir, 'bridge/ig/config.json')).mode & 0o777, 0o600);
  // «Личное» Instagram: чат по номеру, только для своего аккаунта.
  t.crmIg.deny = [{ chat: '17840000000000009', receiver: '17841400000000001' }];
  await t.until('запрет записан', () => readFileSync(t.crmIg.needs, 'utf8').includes('17840000000000009'));
  give(2, ['0.2702.0', own('Instagram', '0.2702.0', 'crash')], ['0.2701.0', ig2], ['0.2612.0', ig1]);
  good(await t.ask('update', '0.2701.0', {}, 'ig'));
  assert.deepEqual(t.seen('ig').list, [{ id: '17840000000000009', receiver: '17841400000000001' }]);
  assert.equal((await t.ask('update', '0.2702.0', {}, 'ig')).result, 'undone', t.log());
  assert.deepEqual([t.state().nets.ig!.version, t.runs('ig')!.runs.slice(0, 2)], ['0.2701.0', ['0.2612.0', '0.2701.0']]);
  good(await t.ask('back', undefined, {}, 'ig'));
  assert.equal(t.state().nets.ig!.version, '0.2612.0');
  good(await t.ask('remove', undefined, {}, 'ig'));
  assert.deepEqual([t.state().nets.ig, t.door('ig'), t.has('bridge/ig'), t.has('data/bridge/ig'), readdirSync(resolve(t.dir, 'programs/ig'))], [undefined, null, false, false, []]);
  assert.deepEqual([near('wa'), near('tg')], before);
});

test('новая версия ответила, а аккаунт на связь не вышел: прежняя возвращается, и сказано об аккаунте', async () => {
  give(1, ['0.2612.0', ig1]);
  good(await t.ask('install', '0.2612.0', {}, 'ig'));
  await t.until('на связи', () => t.crmIg.written === 1);
  t.b.waits = { start: 15, update: 3, calm: 0.5 };
  give(2, ['0.2701.0', own('Instagram', '0.2701.0', 'lost')], ['0.2612.0', ig1]);
  const job = await t.ask('update', '0.2701.0', {}, 'ig');
  assert.equal(job.result, 'undone', t.log());
  assert.match(JSON.stringify(job.error), /аккаунты за .* не вернулись на связь/);
});

test('отметки о «Запросах»: одна на сообщение, последние двадцать, остаются, пока жив присмотр. Личного нет ни в пульсе, ни в журнале', async () => {
  give(1, ['0.2612.0', ig1]);
  t.giveApp(APP);
  for (const net of ['wa', 'tg', 'ig'] as const) good(await t.ask('install', '0.2612.0', {}, net));
  await t.until('пульс у всех', () => (['wa', 'tg', 'ig'] as const).every((net) => t.pulse(net)));
  assert.deepEqual((['ig', 'wa', 'tg'] as const).map((net) => t.pulse(net)!.requests), [[], undefined, undefined], 'пустой список тоже ответ: служба отметки умеет');
  const began = Date.now();
  await wrote('17840000000000001');
  await t.until('первая отметка', () => marks().length);
  // Обычный чат и событие в нём: к «Запросам» отношения не имеют.
  await say({ message: 'Creating Matrix room', portal_id: '17840000000000002' });
  await say({ level: 'debug', message: 'Handling remote event', bridge_evt_type: 'RemoteEventMessage' });
  await say({ level: 'debug', message: 'Handling remote event', resync_source: 'native request', portal_id: '17840000000000001' });
  await say({ level: 'debug', message: 'No message requests found' });
  await say({ level: 'error', message: 'Failed to fetch message requests', error: 'maximum retries reached: server returned unexpected HTTP status 429' });
  await t.until('ещё три', () => marks().length === 4 && t.pulse('ig')?.signs.limited);
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(marks().length, 4, 'лишних нет');
  // Время ставит присмотр, а он отдельная программа: часы двух программ расходятся на миллисекунды.
  for (const x of marks()) assert.ok(new Date(x).toISOString() === x && Date.parse(x) >= began - 100 && Date.parse(x) <= Date.now() + 100, x);
  assert.deepEqual(marks(), marks().toSorted(), 'старые первыми');
  const last = marks()[3];
  for (let i = 0; i < BRIDGE_REQUESTS - 1; i++) await say({ level: 'debug', message: 'No message requests found' });
  await t.until('держится двадцать', () => marks().length === BRIDGE_REQUESTS && marks()[0] === last);
  // CRM замолчала, и мост останавливали: отметки о написанном до этого сверить ещё можно.
  const kept = marks();
  const { startedAt } = t.pulse('ig')!;
  await t.crmIg.close();
  await t.until('мост остановлен', () => !t.pulse('ig'));
  await t.crmIg.open();
  await t.until('мост вернулся', () => t.pulse('ig') && t.pulse('ig')!.startedAt !== startedAt);
  assert.deepEqual(marks(), kept);
  // Поддельная программа пишет личное и в обычных строках, и в подробных.
  const pulse = readFileSync(t.door('ig')!.pulse, 'utf8');
  for (const x of [...PRIVATE, '17840000000000001', 'instagram.com']) assert.ok(!t.log().includes(x) && !pulse.includes(x), `вышло наружу: ${x}`);
  assert.ok(!/^(debug|trace) /m.test(t.log()) && !/Creating Matrix room|No message requests/.test(t.log()), t.log());
  assert.match(t.log(), /^error Failed to fetch message requests \| error: HTTP status 429$/m);
});

/** Кусок настоящего образца mautrix-instagram 0.2612.0: у сетевой части и у списков отступ не кратен четырём. */
const SAMPLE = `# Network-specific config options
network:
    # Should media be proxied too?
    proxy_media: false
    # Thread backfill settings for syncing older conversations
    thread_backfill:
      # Number of batches (pages) to backfill (-1 for unlimited, 0 to disable)
      batch_count: 0
      batch_delay: 2s

bridge:
    # Should the bridge set names and avatars of private chat portals?
    private_chat_portal_meta: true
    permissions:
        "*": relay
        "example.com": user
logging:
    min_level: debug
    writers:
        - type: stdout
          format: pretty-colored # or json
`;
test('образец настроек моста читается целиком, и незнакомая мосту настройка CRM не проходит молча', async () => {
  const { settingsIn, unknownTo } = (await import(new URL('../../.github/scripts/settings.mjs', import.meta.url).href)) as { settingsIn: (text: string) => [string, string][]; unknownTo: (config: object, sample: string) => string[] };
  assert.deepEqual(settingsIn(SAMPLE).filter(([, x]) => x), [
    ['network.proxy_media', 'false'], ['network.thread_backfill.batch_count', '0'], ['network.thread_backfill.batch_delay', '2s'], ['bridge.private_chat_portal_meta', 'true'], ['bridge.permissions.*', 'relay'], ['bridge.permissions.example.com', 'user'],
    ['logging.min_level', 'debug'], ['logging.writers.type', 'stdout'], ['logging.writers.format', 'pretty-colored'],
  ]);
  const ours = { network: { proxy_media: false, thread_backfill: { batch_count: 0 } }, bridge: { private_chat_portal_meta: false, permissions: { 'crm.local': 'user' } }, logging: { min_level: 'debug', writers: [{ type: 'stdout', format: 'json' }] } };
  assert.deepEqual(unknownTo(ours, SAMPLE), []);
  // Авторы переименовали: наше «имён в описании чата не надо» мост пропустил бы молча.
  assert.deepEqual(unknownTo(ours, SAMPLE.replace('private_chat_portal_meta', 'dm_portal_meta')), ['bridge.private_chat_portal_meta']);
});
