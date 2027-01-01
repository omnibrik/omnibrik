// Договор операций. Операция описывается один раз, а из описания получаются адрес в /api/v1, документ OpenAPI, инструмент MCP, право в ключе и вызов из модуля.
//   registerScope({ id: 'docs', name, about, … })     раздел разрешений, если подходящего ещё нет
//   registerOperation({ id: 'docs.find', … })         сама операция
//   runOperation(app, caller, id, input, { … })       единственный способ её выполнить: здесь права, транзакция, повтор без последствий и журнал
// Операция не проверяет права сама: она зовёт обычные маршруты через ctx.call, а сотрудник там уже сужен разрешениями ключа.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { lang, tr } from '@crm/shared/i18n';
import { EXTRAS, type AskKind, hasExtra, levelOf, LEVELS, reaches, widestLevel, type Extra, type KeyRights, type Level, type OperationView } from '@crm/shared/operations';
import { baseGrant, can, companiesOf, inboxScope, isAdmin, LEAD_IDS, leadMay, MONEY_CAPS, NO_BASE, NO_PROCESS, processGrant, reportVisible, type Cap, type RoleAccess } from '@crm/shared/rights';
import { asJson, type Db, type Sql } from '../db.ts';
import type { SessionUser } from './access.ts';
import { AppError, conflict, forbidden, missing } from './errors.ts';
import { audit } from './events.ts';
import { runInside, type SetupLog } from './inside.ts';
import { inputError, precise } from './read.ts';
import { trDeep } from '@crm/shared/translate';

type Kind = Exclude<Level, 'none'>;
/**
 * Что труднее вернуть, чем обычную правку. outside: двигает заявку дальше, спрашивать не о чем. forever: отменить нельзя.
 * Остальное совпадает с вопросами полного доступа (ASK_BEFORE): money деньги, access администратор и вход, upkeep обновление и восстановление,
 * send данные в новый чужой сервис, clients сообщения клиентам.
 */
export type Effect = 'outside' | 'forever' | Exclude<AskKind, 'remove'>;
export const askOf = (e: Effect | undefined): AskKind | null => (e === undefined || e === 'outside' ? null : e === 'forever' ? 'remove' : e);

export interface OperationScope {
  /** Латиницей, хранится в разрешениях ключей. */
  id: string;
  /** Для людей, через mark(). */
  name: string;
  about: string;
  /** Какие общие права владельца ключа действуют внутри операций этого раздела. Остальные общие права в операциях не действуют. */
  caps?: Partial<Record<Kind, Cap[]>>;
  /** На какие объекты разрешение дают отдельно. Без этого раздел открывают целиком. */
  objects?: (db: Db, user: SessionUser) => Promise<{ id: string; name: string }[]>;
  levels?: Level[];
}
const scopes = new Map<string, OperationScope>();
export const registerScope = (s: OperationScope): void => void scopes.set(s.id, s);
export const listScopes = (): OperationScope[] => [...scopes.values()];

