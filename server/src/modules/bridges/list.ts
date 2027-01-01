// Какие версии мостов проверены и где взять саму программу. Подписанный список приходит вместе с CRM, а более новый лежит там же, где её выпуски.
// Программу скачиваем у авторов и сверяем со списком. Службе отдаём оба файла, и она проверяет их ещё раз сама: словам CRM она не верит.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { archOf, bridgeIn, BRIDGES, BRIDGES_FILE, readBridgeList, type BridgeArch, type BridgeDo, type BridgeList, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { config, root } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { putFile, swap } from '../../core/swap.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { askBridges, askProgram, loadSource, loadToken, placeOf } from '../system/source.ts';
import { ownVersion } from '../system/version.ts';
import { bridgesFile } from './state.ts';

/** Просьба к службе, пока служба о ней не отчиталась. */
export interface Wish {
  id: string;
  do: BridgeDo;
  version: string | null;
  /** null: так решила сама система. */
  by: { id: string; name: string } | null;
  at: string;
  /** loading: CRM ещё скачивает программу. waits: просьба у службы. failed: до службы не дошло или она не ответила. */
  stage: 'loading' | 'waits' | 'failed';
  sent?: string;
  error?: Phrase;
}
/** Одна запись в settings: процессов несколько, и помнить всё это в памяти нельзя. */
export interface Known {
  checkedAt?: string;
  error?: Phrase | null;
  /** Последний список, который принесли, как есть: с подписью. */
  list?: string;
  /** Наибольший номер, который видели: в старом списке могла остаться версия, которую потом отозвали. */
  no?: number;
  nets: Partial<Record<BridgeNet, {
    wish?: Wish;
    /** О какой работе службы уже сказали людям. */
    heard?: string;
    /** О какой версии уже сказали и какую система уже пробовала поставить сама. */
    told?: string;
    tried?: string;
    /** Сказали, что мост не работает, и сказали, что CRM слишком долго молчала. */
    down?: boolean;
    silent?: string;
  }>>;
}
const KEY = 'bridges';
export const loadKnown = async (db: Db): Promise<Known> => ({ nets: {}, ...(await db<{ value: Partial<Known> }[]>`select value from settings where key = ${KEY}`)[0]?.value });
/** Меняет запись под её замком: два процесса не затрут друг друга. */
export async function keep<T>(tx: Db, change: (k: Known) => T): Promise<T> {
  await tx`insert into settings (key, value) values (${KEY}, '{}') on conflict do nothing`;
  const [s] = await tx<{ value: Partial<Known> }[]>`select value from settings where key = ${KEY} for update`;
  const known: Known = { nets: {}, ...s.value };
  const out = change(known);
  await tx`update settings set value = ${tx.json(known as never)} where key = ${KEY}`;
  return out;
}

/** Ключи и место списка подменяются только в проверках. */
export const trust: { keys: readonly string[]; own: string } = { keys: RELEASE_KEYS, own: resolve(root, 'deploy/files', BRIDGES_FILE) };
export const here = (): { crm: string; arch: BridgeArch | null } => ({ crm: ownVersion().version, arch: bridgesFile()?.arch ?? archOf(process.arch) });
const dir = (): string => resolve(config.dataDir, 'bridges');

