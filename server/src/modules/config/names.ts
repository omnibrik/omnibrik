// Постоянные ключи объектов: по ним документ узнаёт объект после переименования и в другой системе.
import type { Db } from '../../db.ts';

export interface ConfigObject {
  id: string;
  name: string;
  /** Готовый ключ, если он у объекта уже есть. */
  key?: string | null;
  /** Лежит в архиве: в документ не попадает, но документ может его вернуть. */
  archived?: boolean;
}

export const KEY = /^[a-z][a-z0-9_]{0,59}$/;
const LETTERS: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h', і: 'i',
};
/** «Менеджер продаж» → menedzher_prodazh. */
export function slug(name: string): string {
  const text = [...name.toLowerCase()].map((c) => LETTERS[c] ?? c).join('').normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/, '');
  return !text ? 'item' : /^[a-z]/.test(text) ? text : `n_${text}`;
}
/** На эти ключи опирается код. Обычный объект с таким названием получает другой ключ. */
const RESERVED = ['admin', 'staff', 'salary', 'main'];

interface Known extends ConfigObject {
  key: string;
}

export class Names {
  private db: Db;
  private saved: Map<string, Map<string, string>>; // scope → object_id → key
  private scopes = new Map<string, { byId: Map<string, Known>; byKey: Map<string, Known> }>();

  private constructor(db: Db, saved: Names['saved']) {
    this.db = db;
    this.saved = saved;
  }
  static async open(db: Db): Promise<Names> {
    const saved: Names['saved'] = new Map();
    for (const r of await db<{ scope: string; key: string; object_id: string }[]>`select scope, key, object_id from config_keys`) {
      if (!saved.has(r.scope)) saved.set(r.scope, new Map());
      saved.get(r.scope)!.set(r.object_id, r.key);
    }
    return new Names(db, saved);
  }
  /** Та же память ключей, но запросы идут в другую транзакцию или точку возврата. */
  on(db: Db): Names {
    const next = new Names(db, this.saved);
    next.scopes = this.scopes;
    return next;
  }

  /** Запоминает объекты раздела. Тем, у кого ключа ещё нет, даёт его и сохраняет. */
  async load(scope: string, objects: ConfigObject[]): Promise<void> {
    const saved = this.saved.get(scope) ?? new Map<string, string>();
    this.saved.set(scope, saved);
    const taken = new Set([...saved.values(), ...objects.map((o) => o.key).filter((k) => k != null)]);
    for (const o of objects) {
      const own = o.key && KEY.test(o.key) ? o.key : null;
      const base = own ?? slug(o.name);
      for (let key = base, n = 2; !saved.has(o.id); key = `${base}_${n++}`) {
        if (!own && (taken.has(key) || RESERVED.includes(key))) continue;
        // Соседний запрос может называть этот же объект в тот же миг. Верно то имя, которое сохранилось первым.
        await this.db`insert into config_keys (scope, key, object_id) values (${scope}, ${key}, ${o.id}) on conflict do nothing`;
        const [kept] = await this.db<{ key: string }[]>`select key from config_keys where scope = ${scope} and object_id = ${o.id}`;
        if (kept) saved.set(o.id, kept.key);
        else if (own) await this.save(scope, own, o.id);
        taken.add(saved.get(o.id) ?? key);
      }
    }
    const list = objects.map((o): Known => ({ ...o, key: saved.get(o.id)! }));
    this.scopes.set(scope, { byId: new Map(list.map((o) => [o.id, o])), byKey: new Map(list.map((o) => [o.key, o])) });
  }
  private async save(scope: string, key: string, id: string): Promise<void> {
    const saved = this.saved.get(scope)!;
    for (const [old, k] of saved) if (k === key) saved.delete(old);
    await this.db`delete from config_keys where scope = ${scope} and object_id = ${id}`;
    await this.db`insert into config_keys (scope, key, object_id) values (${scope}, ${key}, ${id}) on conflict (scope, key) do update set object_id = excluded.object_id`;
    saved.set(id, key);
  }
  /** Новый объект из документа получает свой ключ оттуда. */
  async add(scope: string, key: string, id: string, name = key): Promise<void> {
    if (!this.saved.has(scope)) this.saved.set(scope, new Map());
    await this.save(scope, key, id);
    if (!this.scopes.has(scope)) this.scopes.set(scope, { byId: new Map(), byKey: new Map() });
    const s = this.scopes.get(scope)!;
    const known: Known = { id, key, name };
    s.byId.set(id, known);
    s.byKey.set(key, known);
  }

  key = (scope: string, id: string): string | null => this.scopes.get(scope)?.byId.get(id)?.key ?? null;
  byKey = (scope: string, key: string): Known | null => this.scopes.get(scope)?.byKey.get(key) ?? null;
  /** Все живые объекты раздела. */
  live = (scope: string): Known[] => [...(this.scopes.get(scope)?.byId.values() ?? [])].filter((o) => !o.archived);
}
