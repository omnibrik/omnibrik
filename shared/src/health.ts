// Состояние сервера, сроки хранения накопленного и предупреждения.

/** Сколько хранить. null: всегда. */
export interface Keep {
  /** Дней: удалённые строки, поля и базы в корзине. */
  trash: number;
  /** Дней: уведомления. */
  notices: number | null;
  /** Дней: начатые, но не отправленные формы запуска. Черновик задачи живёт, пока задача открыта. */
  drafts: number | null;
  /** Месяцев: история строк. */
  history: number | null;
  /** Месяцев: журнал действий. */
  audit: number | null;
  /** Месяцев: кто что открывал. */
  views: number | null;
  /** Дней: отправленные веб-хуки. */
  hooks: number;
  /** Дней: прежние значения полей, которые изменил ИИ-агент. */
  copies: number;
  /** Дней: выполненные события и таймеры. Людям они не видны. */
  events: number;
  /** Дней: события, которые не удалось обработать, и поломки программы. По ним ищут причину. */
  failed: number;
}
export type KeepKey = keyof Keep;
export interface ServerRules {
  keep: Keep;
  /** О чём и кому сообщать. null: не сообщать. */
  warn: {
    /** На диске меньше стольких гигабайт. */
    disk: number | null;
    /** Удачной резервной копии нет столько часов. Неудачная копия это тоже повод. */
    backup: number | null;
    /** Очередь событий отстала на столько минут. */
    late: number | null;
    /** За сутки не удалось обработать столько событий. */
    failed: number | null;
    /** За сутки программа сломалась в стольких местах. */
    crash: number | null;
    /** Через сколько часов напомнить, если ничего не исправили. */
    repeat: number;
    /** Кому: роли. Пусто: администраторам. */
    roles: string[];
  };
  sweep: {
    /** В какие часы убирать старое, по времени компании. null: в любое. */
    hours: { from: string; to: string } | null;
    /** Сколько записей удалять за раз. */
    portion: number;
  };
}
export const SERVER_DEFAULT: ServerRules = {
  keep: { trash: 30, notices: 180, drafts: 180, history: null, audit: null, views: 13, hooks: 30, copies: 90, events: 7, failed: 90 },
  warn: { disk: 10, backup: 36, late: 15, failed: 1, crash: 1, repeat: 24, roles: [] },
  sweep: { hours: null, portion: 5000 },
};
/** Наименьший и наибольший срок и можно ли хранить всегда. Журнал нельзя укоротить до пары дней: по нему разбираются, кто что сделал. */
export const KEEP_LIMITS: Record<KeepKey, { min: number; max: number; unit: 'days' | 'months'; always?: boolean }> = {
  trash: { min: 1, max: 3650, unit: 'days' },
  notices: { min: 7, max: 3650, unit: 'days', always: true },
  drafts: { min: 1, max: 3650, unit: 'days', always: true },
  history: { min: 1, max: 240, unit: 'months', always: true },
  audit: { min: 12, max: 240, unit: 'months', always: true },
  views: { min: 3, max: 240, unit: 'months', always: true },
  hooks: { min: 1, max: 365, unit: 'days' },
  copies: { min: 1, max: 3650, unit: 'days' },
  events: { min: 1, max: 365, unit: 'days' },
  failed: { min: 1, max: 365, unit: 'days' },
};
export const WARN_LIMITS = { disk: [1, 10_000], backup: [1, 1000], late: [1, 1440], failed: [1, 100_000], crash: [1, 500], repeat: [1, 720] } as const satisfies Record<string, readonly [min: number, max: number]>;
export const PORTION_LIMITS = [100, 50_000] as const;
/** Сохранённое раньше могло не знать новых свойств. */
export const rulesOf = (saved: Partial<{ [K in keyof ServerRules]: Partial<ServerRules[K]> }> | null | undefined): ServerRules => ({
  keep: { ...SERVER_DEFAULT.keep, ...saved?.keep }, warn: { ...SERVER_DEFAULT.warn, ...saved?.warn }, sweep: { ...SERVER_DEFAULT.sweep, ...saved?.sweep },
});
/** Сроки, которые стали короче: старше них всё удалится. */
export const shorter = (before: Keep, after: Keep): KeepKey[] => (Object.keys(KEEP_LIMITS) as KeepKey[]).filter((k) => after[k] !== null && (before[k] === null || after[k]! < before[k]!));

export interface ServerRulesView {
  rules: ServerRules;
  /** Сколько места занимает каждое, байт. */
  bytes: Partial<Record<KeepKey, number>>;
}

export const PROBLEMS = ['disk', 'backup', 'queue', 'failed', 'crash', 'zone'] as const;
export type ProblemKind = (typeof PROBLEMS)[number];

/** Поломка самой программы. Одинаковые сложены вместе. */
export interface Crash {
  id: string;
  /** Что делала программа: «GET /api/ai» или название фоновой работы. */
  place: string;
  reason: string;
  /** Файл и строка программы. Пусто: узнать не удалось. */
  source: string;
  version: string;
  times: number;
  /** У кого случилось в последний раз. null: в фоновой работе. */
  person: string | null;
  since: string;
  at: string;
}
/** За сколько дней показывать поломки. */
export const CRASH_DAYS = 14;

export interface ServerState {
  at: string;
  /** Работающие процессы сервера. duty: ведёт очередь событий, таймеры и расписания. */
  processes: { host: string; pid: number; duty: boolean; memory: number; startedAt: string }[];
  queue: {
    /** Сколько событий ждёт обработки. */
    waiting: number;
    /** На сколько минут отстаёт самое старое дело: событие или таймер. */
    late: number;
    /** Сколько событий за сутки система так и не смогла обработать. */
    failed: number;
  };
  /** Диск, где лежат файлы. null: узнать не удалось. */
  disk: { free: number; total: number } | null;
  database: { bytes: number; connections: number; most: number };
  /** Итог последней резервной копии. null: копий ещё не было. */
  backup: { at: string; ok: boolean; bytes: number | null; error: string | null } | null;
  /** Поломки программы за CRASH_DAYS, свежие сверху. */
  crashes: Crash[];
  /** Что требует внимания, целыми фразами. */
  problems: { kind: ProblemKind; text: string }[];
}
