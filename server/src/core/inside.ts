// Документ настройки меняет систему теми же маршрутами, что и интерфейс, но все они работают в одной транзакции и от имени одного сотрудника.
// Поэтому у документа те же проверки и права, что у человека за экраном, а ошибка в середине отменяет всё.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Db, Sql } from '../db.ts';
import type { SessionUser } from './access.ts';

/** Кто следит за устройством системы, пока операция зовёт маршруты: модуль config. see: сейчас изменятся эти разделы, save: записать разницу в историю. */
export interface SetupLog {
  see: (parts: string[]) => Promise<void>;
  /** id записи истории. null: устройство не поменялось. */
  save: () => Promise<number | null>;
}

interface Inside {
  /** null: обычные соединения, без общей транзакции. */
  tx: Db | null;
  userId: string;
  /** Уже готовый сотрудник: операция по ключу передаёт его с суженными правами. Без него права читаются из базы. */
  user?: SessionUser;
  /** Нет: историю ведёт сам вызвавший. */
  setup?: SetupLog;
  /** За вызовом стоит человек, который давно не подтверждал вход: маршруты с needFresh откажут и здесь. */
  stale?: boolean;
  /** Работает не сам человек, а его ИИ-агент, программа или модуль: журнал просмотров их различает. */
  via?: { kind: string; id: string; name: string };
  /** Пробный запуск отменит всё записанное, но показанное уже увидели: эти счёты повторяются после отмены. */
  redo?: ((db: Db) => Promise<void>)[];
  /** id баз и полей, которые уходят этим же документом: друг другу и остальному они уйти не мешают. */
  leaving?: ReadonlySet<string>;
}
const store = new AsyncLocalStorage<Inside>();

/** null: обычный запрос. Снаружи это состояние задать нельзя, только вызовом runInside на сервере. */
export const inside = (): Inside | null => store.getStore() ?? null;
/** Базы и поля, которых после этого документа не будет. */
export const leaving = (): string[] => [...(store.getStore()?.leaving ?? [])];
/** await внутри обязателен: app.inject начинает работу только тогда, когда его ждут. */
export const runInside = <T>(o: Inside, fn: () => PromiseLike<T>): Promise<T> => store.run(o, async () => await fn());

/** После чтения тела запроса Node может потерять контекст. Без него маршрут записал бы мимо общей транзакции, поэтому запрос помнит его сам. */
const kept = new WeakMap<object, Inside>();
export function openInside(req: object): Inside | null {
  const own = inside();
  if (own) kept.set(req, own);
  return own;
}
export function keepInside(req: object, done: () => void): void {
  const own = kept.get(req);
  if (own) store.run(own, done);
  else done();
}

type Savepoint = Db & { savepoint: (fn: unknown) => Promise<unknown> };

/** Соединение для маршрутов: внутри runInside это общая транзакция, а begin становится точкой возврата в ней. */
export function ambient(sql: Sql): Sql {
  return new Proxy(sql, {
    apply: (target, _self, args) => Reflect.apply((store.getStore()?.tx ?? target) as never, undefined, args),
    get(target, name) {
      const tx = store.getStore()?.tx as Savepoint | undefined;
      if (tx && name === 'begin') return (...args: unknown[]) => tx.savepoint(args.at(-1));
      return Reflect.get(tx ?? target, name);
    },
  });
}