/** От чьего имени идёт работа. user: полные права сотрудника, rights: что из них разрешено этому подключению. */
export interface Caller {
  user: SessionUser;
  rights: KeyRights;
  /** Чем сделано: попадает в журнал. kind: key, agent, plugin. */
  via: { kind: string; id: string; name: string };
}
export interface OperationContext {
  app: FastifyInstance;
  /** Внутри меняющей операции это её транзакция: пишите только через неё. */
  sql: Db;
  /** Сотрудник, права которого уже сужены разрешениями. */
  user: SessionUser;
  caller: Caller;
  rights: KeyRights;
  /** Внутренний маршрут от имени этого сотрудника: те же проверки, что в интерфейсе, и в той же транзакции. */
  call: <T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<T>;
  /** То же с полными правами владельца ключа. Только там, где отдельное разрешение уже проверено: например, рамки выдачи ролей считаются от настоящих прав человека. */
  whole: OperationContext['call'];
  /** Выяснилось по ходу дела: например, среди ролей оказался администратор. ИИ-агент после этого спросит человека, а сделанное отменится. */
  effect: (e: Effect) => void;
  /** В ответе есть текст посторонних: письмо, переписка, форма клиента. После него агент с полным доступом снова спрашивает перед необратимым. */
  foreign: () => void;
  may: (scope: string, objectId: string, level?: Kind) => boolean;
  /** Разрешение на отдельный объект. level по умолчанию: вид самой операции. */
  need: (scope: string, objectId: string, level?: Kind) => void;
  /** Убрать за собой то, что лежит вне базы, если операция не состоялась. */
  undo: (fn: () => Promise<void>) => void;
}
export interface Operation<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> {
  /** Имя навсегда: 'rows.find'. Оно же конец адреса в API. */
  id: string;
  /** Для людей, через mark(). */
  title: string;
  /** Когда вызывать и что вернётся. Читают и люди, и ИИ-агент. */
  about: string;
  /** Раздел разрешений. Несколько: подходит любой. null: доступно любому ключу. */
  scope: string | string[] | null;
  /** read ничего не меняет; remove удаляет или отменяет. */
  kind: Kind;
  /** Без этого отдельного разрешения операции для ключа нет. */
  extra?: Extra;
  /** У каждого поля .describe('…'). Незнакомое поле это ошибка, а не молчание. */
  input: I;
  /** Чего здесь нет, то в ответ не попадёт. */
  output: O;
  example?: z.input<I>;
  /** Операция сама ведёт транзакции: Idempotency-Key, пробный запуск и ctx.effect для неё не действуют. */
  own?: boolean;
  /** Нет значения: обычная запись, у неё есть история. С ним ИИ-агент операцию сам не выполняет, а готовит человеку кнопку, если владелец не разрешил иначе. */
  effect?: Effect;
  /** Что показать человеку, которого агент просит подтвердить, если сами поля ему ничего не скажут: у модуля это права, а не текст файла. */
  confirm?: (app: FastifyInstance, user: SessionUser, input: Record<string, unknown>) => Promise<{ name: string; value: string }[]>;
  /** Как вернуть то, что сделано: одной фразой для ИИ-агента. */
  back?: (output: z.output<O>, input: z.output<I>) => string | null;
  /** Обычные слова, по которым операцию ищут, если их нет в названии и описании. */
  words?: string;
  /** Что записать в журнал: id затронутого, без значений. */
  trace?: (output: z.output<O>, input: z.output<I>) => Record<string, Json>;
  run: (input: z.output<I>, ctx: OperationContext) => Promise<z.input<O>>;
}
const operations = new Map<string, Operation>();
export function registerOperation<I extends z.ZodObject, O extends z.ZodType>(op: Operation<I, O>): void {
  if (!/^[a-z]+(\.[a-z]+)+$/.test(op.id)) throw new Error(`Имя операции: ${op.id}`);
  operations.set(op.id, { ...op, input: op.input.strict() } as unknown as Operation);
}
export const getOperation = (id: string): Operation | undefined => operations.get(id);
export const listOperations = (): Operation[] => [...operations.values()];
export const scopesOf = (op: Operation): string[] => (op.scope === null ? [] : [op.scope].flat());

/** Есть ли эта операция у подключения: по ней строится и список инструментов ИИ-агента. */
export function allows(rights: KeyRights, op: Operation): boolean {
  if (op.extra && !hasExtra(rights, op.extra)) return false;
  return op.scope === null || scopesOf(op).some((s) => reaches(widestLevel(rights, s), op.kind));
}

/** Ошибка, в которой человеку или агенту предлагают варианты. */
export class ChoiceError extends AppError {
  options: { id: string; name: string }[];
  constructor(message: string, options: { id: string; name: string }[], status = 400) {
    super(status, 'choose', message);
    this.options = options;
  }
}

// ——— Права ———

/**
 * Сотрудник, у которого осталось только разрешённое. Прошлые роли заменяет одна: в ней права по каждому объекту уже пересечены с разрешениями,
 * поэтому обычные проверки в маршрутах ничего не знают о ключах и не могут их обойти.
 */
