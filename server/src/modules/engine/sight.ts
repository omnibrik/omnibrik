// Кому что видно в заявке. Само правило считает showOf из shared/src/sight.ts, здесь выясняется, кем человек приходится заявке. Сюда приходят все,
// кто показывает значения заявки: карточки, отчёты, файлы, документы, Телеграм, веб-хуки. Новый выход берёт значения отсюда же.
import { coverData, isCovered, isEmpty, isSecretRef, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { FormField, ProcessDef } from '@crm/shared/process';
import { can, isAdmin, leads, owns, processGrant, reachOf } from '@crm/shared/rights';
import { blindEyes, commonField, openOf, ruled, seenField, seeOf, showFor, showOf, showOutside, viewedFields, viewOf, widest, withCurrency, withRules, type Eyes, type Show, type Viewer } from '@crm/shared/sight';
import { allSteps, formOf, locate } from '@crm/shared/tree';
import type { SessionUser } from '../../core/access.ts';
import { loadChoices } from '../../core/choices.ts';
import { openRefs } from '../../core/vault.ts';
import type { Db, Fragment } from '../../db.ts';
import { logView } from '../guard/views.ts';
import { loadDef } from './defs.ts';

const f = (x: unknown) => x as Fragment;

/** Что нужно знать о заявке. */
export interface Case {
  id: string;
  process_id: string;
  version: number;
  starter_id: string | null;
  team_id: string | null;
  finished_at?: Date | null;
}
export interface SeeOptions {
  /** Поля, которые человек сейчас заполняет: их названия он видит в любом случае. */
  own?: ReadonlySet<string>;
}
const DAY = 86_400_000;

export class Sight {
  readonly def: ProcessDef;
  readonly eyes: Eyes;
  private rules: Map<string, FormField>;
  /** Правил в процессе нет: поля и значения те же, что до появления этих правил. */
  readonly plain: boolean;
  private everyone: boolean;
  constructor(def: ProcessDef, eyes: Eyes, everyone = false) {
    const r = ruled(def);
    this.def = def;
    this.eyes = eyes;
    this.rules = new Map(r.fields.map((x) => [x.id, x]));
    this.plain = !r.any;
    this.everyone = everyone;
  }
  /** Человек приходится заявке ещё кем-то. */
  touch(who: Viewer): void {
    (this.eyes.touches as Set<Viewer>).add(who);
  }
  private rule(x: FieldDef): FieldDef {
    const known = this.rules.get(x.id);
    // Настройки поля у формы шага свои, а правило видимости одно на всю заявку.
    return known?.see ? ({ ...x, see: known.see } as FieldDef) : x;
  }
  show(x: FieldDef, o: SeeOptions = {}): Show {
    const own = !!o.own?.has(x.id);
    const r = this.rule(x);
    if (own && !seeOf(r)) return showOf({ ...r, personal: undefined }, { ...this.eyes, only: null });
    const show = showOf(r, this.eyes);
    return own ? widest(show, 'filled') : show;
  }
  /** Как открыть закрытое. null: этому человеку нельзя. */
  opening(x: FieldDef): 'button' | 'login' | null {
    return openOf(this.rule(x), this.eyes);
  }
  /** Поле глазами этого человека. null: для него этого поля нет. */
  field<F extends FieldDef>(x: F, o: SeeOptions = {}): F | null {
    const r = this.rule(x) as F;
    if (this.everyone && seeOf(r)) return commonField(r) as F;
    const show = this.show(x, o);
    const seen = seenField(r, show, show !== 'full' && this.opening(x) !== null);
    // Рядом есть поля с правилом, и кнопка «Открыть» на странице стоит. У поля без правила она появится, только если сработает.
    return seen && !seeOf(r) && !this.plain && isCovered(seen) && !this.opening(x) ? { ...seen, locked: true } : seen;
  }
  fields<F extends FieldDef>(list: F[], o: SeeOptions = {}): F[] {
    return withCurrency(list.flatMap((x) => this.field(x, o) ?? []), list);
  }
  /** Можно ли показать само значение целиком. */
  full = (x: FieldDef): boolean => {
    const seen = this.field(x);
    return !!seen && !isCovered(seen);
  };
  /** Текст, один на всех, глазами этого человека: названия закрытых для него полей из журнала и ошибок убираются. */
  clean(text: string, data: RowData): string {
    if (this.plain) return text;
    let out = text;
    for (const x of this.rules.values()) {
      const show = x.see || this.eyes.only ? this.show(x) : 'full';
      if (show === 'full') continue;
      if (show === 'none' && x.name.trim()) out = out.replaceAll(`«${x.name}»`, '«•••»').replaceAll(`${x.name}:`, '•••:');
      // Текст мог появиться раньше, чем правило: само значение в нём тоже закрывается.
      const v = data[x.id];
      if (typeof v === 'string' && v.length >= 4 && !isEmpty(v)) out = out.replaceAll(v, '•••');
    }
    return out;
  }
}

/** Глаза «всех сразу»: для группы в Телеграме и других мест, где неизвестно, кто прочитает. */
export const everyoneSees = (def: ProcessDef): Sight => new Sight(def, blindEyes({ personal: true }), true);

/** Чьи задачи сделаны и чьи открыты: по ним видно, на каких шагах человек работал. */
const workedSteps = async (db: Db, userId: string, requestId: string) =>
  (await db<{ step_id: string; done: boolean }[]>`select distinct step_id, done_by = ${userId} as done from tasks where request_id = ${requestId} and (done_by = ${userId} or (status = 'open' and assignee_id = ${userId}))`);

/** Чьими глазами смотрит сотрудник. extra: чем он ещё приходится заявке, например стоит в очереди на свободную задачу. */
export async function sightOf(db: Db, user: SessionUser, r: Case, o: { def?: ProcessDef; step?: string } = {}): Promise<Sight> {
  const def = o.def ?? (await loadDef(db, r.process_id, r.version));
  const admin = isAdmin(user.access);
  const personal = can(user.access, 'personal');
  const { any } = ruled(def);
  const choices = await loadChoices(db);
  const base = { admin, personal, personalBy: choices.sightPersonal, openWho: choices.sightOpenWho, openHow: choices.sightOpenHow, closed: r.finished_at ? Math.floor((Date.now() - r.finished_at.getTime()) / DAY) : null };
  const steps = await workedSteps(db, user.id, r.id);
  const touches = new Set<Viewer>(user.roleIds.map((id): Viewer => `role:${id}`));
  if (r.starter_id === user.id) touches.add('starter');
  if (steps.length) touches.add('doers');
  for (const s of steps) touches.add(`step:${s.step_id}`);
  // Свободная задача: пока её никто не взял, она ещё ничья. Показать ли её целиком, решает компания.
  if (o.step && choices.sightFree) touches.add(`step:${o.step}`).add('doers');
  if (!any && base.openWho !== 'lead') return new Sight(def, blindEyes({ ...base, touches }));

  const [p] = await db<{ kind_id: string; lead_id: string | null; watch_roles: string[]; issued: boolean }[]>`select p.kind_id, x.lead_id, r.watch_roles, exists (select 1 from issued_rows i where i.request_id = r.id and i.user_id = ${user.id}) as issued
    from requests r join processes p on p.id = r.process_id left join teams x on x.id = r.team_id where r.id = ${r.id}`;
  if (p?.issued) touches.add('doers');
  if (p?.lead_id === user.id || leads(user.access, r.team_id)) touches.add('lead');
  if (owns(user.access, r.process_id)) touches.add('owner');
  const { watch } = processGrant(user.access, r.process_id, p?.kind_id ?? null);
  if (watch === 'all' || (watch === 'team' && !!r.team_id && reachOf(user.access).includes(r.team_id)) || p?.watch_roles.some((x) => user.roleIds.includes(x))) touches.add('watch');

  const filled = new Set<string>();
  if (touches.has('starter')) for (const x of def.form) filled.add(x.id);
  for (const s of steps) if (s.done) for (const x of formOf(locate(def.steps, s.step_id)?.step)) filled.add(x.id);
  return new Sight(def, blindEyes({ ...base, touches, filled, only: onlyViewed(def, touches, [...steps.map((s) => s.step_id), ...(o.step ? [o.step] : [])]) }));
}
/** Человек пришёл в заявку только исполнителем шагов, которым автор выбрал, что показать. */
function onlyViewed(def: ProcessDef, touches: ReadonlySet<Viewer>, stepIds: string[]): Set<string> | null {
  if (!stepIds.length || (['starter', 'lead', 'owner', 'watch'] as const).some((x) => touches.has(x))) return null;
  const out = new Set<string>();
  for (const id of stepIds) {
    const own = viewedFields(locate(def.steps, id)?.step);
    if (!own) return null;
    for (const x of own) out.add(x);
  }
  return out;
}

/** Значения под уже увиденные поля. Секрет, который автор разрешил показать сразу, открывается здесь, и это попадает в журнал. */
export async function seenData(db: Db, userId: string | null, seen: FieldDef[], data: RowData, requestId?: string): Promise<RowData> {
  const out = coverData(seen, Object.fromEntries(seen.filter((x) => !isEmpty(data[x.id])).map((x) => [x.id, data[x.id]])));
  const sealed = seen.flatMap((x) => { const v = data[x.id]; return x.type !== 'secret' && !x.shut && isSecretRef(v) ? [{ x, id: v.secret }] : []; });
  if (!sealed.length) return out;
  const open = await openRefs(db, sealed.map((s) => s.id));
  for (const { x, id } of sealed) {
    if (!open.has(id)) delete out[x.id];
    else {
      out[x.id] = open.get(id)!;
      if (userId) await logView(db, userId, { kind: 'reveal', requestId, field: x, once: true });
    }
  }
  return out;
}

/** Поле, каким оно уходит в другой сервис, модуль или ИИ. Автор вставил его в шаг сам, поэтому без отдельного правила оно уходит как есть. null: не уходит. */
export function forService(x: FieldDef | undefined): FieldDef | null | undefined {
  const show = showOutside(seeOf(x), 'service');
  if (!x || show === null) return x;
  return seenField(x, show, false);
}
/** Поле глазами клиента: в кабинете, в сообщении, в письме, на странице по ссылке. null: клиент его не видит. */
export function forClient(x: FieldDef | undefined, also: Viewer[] = []): FieldDef | null | undefined {
  const see = seeOf(x);
  return x && see ? seenField(x, showFor(see, new Set<Viewer>(['client', ...also])), false) : x;
}

// ——— Схема процесса для того, кто его не меняет ———

/** Поля, которые этому человеку не откроются ни в одной заявке процесса: он не узнаёт и того, что они есть. */
export function neverSeen(user: SessionUser, p: { id: string; kindId: string }, def: ProcessDef): Set<string> {
  const { any, fields } = ruled(def);
  const g = processGrant(user.access, p.id, p.kindId);
  if (!any || isAdmin(user.access) || g.edit) return new Set();
  const leader = (user.access.ledIds ?? []).length > 0;
  const mine = allSteps(def.steps).filter((s) => {
    // Уведомление человек только читает, исполнителем оно его не делает.
    const who = s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator' || s.kind === 'ai' || s.kind === 'issue' ? s.who : null;
    return !!who && (who.kind === 'role' ? user.roleIds.includes(who.roleId) : who.kind === 'user' ? who.userId === user.id : who.kind === 'starter' ? g.start : who.kind === 'lead' ? leader : who.kind === 'ref');
  });
  const touches = new Set<Viewer>(user.roleIds.map((id): Viewer => `role:${id}`));
  for (const s of mine) touches.add(`step:${s.id}`).add('doers');
  if (g.start) touches.add('starter');
  if (leader) touches.add('lead');
  if (owns(user.access, p.id)) touches.add('owner');
  if (g.watch !== 'none') touches.add('watch');
  const fills = new Set([...(g.start ? def.form : []), ...mine.flatMap(formOf)].map((x) => x.id));
  return new Set(fields.filter((x) => x.see && !fills.has(x.id) && x.see.rest === 'none' && !x.see.who.some((y) => y.show !== 'none' && touches.has(y.who))).map((x) => x.id));
}
/** Описание процесса без названий таких полей. Сами поля остаются на местах, чтобы схема не распалась. */
export function forReader(user: SessionUser, p: { id: string; kindId: string }, def: ProcessDef): ProcessDef {
  const closed = neverSeen(user, p, def);
  return closed.size ? withRules(def, (x) => (closed.has(x.id) ? { id: x.id, name: tr('Закрытое поле'), type: x.type } : x)) : def;
}

// ——— То же правило в запросе: для отчётов, где у каждой заявки свой ответ ———

export interface SightSql {
  /** Значение видно целиком. */
  full: Fragment;
  /** Видно хотя бы, что оно есть. */
  some: Fragment;
  /** Правило открывает поле всем и всегда, и от заявки ответ не зависит. */
  always?: boolean;
}
/** null: правил у поля нет, и отчёт читает его как обычно. Заявка в запросе названа r. */
export async function sightSql(db: Db, user: SessionUser, p: { id: string; kindId: string }): Promise<(fieldId: string) => SightSql | null> {
  if (isAdmin(user.access)) {
    // Администратор видит всё, но закрытое от него самого открывает кнопкой в заявке, а не отчётом.
    const choices = await loadChoices(db);
    return bySql(db, await versions(db, p.id), (see, x) => (see ? { full: showOf(x, blindEyes({ admin: true, personal: true, personalBy: choices.sightPersonal, touches: new Set(user.roleIds.map((id): Viewer => `role:${id}`)) })) === 'full' ? f(db`true`) : f(db`false`), some: f(db`true`) } : null));
  }
  const personal = can(user.access, 'personal');
  const { sightPersonal } = await loadChoices(db);
  const { watch } = processGrant(user.access, p.id, p.kindId);
  const at = (steps: string[] | null) => f(db`exists (select 1 from tasks t where t.request_id = r.id and (t.done_by = ${user.id} or (t.status = 'open' and t.assignee_id = ${user.id})) ${steps ? db`and t.step_id = any(${steps})` : db``})`);
  const lead = f(db`(r.team_id = any(${user.access.ledIds ?? []}::uuid[]))`);
  const watches = watch === 'all' ? f(db`true`) : f(db`(r.watch_roles && ${user.roleIds}::uuid[] ${watch === 'team' ? db`or r.team_id = any(${reachOf(user.access)}::uuid[])` : db``})`);
  const touch = (who: Viewer, x: FormField, def: ProcessDef): Fragment => {
    if (who === 'starter') return f(db`(r.starter_id is not distinct from ${user.id})`);
    if (who === 'doers') return f(db`(${at(null)} or exists (select 1 from issued_rows i where i.request_id = r.id and i.user_id = ${user.id}))`);
    if (who === 'filler') {
      const steps = allSteps(def.steps).filter((s) => formOf(s).some((y) => y.id === x.id)).map((s) => s.id);
      return f(db`(exists (select 1 from tasks t where t.request_id = r.id and t.done_by = ${user.id} and t.step_id = any(${steps})) ${def.form.some((y) => y.id === x.id) ? db`or r.starter_id is not distinct from ${user.id}` : db``})`);
    }
    if (who.startsWith('step:')) return at([who.slice(5)]);
    if (who.startsWith('role:')) return user.roleIds.includes(who.slice(5)) ? f(db`true`) : f(db`false`);
    if (who === 'lead') return lead;
    if (who === 'owner') return owns(user.access, p.id) ? f(db`true`) : f(db`false`);
    return who === 'watch' ? watches : f(db`false`);
  };
  const any = (list: Fragment[]): Fragment => (list.length ? f(db`(${list.map((x, i) => db`${i ? db` or ` : db``}coalesce(${x}, false)`)})`) : f(db`false`));
  return bySql(db, await versions(db, p.id), (see, x, def) => {
    const narrow = allSteps(def.steps).filter((s) => viewOf(s) && !viewedFields(s)!.has(x.id)).map((s) => s.id);
    if (!see && !narrow.length) return null;
    // Пришёл только исполнителем шага, которому показывают не всё.
    const cut = narrow.length ? f(db`not (${at(narrow)} and not ${at(allSteps(def.steps).filter((s) => !narrow.includes(s.id)).map((s) => s.id))} and not ${any([touch('starter', x, def), lead, watches, touch('owner', x, def)])})`) : f(db`true`);
    if (!see) return { full: cut, some: cut };
    if (!narrow.length && !x.personal && see.rest === 'full' && see.who.every((y) => y.show === 'full') && see.later?.do !== 'dots') return { full: f(db`true`), some: f(db`true`), always: true };
    if (x.personal && !personal && sightPersonal === 'both') return { full: f(db`false`), some: f(db`false`) };
    const with_ = (ok: (s: Show) => boolean) => any(see.who.filter((y) => ok(y.show)).map((y) => touch(y.who, x, def)));
    const none = f(db`not ${any(see.who.map((y) => touch(y.who, x, def)))}`);
    const level = (ok: (s: Show) => boolean) => f(db`(${cut} and (${with_(ok)} ${ok(see.rest) ? db`or ${none}` : db``}))`);
    const late = see.later?.do === 'dots' ? f(db`and (r.finished_at is null or r.finished_at > now() - make_interval(days => ${see.later.days}))`) : f(db``);
    return { full: f(db`(${level((s) => s === 'full')} ${late})`), some: level((s) => s !== 'none') };
  });
}
/** Заявки идут по разным версиям процесса, и правило у каждой своё. */
async function versions(db: Db, processId: string): Promise<{ version: number; def: ProcessDef }[]> {
  const list = await db<{ version: number }[]>`select version from process_versions where process_id = ${processId} order by version`;
  return Promise.all(list.map(async ({ version }) => ({ version, def: await loadDef(db, processId, version) })));
}
function bySql(db: Db, list: { version: number; def: ProcessDef }[], make: (see: FormField['see'], x: FormField, def: ProcessDef) => SightSql | null): (fieldId: string) => SightSql | null {
  return (id) => {
    const groups = new Map<string, { versions: number[]; sql: SightSql | null }>();
    for (const { version, def } of list) {
      const x = ruled(def).fields.find((y) => y.id === id);
      if (!x) continue;
      const key = JSON.stringify([x.see ?? null, x.personal ?? false, allSteps(def.steps).filter((s) => viewOf(s)).map((s) => [s.id, viewedFields(s)!.has(id)]), allSteps(def.steps).filter((s) => formOf(s).some((y) => y.id === id)).map((s) => s.id), def.form.some((y) => y.id === id)]);
      if (!groups.has(key)) groups.set(key, { versions: [], sql: make(x.see, x, def) });
      groups.get(key)!.versions.push(version);
    }
    const all = [...groups.values()];
    if (all.every((g) => !g.sql)) return null;
    const part = (of: 'full' | 'some') => f(db`(case ${all.map((g) => db`when r.version = any(${g.versions}::int[]) then ${g.sql ? g.sql[of] : db`true`} `)} else true end)`);
    return { full: part('full'), some: part('some'), ...(all.every((g) => !g.sql || g.sql.always) ? { always: true } : {}) };
  };
}

/** Что ответить тому, кто открывает закрытое, а ему нельзя. */
export const notYours = (): string => tr('Открыть это может тот, кто работает с заявкой: возьмите в ней задачу');
export type { Json };
