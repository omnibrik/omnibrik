// Список проверенных мостов: какие версии чужих программ можно ставить рядом с CRM и какими они должны быть до последнего байта. Запускает владелец проекта на своём компьютере:
//   node server/scripts/release/bridges.ts           сверить с GitHub и подписать. Результат: deploy/files/bridges.json, он уйдёт со следующим выпуском CRM
//   node server/scripts/release/bridges.ts --send    и сразу выложить: список увидят все CRM, новый выпуск для этого не нужен
// Новая версия моста: проверьте её на пробном сервере, допишите сверху в LIST и поднимите no. Размер и сумма: поле digest в сведениях о выпуске на GitHub.
// У моста Instagram до этого сверьте с исходниками новой версии две вещи: слова, которые он пишет сам (BRIDGE_SAYS в server/src/modules/messengers/nets/ig.ts), и строки журнала (deploy/lib/bridge-log.ts). Разойдутся они, и CRM примет его слова за звонок или не заметит «Запросы».
// Версии, вышедшие до 0.2612.0, не добавляйте. Проверено на 0.2611.0: о связи номера она рассказывает мимо сокета CRM («no such host»), и до CRM это не доходит.
// Отозвать версию: mark: 'stop', слова в why, no больше. Строку не убирайте: по ней CRM понимает, что стоит отозванная. Срочную отмечает urgent, её увидят все администраторы.
// Сами программы мы не раздаём: в список попадает только адрес у авторов. Ключ тот же, что у выпусков (make.ts), а слово перед подписью другое.
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { PROJECT_REPO } from '@crm/shared/project';
import { BRIDGES_FILE, BRIDGES_TAG, bridgesToSign, readBridgeList, type BridgeList, type BridgeNet, type BridgeRelease } from '@crm/shared/upgrade/bridges';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { publicOf } from '../../src/modules/system/release.ts';
import { gitToken, hub } from './send.ts';

export const LIST: Omit<BridgeList, 'at'> = {
  no: 1,
  nets: {
    wa: [
      {
        version: '0.2612.0', date: '2026-12-16', mark: 'ok', urgent: false, why: {}, crm: '1.5.0',
        source: 'https://github.com/mautrix/whatsapp/tree/v0.2612.0',
        files: {
          amd64: { url: 'https://github.com/mautrix/whatsapp/releases/download/v0.2612.0/mautrix-whatsapp-amd64', size: 34_145_648, sha256: '6b13460edc879e3da698e8ff88f4b99f8f26c296d05cfec46595a1ae11ac7078' },
          // arm64 у авторов есть, но на таком сервере его ещё не запускали: 31667952 байт, 2e6476f3867bc038a8353eff03381dd536165c5cec72cf05b891fc0ee1060b28.
        },
      },
    ],
    tg: [
      {
        version: '0.2612.0', date: '2026-12-16', mark: 'ok', urgent: false, why: {}, crm: '1.5.0',
        source: 'https://github.com/mautrix/telegram/tree/v0.2612.0',
        files: {
          amd64: { url: 'https://github.com/mautrix/telegram/releases/download/v0.2612.0/mautrix-telegram-amd64', size: 59_725_936, sha256: 'e531139934eecac58e7286f5534d99e52864d7a5e987660e4177500972b97c2b' },
          // arm64 у авторов есть, но на таком сервере его ещё не запускали: 56060304 байт, 34b8ce1db3889b1ab0b7f8d21e8676bf0e0e3d3903760149a2e0b68f84f68ff0.
        },
      },
    ],
    ig: [
      {
        version: '0.2612.0', date: '2026-12-16', mark: 'ok', urgent: false, why: {}, crm: '1.5.0',
        source: 'https://github.com/mautrix/meta/tree/v0.2612.0',
        files: {
          amd64: { url: 'https://github.com/mautrix/meta/releases/download/v0.2612.0/mautrix-instagram-amd64', size: 40_613_680, sha256: '20d8a599bce3fe6d50e84792ec1f85462aea7db742e97b5843b3d2f1768bc90c' },
          // arm64 у авторов есть, но на таком сервере его ещё не запускали: 37861456 байт, 3c87442474dbb1ae4a737f865f6843320bd96fff8dbd6d56872aad8f86cdc2a2.
        },
      },
    ],
  },
};

