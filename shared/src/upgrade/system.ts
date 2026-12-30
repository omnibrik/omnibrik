// Обновление, копии и пожелания: то, что одинаково знают сервер, служба обновления (deploy) и страница настроек.
import type { Lang, Phrase } from '../i18n.ts';
import { live, mark, tr } from '../i18n.ts';

// ——— Версии ———

/** Третье число: исправления. Второе: новые функции. Первое: версия требует внимания администратора. */
export const VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const numbers = (v: string): number[] => v.split('.').map(Number);
export function compareVersions(a: string, b: string): number {
  const [x, y] = [numbers(a), numbers(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}
/** Только исправления: такую версию можно ставить без человека, если это включено. */
export const isFix = (from: string, to: string): boolean => compareVersions(to, from) > 0 && numbers(from)[0] === numbers(to)[0] && numbers(from)[1] === numbers(to)[1];
export const needsCare = (from: string, to: string): boolean => numbers(to)[0] > numbers(from)[0];

// ——— Что нового ———

export const NEWS_PARTS = live({ new: 'Новое', changed: 'Изменилось', todo: 'Нужно сделать', fixed: 'Исправлено' });
export type NewsPart = 'new' | 'changed' | 'todo' | 'fixed';
export interface News {
  version: string;
  /** ГГГГ-ММ-ДД */
  date: string;
  about: string;
  parts: { kind: NewsPart; items: string[] }[];
}
/** Список изменений написан на каждом языке системы отдельным файлом. */
export const NEWS_FILES: Record<Lang, string> = { en: 'CHANGELOG.md', ru: 'CHANGELOG.ru.md' };
export type AllNews = Partial<Record<Lang, News[]>>;
/** На языке читающего, а если такого списка нет, то на английском. */
export const newsFor = (all: AllNews, l: Lang): News[] => all[l] ?? all.en ?? Object.values(all)[0] ?? [];
/** Чем списки на двух языках расходятся: одни и те же версии, разделы и число пунктов. */
export function sameNews(a: News[], b: News[]): string[] {
  const shape = (n: News) => [`${n.version}, ${n.date}`, ...n.parts.map((p) => `${p.kind}: ${p.items.length}`)].join('; ');
  const [x, y] = [a.map(shape), b.map(shape)];
  return Array.from({ length: Math.max(x.length, y.length) }, (_, i) => (x[i] === y[i] ? '' : `${x[i] ?? '…'} ≠ ${y[i] ?? '…'}`)).filter(Boolean);
}
const TITLES: Record<string, NewsPart> = { новое: 'new', изменилось: 'changed', 'нужно сделать': 'todo', исправлено: 'fixed', new: 'new', changed: 'changed', 'to do': 'todo', fixed: 'fixed' };
/** Разбирает список изменений. wrong: что в нём не так, пусто значит всё понято. */
export function parseNews(text: string): { news: News[]; wrong: string[] } {
  const news: News[] = [];
  const wrong: string[] = [];
  let part: News['parts'][number] | null = null;
  for (const [i, raw] of text.replaceAll('\r\n', '\n').split('\n').entries()) {
    const line = raw.trim();
    const no = i + 1;
    const now = news.at(-1);
    if (line.startsWith('## ')) {
      const m = /^## (\d+\.\d+\.\d+), (\d{4}-\d{2}-\d{2})$/.exec(line);
      if (!m || !VERSION.test(m[1]) || Number.isNaN(Date.parse(m[2]))) wrong.push(tr('строка {line}: заголовок версии пишется так: ## 1.2.0, 2027-03-01', { line: no }));
      if (m && now && compareVersions(m[1], now.version) >= 0) wrong.push(tr('строка {line}: новые версии пишутся сверху', { line: no }));
      news.push({ version: m?.[1] ?? '', date: m?.[2] ?? '', about: '', parts: [] });
      part = null;
    } else if (!now || !line || line.startsWith('<!--')) continue;
    else if (line.startsWith('### ')) {
      const kind = TITLES[line.slice(4).toLowerCase()];
      if (!kind) wrong.push(tr('строка {line}: раздел «{name}» неизвестен. Есть: {names}', { line: no, name: line.slice(4), names: Object.keys(TITLES).join(', ') }));
      else now.parts.push((part = { kind, items: [] }));
    } else if (line.startsWith('- ')) {
      if (part) part.items.push(line.slice(2));
      else wrong.push(tr('строка {line}: пункт стоит вне раздела', { line: no }));
    } else if (part?.items.length) part.items.push(`${part.items.pop()} ${line}`);
    else now.about = now.about ? `${now.about} ${line}` : line;
  }
  for (const n of news) if (!n.about && !n.parts.some((p) => p.items.length)) wrong.push(tr('{version}: не написано, что нового', { version: n.version }));
  return { news, wrong };
}

// ——— Работа службы обновления ———

/** Что умеет служба на сервере. Сама CRM только просит: прав на это у неё нет. */
export type JobKind = 'backup' | 'rehearse' | 'update' | 'restore';
export const STAGES = live({
  verify: 'Проверить подпись, место на диске и переход',
  copy: 'Сделать полную копию',
  try: 'Восстановить копию отдельно и проверить её',
  rehearse: 'Отрепетировать на копии',
  close: 'Закрыть вход и дождаться начатых действий',
  move: 'Перевести данные',
  check: 'Проверить, что всё на месте',
  open: 'Открыть вход',
});
export type StageId = 'verify' | 'copy' | 'try' | 'rehearse' | 'close' | 'move' | 'check' | 'open';
export const JOB_STAGES: Record<JobKind, StageId[]> = {
  backup: ['copy', 'try'],
  rehearse: ['verify', 'copy', 'rehearse'],
  update: ['verify', 'copy', 'rehearse', 'close', 'move', 'check', 'open'],
  restore: ['verify', 'rehearse', 'close', 'move', 'check', 'open'],
};
/** Настоящая система меняется, начиная с этого шага. */
export const TOUCHES: StageId = 'close';

/** Что проверила система после перехода: одна строка на вопрос. */
export interface CheckLine {
  id: string;
  ok: boolean;
  text: Phrase;
}
export interface Job {
  id: string;
  kind: JobKind;
  /** Версия до и после. У копии обе одинаковые. */
  from: string;
  to: string;
  /** Копия, которую восстанавливают. */
  backup: string | null;
  startedAt: string;
  finishedAt: string | null;
  stage: StageId;
  /** ok: сделано. failed: не сделано, рабочую систему не трогали. undone: не сделано, рабочая система возвращена как была. broken: вернуть не вышло, нужен человек. */
  result: 'ok' | 'failed' | 'undone' | 'broken' | null;
  error: Phrase | null;
  report: CheckLine[] | null;
  /** Кто просил. null: по расписанию. */
  by: string | null;
}
export type BackupKind = 'daily' | 'hand' | 'update' | 'restore';
export const BACKUP_KINDS: Record<BackupKind, string> = { daily: mark('По расписанию'), hand: mark('Сделана вручную'), update: mark('Перед обновлением'), restore: mark('Перед восстановлением') };
export interface Backup {
  /** Имя папки: 20270101-030000-daily. */
  id: string;
  at: string;
  version: string;
  kind: BackupKind;
  bytes: number;
  /** Восстанавливали ли её на пробу. */
  tried: { at: string; ok: boolean; error: Phrase | null } | null;
  /** Ушла ли на другой диск или сервер. null: место не задано. */
  away: { at: string; ok: boolean; error: Phrase | null } | null;
}
export const BACKUP_ID = /^\d{8}-\d{6}-(daily|hand|update|restore)$/;
/** Копии, которые не удалит никто, кроме хозяина сервера: три последние целые, три последние по расписанию и та, по которой возвращаются. Копию по расписанию кнопкой не сделать, поэтому взломанная CRM не вытеснит настоящие копии новыми. Список идёт от новых к старым. */
export function keptBackups(list: { id: string; kind: BackupKind; tried: { ok: boolean } | null }[], previous?: string | null): string[] {
  const good = list.filter((b) => b.tried?.ok !== false);
  return [...good.slice(0, 3), ...good.filter((b) => b.kind === 'daily').slice(0, 3)].map((b) => b.id).concat(previous ?? []);
}

/** Файл state.json: его пишет служба, а CRM только читает. */
export interface SystemFile {
  version: string;
  /** С какого времени работает эта версия. */
  since: string;
  /** Куда можно вернуться: прежняя версия и копия, сделанная в миг обновления. */
  previous: { version: string; backup: string } | null;
  job: Job | null;
  /** Когда служба последний раз просыпалась: давно значит, что просьбы никто не читает. */
  seenAt: string;
}
/** Просьба к службе: файл в папке ask. */
export interface Ask {
  id: string;
  /** forget: удалить копию. Просит только человек. */
  kind: JobKind | 'forget';
  /** Файл выпуска в папке releases, для rehearse и update. */
  file?: string;
  version?: string;
  backup?: string;
  /** Поставить без человека: служба ещё раз проверит, что это только исправления. */
  auto?: boolean;
  by: string | null;
}
export const ASK_ID = /^[0-9a-f-]{36}$/;

// ——— Страница «Обновления и копии» ———

export interface ReleaseView {
  version: string;
  date: string;
  /** Что вышло после нашей версии, новое сверху. */
  news: News[];
  bytes: number;
  /** Файл уже на сервере. */
  ready: boolean;
  /** Прямая ссылка на файл: по ней его скачивает человек. null: о версии знаем только из загруженного файла. */
  url: string | null;
  /** Страница выпуска на GitHub. */
  page: string | null;
  /** Файл этой версии есть только для другой системы, например linux-x64 вместо linux-arm64: кнопкой её не поставить. */
  other: { their: string; ours: string } | null;
  care: boolean;
  fix: boolean;
}
export interface SystemView {
  version: string;
  since: string | null;
  /** Есть ли на сервере служба обновления. Без неё страница показывает только версию и новости. */
  managed: boolean;
  /** Почему службы нет. plain: CRM запустили без неё, tools: нет программ pg_dump и pg_restore. */
  off: 'plain' | 'tools' | null;
  /** Может ли этот человек восстановить систему из копии и вернуть прежнюю версию: правило restoreWho. */
  mayRestore: boolean;
  /** Служба давно не просыпалась. */
  asleep: boolean;
  /** Прокси есть, а сервер о нём не знает: у всех один адрес. */
  proxy: boolean;
  /** Откуда узнаём о новых версиях: github это выпуски проекта, иначе адрес. Пусто: ниоткуда. */
  source: string;
  /** Хранилище на GitHub, которое сейчас спрашивают, и хранилище самого проекта: «владелец/хранилище». */
  repo: string | null;
  project: string | null;
  /** Вписан ли ключ доступа к закрытому хранилищу. */
  token: boolean;
  checkedAt: string | null;
  checkError: string | null;
  release: ReleaseView | null;
  /** Ждут своего часа или службы. */
  asks: { id: string; kind: JobKind | 'forget'; version: string | null; backup: string | null; at: string; by: string | null; state: 'waiting' | 'loading' | 'sent' | 'done'; error: string | null }[];
  job: (Omit<Job, 'error' | 'report'> & { error: string | null; report: { ok: boolean; text: string }[] | null }) | null;
  /** Прошлые обновления и репетиции. */
  past: SystemView['job'][];
  previous: { version: string; backup: string; at: string; since: { requests: number; rows: number; operations: number } | null } | null;
  backups: (Omit<Backup, 'tried' | 'away'> & { tried: { at: string; ok: boolean; error: string | null } | null; away: { at: string; ok: boolean; error: string | null } | null })[];
}

// ——— Пожелания и ошибки ———

export const WISH_KINDS: Record<WishKind, string> = { idea: mark('Предложение'), bug: mark('Ошибка') };
export type WishKind = 'idea' | 'bug';
export const WISH_STATES: Record<WishState, string> = { new: mark('Новое'), doing: mark('В работе'), done: mark('Сделано'), declined: mark('Не будем') };
export type WishState = 'new' | 'doing' | 'done' | 'declined';
export interface Wish {
  id: string;
  kind: WishKind;
  text: string;
  /** Адрес страницы, с которой написали. */
  page: string;
  version: string;
  fileId: string | null;
  state: WishState;
  note: string;
  createdAt: string;
  /** Кто написал. В своём списке не нужно. */
  user: { id: string; name: string } | null;
}