export async function narrow(db: Db, user: SessionUser, rights: KeyRights, inScopes: string[]): Promise<SessionUser> {
  const { access } = user;
  // Полный доступ проверен на входе: effectiveRights в modules/api/keys.ts. Там же отброшен просроченный и чужой.
  // Отметка key остаётся: по ней личные чаты закрыты и агенту администратора.
  if (rights.full && isAdmin(access)) return { ...user, key: rights };
  const [o] = await db<{ bases: string[]; reports: string[]; processes: { id: string; kind: string }[] }[]>`select array(select id::text from bases) as bases, array(select id::text from reports) as reports,
    (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind_id)), '[]') from processes) as processes`;
  const caps = new Set<Cap>();
  for (const id of inScopes) {
    const level = widestLevel(rights, id);
    for (const [step, list] of Object.entries(scopes.get(id)?.caps ?? {})) if (reaches(level, step as Level)) for (const c of list) caps.add(c);
  }
  if (hasExtra(rights, 'personal')) caps.add('personal');
  if (hasExtra(rights, 'code')) caps.add('code');
  if (hasExtra(rights, 'roles')) caps.add('roles');
  const own = [...caps].filter((c) => can(access, c));
  // Ставки и оклады людей ключ видит, только если ему открыта зарплата.
  const pay = levelOf(rights, 'payroll') !== 'none';
  const lead = Object.fromEntries(LEAD_IDS.map((id) => [id, leadMay(access, id) && (pay || (id !== 'rates' && id !== 'pay'))]));
  const role: RoleAccess = {
    roleId: '', admin: false, caps: own, lead, bases: { '*': NO_BASE }, kinds: { '*': NO_PROCESS }, processes: {}, sections: {}, reports: {}, calculators: {},
    inbox: levelOf(rights, 'inbox') === 'none' ? 'none' : inboxScope(access), companies: companiesOf(access, own.filter((c) => MONEY_CAPS.includes(c))) ?? undefined,
  };
  for (const id of o.bases) {
    const level = levelOf(rights, 'bases', id);
    const g = baseGrant(access, id);
    // Базы ключ не видит, но закрытое от человека закрыто и здесь: по этому списку прячется телефон во «Входящих».
    if (level === 'none') {
      if (g.hidden.length) role.bases[id] = { ...NO_BASE, hidden: g.hidden };
      continue;
    }
    const [write, remove] = [reaches(level, 'write'), reaches(level, 'remove')];
    role.bases[id] = { ...NO_BASE, view: g.view, create: write && g.create, edit: write ? g.edit : 'none', remove: remove ? g.remove : 'none', hidden: g.hidden, readonly: g.readonly, ...(hasExtra(rights, 'secrets') ? { reveal: g.reveal } : {}), ...(g.limits ? { limits: g.limits } : {}) };
  }
  const open: string[] = [];
  for (const p of o.processes) {
    const level = levelOf(rights, 'processes', p.id);
    if (level === 'none') continue;
    open.push(p.id);
    const g = processGrant(access, p.id, p.kind);
    const write = reaches(level, 'write');
    role.processes[p.id] = { start: write && g.start, watch: g.watch, edit: write && g.edit };
  }
  for (const id of o.reports) if (levelOf(rights, 'reports', id) !== 'none' && reportVisible(access, id)) role.reports[id] = { view: true };
  const ownIds = access.ownIds?.filter((id) => reaches(levelOf(rights, 'processes', id), 'write'));
  return { ...user, key: rights, access: { ...access, ownIds, roles: [role] }, onlyProcesses: open.length < o.processes.length ? open : undefined };
}

// ——— Выполнение ———

/** Операция может поменять и устройство системы. Историю ведёт модуль config, здесь только место для него. run: транзакция операции или своя. */
export const setupLog: { open?: (run: <T>(fn: (tx: Db) => Promise<T>) => Promise<T>, caller: Caller) => SetupLog } = {};

export interface RunOptions {
  /** Проверить и показать результат, но ничего не записать. */
  dry?: boolean;
  /** Ключ от повторов: второй такой же запрос за сутки вернёт ответ первого. */
  once?: string;
  /** Последняя проверка внутри транзакции, когда всё уже записано: ошибка отменяет операцию целиком. */
  check?: (tx: Db, output: any, effects: Effect[]) => Promise<void>;
}
export interface RunResult {
  output: any;
  /** Ответ взят из прошлого такого же запроса. */
  repeated: boolean;
  /** В ответе есть текст посторонних. */
  foreign?: boolean;
  /** Операция поменяла устройство системы: номер записи истории, по нему её откатывают. */
  history?: number | null;
}