const root = resolve(import.meta.dirname, '../../..');
/** Куда записать список. Другое место нужно только проверкам. */
const OUT = resolve(process.env.CRM_BRIDGES_OUT ?? resolve(root, 'deploy/files', BRIDGES_FILE));
const releases = (l: Pick<BridgeList, 'nets'>): [BridgeNet, BridgeRelease][] => (Object.entries(l.nets) as [BridgeNet, BridgeRelease[]][]).flatMap(([net, all]) => all.map((r): [BridgeNet, BridgeRelease] => [net, r]));

/** Подписывает и сразу читает тем же, чем прочтут CRM и служба: опечатка обнаружится здесь, а не на чужом сервере. */
export async function signBridges(list: BridgeList, key: KeyObject): Promise<string> {
  const signed = JSON.stringify(list);
  const text = `${JSON.stringify({ signed, sign: sign(null, bridgesToSign(signed), key).toString('base64') })}\n`;
  const back = await readBridgeList(text, [publicOf(key)]);
  if (!back.list || !isDeepStrictEqual(back.list, JSON.parse(signed))) throw new Error('Список записан с ошибкой: проверьте версии, даты, адреса и суммы. Новые версии пишутся сверху');
  return text;
}
/** Чем новый список не может сменить прежний. Пусто: может. */
export function needNext(now: Omit<BridgeList, 'at'>, before: BridgeList | null): void {
  if (!before || isDeepStrictEqual(now.nets, before.nets)) {
    if (before && now.no < before.no) throw new Error(`Номер списка ${now.no} меньше прежнего, ${before.no}`);
    return;
  }
  if (now.no <= before.no) throw new Error(`Список изменился, а номер прежний: поставьте no: ${before.no + 1}. Иначе отозванную версию приняли бы из старого списка`);
  const lost = releases(before).filter(([net, r]) => !now.nets[net]?.some((x) => x.version === r.version)).map(([net, r]) => `${net} ${r.version}`);
  if (lost.length) throw new Error(`Из списка пропали версии: ${lost.join(', ')}. Ненужную не убирают, а отзывают: mark: 'stop'`);
}
interface Asset { id: number; name: string; size: number; state?: string; digest?: string | null }
/** Сверяет размеры и суммы с тем, что показывает GitHub у самих авторов. */
export async function needSame(list: Pick<BridgeList, 'nets'>): Promise<void> {
  for (const [net, r] of releases(list)) {
    if (r.mark !== 'ok') continue;
    for (const f of Object.values(r.files)) {
      const m = new RegExp(`^${hub.web.replaceAll('.', '\\.')}/([\\w.-]+/[\\w.-]+)/releases/download/([\\w.-]+)/([\\w.-]+)$`).exec(f.url);
      if (!m) throw new Error(`${net} ${r.version}: файл должен лежать в выпуске авторов на GitHub, а указано ${f.url}`);
      const res = await fetch(`${hub.api}/repos/${m[1]}/releases/tags/${m[2]}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'crm-release' }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`GitHub не показал выпуск ${m[1]} ${m[2]}: ${res.status}`);
      const a = ((await res.json()) as { assets: Asset[] }).assets.find((x) => x.name === m[3]);
      if (!a) throw new Error(`В выпуске ${m[2]} нет файла ${m[3]}`);
      if (a.size !== f.size || a.digest !== `sha256:${f.sha256}`) throw new Error(`${m[3]} ${m[2]}: у авторов ${a.size} байт, ${a.digest}, а в списке ${f.size} байт, sha256:${f.sha256}`);
    }
  }
}

/** Кладёт список в выпуск с меткой bridges. Последним он не становится: под словом latest CRM ищет список своих версий. */
export async function sendBridges(text: string, repo: string, token: string): Promise<string> {
  const ask = async <T>(method: string, url: string, body?: object | string): Promise<T | null> => {
    const file = typeof body === 'string';
    const r = await fetch(url, {
      method, signal: AbortSignal.timeout(60_000), body: file ? body : body && JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'crm-release', ...(body ? { 'content-type': file ? 'application/octet-stream' : 'application/json' } : {}) },
    });
    if (r.status === 404 && method === 'GET') return null;
    const answer = (await r.json().catch(() => null)) as { message?: string } | null;
    if (!r.ok) throw new Error(`GitHub ответил ${r.status}: ${answer?.message ?? ''}`);
    return answer as T;
  };
  interface Hosted { id: number; html_url: string; assets: Asset[] }
  const at = `${hub.api}/repos/${repo}/releases`;
  const about = { tag_name: BRIDGES_TAG, name: 'Bridges', prerelease: true, draft: false, make_latest: 'false', body: `\`${BRIDGES_FILE}\` is the signed list of bridge versions that were checked with the CRM. The CRM reads it by itself, there is nothing to download here. The programs are published by their authors, the list only names them.` };
  const release = (await ask<Hosted>('GET', `${at}/tags/${BRIDGES_TAG}`)) ?? (await ask<Hosted>('POST', at, { ...about, target_commitish: 'main' }))!;
  // Сначала новый файл, потом убрать прежний: оборвалась связь, и старый список остаётся на месте.
  const temp = `new-${BRIDGES_FILE}`;
  for (const a of release.assets.filter((x) => x.name === temp)) await ask('DELETE', `${at}/assets/${a.id}`);
  const up = (await ask<Asset>('POST', `${hub.uploads}/repos/${repo}/releases/${release.id}/assets?name=${temp}`, text))!;
  if (up.state !== 'uploaded' || up.size !== Buffer.byteLength(text)) throw new Error('Список дошёл до GitHub не целиком. Повторите команду');
  for (const a of release.assets.filter((x) => x.name === BRIDGES_FILE)) await ask('DELETE', `${at}/assets/${a.id}`);
  await ask('PATCH', `${at}/assets/${up.id}`, { name: BRIDGES_FILE });
  return release.html_url;
}

// ——— Ключ ———

const askPass = (): Promise<string> => new Promise((done) => {
  if (process.env.CRM_RELEASE_PASS !== undefined || !process.stdin.isTTY) return done(process.env.CRM_RELEASE_PASS ?? '');
  const line = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  line.question('Пароль от ключа выпусков: ', (x) => { line.close(); console.log(''); done(x); });
  // Набранное не показывается на экране.
  (line as unknown as { _writeToOutput: () => void })._writeToOutput = () => {};
});
async function loadKey(): Promise<KeyObject> {
  const at = resolve(process.env.CRM_RELEASE_KEY ?? join(homedir(), '.crm-release', 'key.pem'));
  if (!existsSync(at)) throw new Error(`Ключа выпусков нет: ${at}. Создайте его: node server/scripts/release/make.ts key`);
  const pem = readFileSync(at, 'utf8');
  const pass = pem.includes('ENCRYPTED') ? await askPass() : undefined;
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: pem, passphrase: pass });
  } catch {
    throw new Error('Ключ выпусков не открылся: проверьте пароль');
  }
  if (!RELEASE_KEYS.includes(publicOf(key))) throw new Error('Этого ключа нет в RELEASE_KEYS (shared/src/upgrade/keys.ts): список, подписанный им, не примет ни одна CRM');
  return key;
}

if (import.meta.main) {
  try {
    const before = existsSync(OUT) ? (await readBridgeList(readFileSync(OUT, 'utf8'), RELEASE_KEYS)).list : null;
    needNext(LIST, before);
    await needSame(LIST);
    const text = before && before.no === LIST.no ? readFileSync(OUT, 'utf8') : await signBridges({ ...LIST, at: new Date().toISOString().slice(0, 10) }, await loadKey());
    writeFileSync(OUT, text);
    console.log(`Список ${LIST.no} подписан: ${OUT}. Запишите его в историю`);
    if (process.argv.includes('--send')) console.log(`Выложен: ${await sendBridges(text, PROJECT_REPO!, gitToken(root))}`);
    else console.log('Чтобы его увидели работающие CRM: node server/scripts/release/bridges.ts --send');
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