/** Самый новый из двух списков: принесённый и пришедший с программой. null: нет ни одного или служба уже видела более новый. */
export async function bridgeList(k: Known): Promise<BridgeList | null> {
  const texts = [k.list, await readFile(trust.own, 'utf8').catch(() => undefined)];
  const lists = await Promise.all(texts.flatMap((x) => (x ? [readBridgeList(x, trust.keys)] : [])));
  const list = lists.flatMap((r) => r.list ?? []).sort((a, b) => b.no - a.no)[0];
  return list && list.no >= Math.max(k.no ?? 0, bridgesFile()?.listNo ?? 0) ? list : null;
}
async function hand(text: string): Promise<void> {
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  await putFile(resolve(dir(), BRIDGES_FILE), text, 0o600);
}
/** Спрашивает о новом списке там же, где и о версиях CRM. О компании вместе с вопросом не уходит ничего. */
export async function look(sql: Sql): Promise<void> {
  const place = placeOf(await loadSource(sql));
  if (!place) throw bad('Откуда узнавать о новых версиях, не выбрано. Выберите это на странице «Обновления и копии»');
  const checkedAt = new Date().toISOString();
  try {
    const text = await askBridges(place, await loadToken(sql)).catch((e) => {
      // «Не найдено» у GitHub значит и «выпуска нет», и «хранилище закрыто».
      throw e instanceof AppError && e.code === 'denied' ? bad(tr('Проверенных версий здесь пока не опубликовали')) : e;
    });
    const { list, wrong } = await readBridgeList(text, trust.keys);
    if (wrong) throw bad(tr(wrong.text, wrong.params));
    await atomic(sql, (tx) => keep(tx, (k) => {
      if (list.no < (k.no ?? 0)) throw bad(tr('Там лежит старый список мостов, номер {no}, а CRM уже видела номер {seen}', { no: String(list.no), seen: String(k.no) }));
      Object.assign(k, { checkedAt, error: null, list: text, no: list.no });
    }));
    await hand(text);
  } catch (e) {
    const said = e instanceof AppError ? e : bad(tr('Адрес выпусков не ответил'));
    await atomic(sql, (tx) => keep(tx, (k) => void Object.assign(k, { checkedAt, error: said.phrase })));
    throw said;
  }
}

/** Программа версии на диске CRM, там, где её возьмёт служба. Уже лежит целая: второй раз не качаем. */
export async function needProgram(db: Db, net: BridgeNet, version: string): Promise<void> {
  const k = await loadKnown(db);
  const { arch } = here();
  const f = arch && bridgeIn(await bridgeList(k), net, version)?.files[arch];
  if (!f) throw bad('Этой версии моста нет в списке проверенных');
  if (k.list) await hand(k.list);
  const to = resolve(dir(), `${BRIDGES[net].program}-${version}-${arch}`);
  const sumOf = async (path: string): Promise<string> => {
    const hash = createHash('sha256');
    for await (const x of createReadStream(path)) hash.update(x as Buffer);
    return hash.digest('hex');
  };
  if ((await sumOf(to).catch(() => '')) === f.sha256) return;
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  const temp = `${to}.part`;
  const lost = () => bad(tr('Скачать программу моста не вышло: связь с GitHub прервалась. Повторите. Если сервер не выходит на GitHub, принесите файл сами: как это сделать, написано в справке, страница «{page}»', { page: tr(BRIDGES[net].page) }));
  try {
    const res = await askProgram(f.url, f.size + 1).catch(() => { throw lost(); });
    if (!res.ok || !res.body) throw bad(tr('Страница авторов моста ответила ошибкой {status}', { status: String(res.status) }));
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(temp, { mode: 0o600 })).catch((e: NodeJS.ErrnoException) => {
      throw e.code === 'ENOSPC' ? bad(tr('На диске закончилось место. Освободите его и повторите')) : lost();
    });
    if ((await sumOf(temp)) !== f.sha256) throw bad(tr('Файл программы моста не совпал с проверенным: он скачался не целиком, или его изменили. Ставить его нельзя'));
    await swap(temp, to);
  } finally {
    await rm(temp, { force: true });
  }
}
/** Служба уже положила программу на место: второй экземпляр только занимает диск. */
export async function dropPrograms(net: BridgeNet): Promise<void> {
  for (const name of await readdir(dir()).catch(() => [])) if (name.startsWith(`${BRIDGES[net].program}-`)) await rm(resolve(dir(), name), { force: true });
}
/** Просьбу, на которую служба не ответила, выполнять поздно: включись она через неделю, человек этого уже не ждёт. */
export const dropAsk = (id: string): Promise<void> => rm(resolve(config.dataDir, 'ask', `${id}.json`), { force: true });
export const failed = (e: unknown): Phrase => (e instanceof AppError ? e.phrase : phrase('внутренняя ошибка'));