/** Ключ не трогает ключи, вход и пароль того, от чьего имени работает: иначе украденный ключ навсегда отнял бы систему у хозяина. */
/** Сервер свернул бы такой адрес: /bases/../keys это /keys, и проверка ниже прочитала бы не то, что откроется. */
const CROOKED = /\/(\.|%2e){1,2}(?=[/?#]|$)|[\\#]/i;
const OWNER_ONLY = /^\/(keys|oauth|agents|signin|login|logout|password-slips|me\/password)(?=[/?]|$)/;
function needOthers(user: SessionUser, method: string, url: string, body: unknown): void {
  if (CROOKED.test(url.split('?')[0])) throw missing(tr('Такого объекта нет, или он не открыт этому ключу'));
  const own = url === `/users/${user.id}` && typeof body === 'object' && body !== null && ('login' in body || 'roleIds' in body);
  if (OWNER_ONLY.test(url) || own || (method !== 'GET' && new RegExp(`^/users/${user.id}/(password|signin|block|dismiss)`).test(url))) throw forbidden(tr('Свои пароль, вход и роли человек меняет только сам, в интерфейсе'));
}

class Rollback extends Error {
  result: RunResult;
  constructor(result: RunResult) {
    super('dry');
    this.result = result;
  }
}
const codeOf = (e: unknown) => String((e as { code?: unknown } | null)?.code ?? '');
const isClash = (e: unknown) => !(e instanceof AppError) && ['40P01', '40001', '55P03'].includes(codeOf(e));

function denied(op: Operation): AppError {
  if (op.extra) return forbidden(tr('Этому ключу нужно отдельное разрешение «{name}». Его включают в настройках ключа', { name: tr(EXTRAS[op.extra].name) }));
  // Например, channels.*: такого раздела нет в списке разрешений, и добавить его ключу нельзя.
  if (!scopesOf(op).some((s) => scopes.has(s))) return forbidden(tr('Эту операцию вызывает только модуль. Обычному ключу и агенту она не открывается'));
  const names = scopesOf(op).map((s) => tr('«{name}: {LEVELS}»', { name: tr(scopes.get(s)?.name ?? s), LEVELS: tr(LEVELS[op.kind]).toLowerCase() }));
  return forbidden(tr('Этому ключу нужно разрешение {name}. Его добавляют в настройках ключа', { name: names.join(tr(' или ')) }));
}

export { inputError, precise };
/** Обрезанный программой текст приносит половину эмодзи или нулевой знак. Адрес внутреннего запроса из такого не собрать, поэтому чистим до разбора. */
const wellFormed = (raw: unknown): unknown => (/\\u(0000|d[89a-f])/.test(JSON.stringify(raw)) ? JSON.parse(asJson(raw)) : raw);
/** Проверенные значения операции. Ошибка называет каждое поле и говорит, что с ним не так. */
export function readInput(op: Operation, raw: unknown): any {
  const r = op.input.safeParse(wellFormed(raw ?? {}), { error: inputError });
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const i of precise(r.error.issues).slice(0, 20)) {
    if (i.code === 'unrecognized_keys') for (const k of i.keys) fields[[...i.path, k].join('.')] = tr('Такого поля у операции нет');
    else fields[i.path.join('.') || '_'] = tr(i.message);
  }
  throw new AppError(400, 'bad', tr('Проверьте поля запроса: {names}', { names: Object.entries(fields).map(([k, v]) => (k === '_' ? v : `${k}: ${v}`)).join('; ') }), fields);
}

/** Операция, разрешённая этому подключению. */
export function needOperation(rights: KeyRights, id: string): Operation {
  const op = operations.get(id);
  if (!op) throw missing(tr('Операции «{id}» нет. Список операций: /api/v1/openapi.json', { id }));
  if (!allows(rights, op)) throw denied(op);
  return op;
}

export async function runOperation(app: FastifyInstance, caller: Caller, id: string, raw: unknown, o: RunOptions = {}): Promise<RunResult> {
  const op = needOperation(caller.rights, id);
  const input = readInput(op, raw);
  const sql: Sql = app.sql;
  const user = await narrow(sql, caller.user, caller.rights, scopesOf(op));

  let strangers = false;
  let changed: number | null = null;
  const perform = async (db: Db, tx: Db | null, undone: (() => Promise<void>)[], effects: Effect[], redo?: ((db: Db) => Promise<void>)[]): Promise<any> => {
    const { rights } = caller;
    const setup = op.kind === 'read' ? undefined : setupLog.open?.((fn) => (tx ? fn(tx) : (sql.begin((own) => fn(own)) as ReturnType<typeof fn>)), caller);
    const as = (who: SessionUser): OperationContext['call'] => async (method, url, body) => {
      needOthers(user, method, url, body);
      const r = await runInside({ tx, userId: who.id, user: who, setup, via: caller.via, redo }, () => app.inject({ method, url: `/api${url}`, headers: { 'x-crm': '1', 'x-lang': lang() }, ...(body === undefined ? {} : { payload: body as object }) }));
      const reply = r.headers['content-type']?.toString().includes('json') ? r.json() : null;
      if (r.statusCode < 400) return reply;
      const e = reply?.error;
      if (e?.code === 'clash') throw Object.assign(new Error('clash'), { code: '40001' });
      // 502 и 503 с понятной причиной (почта не настроена, очередь занята) это ответ, а не поломка.
      if (r.statusCode >= 500 && (!e?.message || e.code === 'crash')) throw new Error(`${method} ${url}: ${e?.message ?? r.statusCode}`);
      throw new AppError(r.statusCode, e?.code ?? 'bad', e?.message ?? tr('Не получилось'), e?.fields);
    };
    const ctx: OperationContext = {
      app, sql: db, user, caller, rights,
      may: (scope, objectId, level = op.kind) => reaches(levelOf(rights, scope, objectId), level),
      need(scope, objectId, level = op.kind) {
        const have = levelOf(rights, scope, objectId);
        // Закрытое для ключа неотличимо от несуществующего.
        if (have === 'none') throw missing(tr('Такого объекта нет, или он не открыт этому ключу'));
        if (!reaches(have, level)) throw denied({ ...op, scope, kind: level, extra: undefined });
      },
      undo: (fn) => void undone.push(fn),
      call: as(user),
      whole: as(caller.user),
      effect(e) {
        if (op.own) throw new Error(`${op.id}: у операции со своими транзакциями effect задают заранее`);
        effects.push(e);
      },
      foreign: () => void (strangers = true),
    };
    const output = op.output.parse(await op.run(input as never, ctx));
    changed = (await setup?.save()) ?? null;
    if (op.kind !== 'read') await audit(db, { userId: user.id, action: 'operation', entity: caller.via.kind, entityId: caller.via.id, title: caller.via.name, data: { operation: op.id, ...op.trace?.(output as never, input as never) } });
    return output;
  };

  // Отменить сделанное своей транзакцией нельзя, поэтому «вхолостую» такая операция не запускается вовсе.
  if (op.own && op.kind !== 'read' && o.dry) throw new AppError(400, 'bad', tr('У этой операции нет пробного запуска'));
  const hash = createHash('sha256').update(JSON.stringify([op.id, input])).digest();
  const already = (old: { hash: Buffer; reply: Json }): RunResult => {
    if (!hash.equals(old.hash)) throw new AppError(422, 'repeat', tr('С этим Idempotency-Key уже был другой запрос. Для нового запроса нужен новый ключ'));
    return { output: old.reply, repeated: true };
  };
  if (op.kind === 'read' || op.own) {
    const alone = async (): Promise<RunResult> => ({ output: await perform(sql, null, [], []), repeated: false, foreign: strangers, history: changed });
    if (op.kind === 'read' || !o.once) return alone();
    // Общей транзакции нет, поэтому ключ занимают заранее, а ответ дописывают после. Второе письмо или второе нажатие хуже, чем просьба проверить самому.
    const mine = await sql`insert into operation_replies (via, key, hash) values (${caller.via.id}, ${o.once}, ${hash}) on conflict (via, key) do nothing returning 1`;
    const [old] = mine.length ? [] : await sql<{ hash: Buffer; reply: Json }[]>`select hash, reply from operation_replies where via = ${caller.via.id} and key = ${o.once}`;
    if (old && old.reply === null && hash.equals(old.hash)) throw conflict(tr('Такой же запрос с этим Idempotency-Key ещё выполняется или оборвался на середине. Проверьте, сделано ли дело, и только потом повторите с новым ключом'));
    if (!mine.length && old) return already(old);
    try {
      const r = await alone();
      await sql`update operation_replies set reply = ${sql.json(r.output as never)} where via = ${caller.via.id} and key = ${o.once}`;
      return r;
    } catch (e) {
      // Отказ ничего не сделал: тот же ключ можно прислать снова.
      if (e instanceof AppError) await sql`delete from operation_replies where via = ${caller.via.id} and key = ${o.once}`;
      throw e;
    }
  }

  for (let i = 0; ; i++) {
    const undone: (() => Promise<void>)[] = [];
    const seen: ((db: Db) => Promise<void>)[] = [];
    try {
      return (await sql.begin(async (tx) => {
        if (o.once && !o.dry) {
          // Второй такой же запрос ждёт здесь, пока первый не закончится, и получает его ответ.
          const mine = await tx`insert into operation_replies (via, key, hash) values (${caller.via.id}, ${o.once}, ${hash}) on conflict (via, key) do nothing returning 1`;
          if (!mine.length) {
            const [old] = await tx<{ hash: Buffer; reply: Json }[]>`select hash, reply from operation_replies where via = ${caller.via.id} and key = ${o.once}`;
            if (!old) throw Object.assign(new Error('clash'), { code: '40001' });
            return already(old);
          }
        }
        const effects: Effect[] = op.effect ? [op.effect] : [];
        const result = { output: await perform(tx, tx, undone, effects, o.dry ? seen : undefined), repeated: false, foreign: strangers, history: changed };
        await o.check?.(tx, result.output, effects);
        if (o.dry) throw new Rollback(result);
        if (o.once) await tx`update operation_replies set reply = ${tx.json(result.output as never)} where via = ${caller.via.id} and key = ${o.once}`;
        return result;
      })) as RunResult;
    } catch (e) {
      for (const fn of undone) await fn().catch((x) => console.error(tr('Уборка после операции:'), x));
      if (e instanceof Rollback) {
        // Ничего не записано, но строки в ответе видны: они тратят предел просмотров и остаются в журнале, как любой просмотр.
        for (const count of seen) await count(sql);
        return e.result;
      }
      if (!isClash(e)) throw e;
      if (i >= 4) throw conflict(tr('Это же сейчас меняет кто-то ещё. Повторите запрос чуть позже'));
      await sleep(20 * 2 ** i * (0.5 + Math.random()));
    }
  }
}

// ——— Описание для машин ———

/** Описания полей в готовой JSON Schema на языке запроса. */
export function translate(node: unknown, whole = false): unknown {
  if (Array.isArray(node)) return node.map((x) => translate(x));
  if (typeof node !== 'object' || node === null) return node;
  return Object.fromEntries(Object.entries(node).filter(([k]) => whole || k !== '$schema').map(([k, v]) => [k, k === 'description' && typeof v === 'string' ? tr(v) : translate(v)]));
}
/** JSON Schema 2020-12 на языке запроса: подходит и для OpenAPI 3.1, и для MCP. */
export const schemaOf = (schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> =>
  translate(z.toJSONSchema(schema, { io, unrepresentable: 'any' })) as Record<string, unknown>;

export const viewOf = (op: Operation): OperationView => ({
  id: op.id, title: tr(op.title), about: tr(op.about), scopes: scopesOf(op), kind: op.kind, extra: op.extra ?? null, input: schemaOf(op.input, 'input'), output: schemaOf(op.output, 'output'), example: trDeep(op.example ?? {}) as Record<string, unknown>,
});
