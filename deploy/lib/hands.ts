// Что ход обновления умеет делать с сервером. Сам ход (flow.ts, backup.ts) о systemd и PostgreSQL не знает: на Ubuntu эти руки даёт linux.ts,
// в проверках их заменяют местной базой и обычными процессами.
import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { lstat, open, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Phrase } from '@crm/shared/i18n';
import type { Backup, Job, SystemFile } from '@crm/shared/upgrade/system';
import { swap } from '../../server/src/core/swap.ts';
import type { Measure } from '../../server/src/modules/system/measure.ts';

export interface Held {
  version: string;
  snapshot: string;
  measure: Measure;
  release: () => Promise<void>;
}
export interface RunOptions {
  /** Что подать команде на ввод. */
  input?: string;
  /** Папка данных вместо настоящей: для репетиции. */
  data?: string;
}
export interface Hands {
  /** Имя копии CRM на этом сервере. */
  site: string;
  /** Команда, которой хозяин сервера чинит прерванный переход. */
  mend: string;
  /** Имена баз: рабочая, прежняя на время перехода, временная для проверки копии. */
  names: { main: string; old: string; trial: string };
  paths: {
    /** Сюда пишет только служба, CRM читает. */
    state: string;
    /** Папка данных CRM: файлы, ключ, просьбы. Ей владеет CRM, поэтому верить тому, что здесь лежит, нельзя. */
    data: string;
    backups: string;
    /** Временное место службы. */
    temp: string;
  };
  /** Какие подписи принимать и для какой системы нужны выпуски. */
  keys: string[];
  platform: string;
  /** Папка программы этой версии. */
  program: (version: string) => string;
  current: () => Promise<string>;
  /** Следующий запуск будет с этой версией. */
  use: (version: string) => Promise<void>;
  /** Команда программы (server/src/modules/system/inner.ts) от пользователя CRM. Наружу она не ходит. */
  run: <T>(version: string, base: string, args: string[], o?: RunOptions) => Promise<T>;
  /** Замер вместе со снимком базы: копия и замер видят одно и то же. */
  hold: (version: string, base: string) => Promise<Held>;
  base: {
    exists: (name: string) => Promise<boolean>;
    size: (name: string) => Promise<number>;
    create: (name: string) => Promise<void>;
    copy: (from: string, to: string) => Promise<void>;
    rename: (from: string, to: string) => Promise<void>;
    drop: (name: string) => Promise<void>;
    dump: (name: string, file: string, snapshot?: string) => Promise<void>;
    load: (name: string, file: string) => Promise<void>;
  };
  /** Останавливает CRM: начатые действия доходят до конца. */
  stop: () => Promise<void>;
  /** Запускает и ждёт, пока CRM ответит. Не ответила: ошибка. */
  start: () => Promise<void>;
  /** Страница «Обновляемся» вместо входа. */
  close: () => Promise<void>;
  open: () => Promise<void>;
  free: () => Promise<number>;
  /** Отдаёт файл или папку пользователю CRM. */
  give: (path: string) => Promise<void>;
  /** Другой диск или сервер для копий. null: место не задано. */
  away: {
    /** Сколько дней там лежит копия, которую здесь уже удалили. */
    hold: number;
    /** Отправляет все копии и убирает там названные. Других не трогает, даже если здесь их нет. */
    send: (gone: string[]) => Promise<void>;
  } | null;
  /** Метка этого запуска сервера: по ней видно, что служба не дожила до конца работы. */
  boot: () => Promise<string>;
  alive: (pid: number) => boolean;
  log: (text: string) => void;
}

// ——— Файлы службы ———

/** Файл появляется целиком или не появляется. Имя случайное и новое: в чужой папке по нему нельзя заранее подложить ссылку. */
export async function put(path: string, text: string | Buffer, mode = 0o640, own?: (temp: string) => Promise<void>): Promise<void> {
  const temp = `${path}.${randomUUID().slice(0, 8)}`;
  try {
    await writeFile(temp, text, { flag: 'wx', mode });
    await own?.(temp);
    await swap(temp, path);
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
}
export async function get<T>(path: string): Promise<T | null> {
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
/** Обычный файл из папки, которой владеет не служба: ссылки не открываются, большой файл не читается. */
export async function openForeign(path: string, max: number) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const s = await file.stat();
  if (!s.isFile() || s.size > max) {
    await file.close();
    throw new Error('Не обычный файл или слишком большой');
  }
  return file;
}

/** Копирует файл из чужой папки в свою. */
export async function copyForeign(from: string, to: string, max = Infinity): Promise<void> {
  const file = await openForeign(from, max);
  try {
    await pipeline(file.createReadStream({ autoClose: false }), createWriteStream(to, { flags: 'wx', mode: 0o600 }));
  } finally {
    await file.close().catch(() => {});
  }
}
/** Настоящая папка, а не ссылка в другое место. */
export const isDir = (path: string): Promise<boolean> => lstat(path).then((s) => s.isDirectory(), () => false);

/** На чём остановился переход. Файл есть, а служба не работает: переход прервался, и его надо отменить. */
export interface Moving {
  pid: number;
  boot: string;
  from: string;
  /** Ключ шифрования, который стоял до восстановления чужой копии, base64. */
  key: string | null;
}
/** Что осталось доделать, когда вход уже открыт: сохранить прежнюю базу копией и убрать её. */
export interface After {
  kind: 'update' | 'restore';
  from: string;
  measure: Measure;
  /** Копия, сделанная перед репетицией: новая её заменит. */
  first: string | null;
}
export class State {
  readonly h: Hands;
  constructor(h: Hands) {
    this.h = h;
  }
  private at = (name: string) => resolve(this.h.paths.state, name);
  async load(): Promise<SystemFile> {
    const now = new Date().toISOString();
    return (await get<SystemFile>(this.at('state.json'))) ?? { version: await this.h.current(), since: now, previous: null, job: null, seenAt: now };
  }
  save = (s: SystemFile) => put(this.at('state.json'), JSON.stringify(s));
  async change(fn: (s: SystemFile) => void): Promise<SystemFile> {
    const s = await this.load();
    fn(s);
    await this.save(s);
    return s;
  }
  backups = async (): Promise<Backup[]> => (await get<Backup[]>(this.at('backups.json'))) ?? [];
  saveBackups = (list: Backup[]) => put(this.at('backups.json'), JSON.stringify([...list].sort((a, b) => (a.id < b.id ? 1 : -1))));
  /** Что удалено здесь, но ещё лежит на втором месте. */
  gone = async (): Promise<{ id: string; at: string }[]> => (await get<{ id: string; at: string }[]>(this.at('gone.json'))) ?? [];
  saveGone = (list: { id: string; at: string }[]) => put(this.at('gone.json'), JSON.stringify(list.slice(-1000)));
  /** Законченные работы, новые сверху. */
  async remember(job: Job): Promise<void> {
    const old = (await get<Job[]>(this.at('history.json'))) ?? [];
    await put(this.at('history.json'), JSON.stringify([job, ...old.filter((x) => x.id !== job.id)].slice(0, 100)));
  }
  moving = () => get<Moving>(this.at('moving.json'));
  setMoving = (m: Moving | null) => (m ? put(this.at('moving.json'), JSON.stringify(m), 0o600) : rm(this.at('moving.json'), { force: true }));
  after = () => get<After>(this.at('after.json'));
  setAfter = (a: After | null) => (a ? put(this.at('after.json'), JSON.stringify(a), 0o600) : rm(this.at('after.json'), { force: true }));
}
/** Текст ошибки для людей, который каждый прочтёт на своём языке. */
export const wordsOf = (e: unknown): Phrase => {
  const x = e as { phrase?: Phrase; message?: string } | null;
  return x?.phrase ?? { text: String(x?.message ?? e).slice(0, 1000) };
};
