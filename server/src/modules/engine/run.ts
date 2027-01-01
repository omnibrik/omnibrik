// Заявка во время перехода: где она стоит, куда идёт дальше и что при этом отменяется.
import { setTimeout as sleep } from 'node:timers/promises';
import { ExprError } from '@crm/shared/expr';
import { phrase, type Phrase, recall, told, tr } from '@crm/shared/i18n';
import type { NoticeKind } from '@crm/shared/notices';
import { isEmpty, type Json, type RowData } from '@crm/shared/fields';

import { unconfirmed } from '@crm/shared/ai';
import type { Executor, ProcessDef, Step } from '@crm/shared/process';
import { commonShow, seeOf } from '@crm/shared/sight';
import { allSteps, closesAfter, locate, requestFields, trail } from '@crm/shared/tree';
import { doerStep } from '@crm/shared/values';
import { withFormulas } from '../../core/rows.ts';
import { choiceOf } from '../../core/choices.ts';
import { dropSlots } from '../../core/slots.ts';
import { hideInRequest } from '../../core/vault.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { emit, notify } from '../../core/events.ts';
import { tooFar } from '../../core/read.ts';
import type { Db, Sql } from '../../db.ts';
import { answerUrls } from './answer.ts';
import { loadDef } from './defs.ts';
import { closeIssued } from './issue.ts';
import { crewOf, editorsOf, People, type Crew } from './people.ts';
import { execute, stepPhrase, undone } from './steps.ts';
import { loadWorkdays, zoned, type Workdays } from './time.ts';
import { finishRow, saveRow, stopPass, takeRow, type LoopRow, type RowPick } from './each.ts';
import { Values, type Subject } from './values.ts';

export const MAX_AUTO = 500;
export const MAX_DEPTH = 5;

/** Параллельная развилка, внутри которой стоит метка. */
export interface Fork {
  id: number;
  step: string;
  branch: string;
}
/** Место, где стоит заявка. В параллельных ветках меток несколько. */
export interface Token {
  id: number;
  step: string;
  /** Который раз заявка пришла на этот шаг. 0: шаг ещё не начат. */
  visit: number;
  at: Fork[];
  since: string;
  /** Чего ждёт. Нет значения: шаг можно выполнять. each: пока обработаются строки; sent: пока решится судьба сообщения клиенту; paper: пока соберётся документ; consent: пока клиент ответит на него. */
  wait?: 'task' | 'time' | 'change' | 'rows' | 'shift' | 'http' | 'tool' | 'ai' | 'module' | 'code' | 'reply' | 'child' | 'answer' | 'each' | 'sent' | 'paper' | 'consent' | 'error';
  error?: string;
  /** Та же причина до перевода: каждый читает её на своём языке. */
  why?: Phrase;
  /** Комментарий, с которым заявку вернули назад. */
  note?: string;
  /** Кто его написал, если возвращает не отказ, а шаг «Возврат назад». Нет поля: возвращает отказ. */
  by?: string | null;
  /** Кто решает, если подтверждающих несколько. */
  voters?: string[];
  child?: string;
  /** О нехватке строк уже сообщили. */
  told?: boolean;
  /** О том, что на смене никого нет, уже записали. */
  alone?: boolean;
  /** Кто держал задачу до того, как ушёл со смены: его строки перейдут следующему. */
  gave?: string;
}
export interface State {
  next: number;
  tokens: Token[];
  visits: Record<string, number>;
  /** Кто работал в заявке: { роль: сотрудник }. */
  workers: Record<string, string>;
  /** Автоматических шагов подряд. */
  autos: number;
  /** Что написал последний исполнитель: уходит комментарием при возврате. И кто это был: null, если человек без входа. */
  said?: string;
  saidBy?: string | null;
  /** Откуда ещё, кроме своих шагов «ИИ», в заявку пришёл ответ ИИ, который никто не подтвердил: 'start' или шаг вложенного процесса. */
  ai?: string[];
  /** Заявка одна из многих: процесс запустили сразу по нескольким строкам, или её начал шаг «Для каждой строки». Клиентам она пишет рассылкой. */
  many?: boolean;
}
export const newState = (): State => ({ next: 1, tokens: [], visits: {}, workers: {}, autos: 0 });

export type Status = 'active' | 'done' | 'failed' | 'cancelled' | 'error';
type Savepoint = Db & { savepoint: <T>(fn: (sp: Db) => Promise<T>) => Promise<T> };
/** Кто ещё узнаёт, что заявка сохранена: «Присмотр» ведёт по этому учёт, где она стоит. was: места до перехода. Работает в той же транзакции. */
export const followers: ((run: Run, was: Token[]) => Promise<void>)[] = [];

const codeOf = (e: unknown) => String((e as { code?: unknown } | null)?.code ?? '');
/** Транзакции помешали друг другу или пропала связь с базой: переход нужно повторить целиком. */
const isClash = (e: unknown) => ['40P01', '40001', '55P03'].includes(codeOf(e));
export const isBroken = (e: unknown) => isClash(e) || /^(57|08|53|CONNECTION|UNSAFE|TRANSACTION|ECONN)/.test(codeOf(e));

export async function atomic<T>(sql: Sql, fn: (tx: Db) => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return (await sql.begin(fn as never)) as T;
    } catch (e) {
      if (i >= 4 || !isClash(e)) throw e;
      await sleep(20 * 2 ** i * (0.5 + Math.random()));
    }
  }
}
export const savepoint = <T>(db: Db, fn: (sp: Db) => Promise<T>): Promise<T> => (db as Savepoint).savepoint(fn);

export class Run implements Subject {
  db: Db;
  id: string;
  no: number;
  title: string;
  status: Status;
  result: string | null;
  resultPhrase: Phrase | null;
  processId: string;
  processName: string;
  kindId: string;
  version: number;
  def: ProcessDef;
  starterId: string | null;
  teamId: string | null;
  rowId: string | null;
  /** Переписка с клиентом этой заявки. */
  dialogId: string | null;
  parentId: string | null;
  depth: number;
  createdAt: Date;
  data: RowData;
  steps: Record<string, RowData>;
  state: State;
  watchRoles: string[];
  /** Итог, который автор процесса разрешил показать подавшему заявку. Есть, только если заявка закончилась в этом же переходе. */
  said: string | null = null;
  workdays: Workdays;
  values: Values;
  me: Subject['me'];
  /** Кто сейчас двигает заявку. null: таймер, событие или человек по ссылке. */
  actorId: string | null;
  /** Строка прохода «Для каждой строки». Тогда здесь её место на схеме и её значения, а сама заявка не меняется. */
  row: LoopRow | null = null;
  private crewCache: People | null = null;
  private touched = new Set<string>();
  private was: Token[];

  private constructor(db: Db, r: any, def: ProcessDef, workdays: Workdays, actorId: string | null) {
    this.db = db;
    this.id = r.id;
    this.no = r.no;
    this.title = r.title;
    this.status = r.status;
    this.result = r.result;
    this.resultPhrase = r.result_phrase;
    this.processId = r.process_id;
    this.processName = r.process_name;
    this.kindId = r.kind_id;
    this.version = r.version;
    this.def = def;
    this.starterId = r.starter_id;
    this.teamId = r.team_id;
    this.rowId = r.row_id;
    this.dialogId = r.dialog_id;
    this.parentId = r.parent_id;
    this.depth = r.depth;
    this.createdAt = r.created_at;
    this.data = r.data;
    this.steps = r.steps;
    this.state = { ...newState(), ...r.state };
    this.was = this.state.tokens.map((t) => ({ ...t }));
    this.watchRoles = r.watch_roles;
    this.workdays = workdays;
    this.actorId = actorId;
    this.me = { id: this.starterId, teamId: this.teamId };
    this.values = new Values(this);
  }

  urls = (stepIds: string[]): Promise<Map<string, string>> => answerUrls(this.db, this.id, this.row?.own.state ?? this.state, stepIds, true);

  /** Берёт заявку под замок до конца транзакции: два перехода одной заявки идут по очереди. */
  static async load(db: Db, id: string, actorId: string | null = null): Promise<Run> {
    const [r] = await db`select r.*, p.name as process_name, p.kind_id from requests r join processes p on p.id = r.process_id where r.id = ${id} for update of r`;
    if (!r) throw missing('Такой заявки нет');
    return new Run(db, r, await loadDef(db, r.process_id, r.version), await loadWorkdays(db), actorId);
  }
  /**
   * Одна строка прохода. Замок на заявку слабый: строки разных проходов идут рядом, а переход самой заявки ждёт их и они ждут его.
   * null: брать нечего, потому что строку уже обработали, заявку закрыли или очередь кончилась.
   */
  static async loadRow(db: Db, id: string, pick: RowPick): Promise<Run | null> {
    const [r] = await db`select r.*, p.name as process_name, p.kind_id from requests r join processes p on p.id = r.process_id where r.id = ${id} and r.status in ('active', 'error') for key share of r`;
    if (!r) return null;
    const run = new Run(db, r, await loadDef(db, r.process_id, r.version), await loadWorkdays(db), null);
    const row = await takeRow(run, pick);
    if (!row) return null;
    run.row = row;
    return run;
  }
  /** Заявка или её строка: ожидание могло принадлежать и той и другой. */
  static async resume(db: Db, t: { request_id: string; item_id: number | null }): Promise<Run | null> {
    return t.item_id ? Run.loadRow(db, t.request_id, { id: t.item_id }) : Run.load(db, t.request_id);
  }

  get open(): boolean {
    return this.row ? this.row.open : this.status === 'active' || this.status === 'error';
  }
  get name(): string {
    return told(this.called);
  }
  /** То же для фразы, которую прочтут на разных языках. */
  get called(): Phrase {
    return phrase('Заявка № {no} «{title}»', { no: this.no, title: this.title });
  }
  get link(): string {
    return `/requests/${this.id}`;
  }
  step(id: string): Step {
    const s = locate(this.def.steps, id)?.step;
    if (!s) throw bad('Шага, на котором стояла заявка, нет в процессе');
    return s;
  }
  /** До этого места заявка доходит с ответом ИИ, который сотрудник ещё не подтвердил. 'finish': конец заявки. */
  unsure(stepId: string): boolean {
    const from = [...(this.row?.own.state.ai ?? []), ...(this.state.ai ?? [])];
    return unconfirmed(this.def, from.includes('start'), (s) => from.includes(s.id)).has(stepId);
  }
  token(stepId: string, visit: number): Token | undefined {
    return this.state.tokens.find((t) => t.step === stepId && t.visit === visit);
  }
  async people(): Promise<People> {
    if (!this.crewCache) {
      const people = await People.load(this.db, zoned(new Date(), this.workdays.timezone).date);
      const rule = await choiceOf(this.db, 'taskGone');
      const [p] = rule === 'owner' ? await this.db<{ owners: string[] }[]>`select array_remove(coalesce(owner_ids, array[created_by]), null) as owners from processes where id = ${this.processId}` : [];
      people.gone = { rule, owners: p?.owners ?? [] };
      this.crewCache = people;
    }
    return this.crewCache;
  }
  /** Кто может выполнить шаг. Уже работавший в той же роли продолжает сам. */
  async crew(whom: Executor | null, keep = true, barred: string[] = []): Promise<Crew> {
    const who = this.actual(whom);
    const ref = who?.kind === 'ref' ? this.values.look(who.ref).value : null;
    if (who?.kind === 'role' && who.shift) await (await this.people()).loadShift(this.db);
    const crew = crewOf(await this.people(), who, { starterId: this.starterId, teamId: this.teamId, refUser: typeof ref === 'string' ? ref : Array.isArray(ref) ? String(ref[0]) : null, of: await this.teamBy(who) });
    if (barred.length && crew.kind === 'people' && crew.ids.some((id) => barred.includes(id))) {
      const ids = crew.ids.filter((id) => !barred.includes(id));
      const chief = ids.length ? null : (await this.people()).chief(this.teamId, barred);
      // Больше решать некому, например в компании из одного человека: заявка не должна застрять навсегда.
      if (!ids.length && !chief) return crew;
      return ids.length ? { ...crew, ids } : { kind: 'people', ids: [chief!], roleId: null, teamId: null, why: tr('свою заявку подтверждает другой человек') };
    }
    if (crew.kind === 'people' && who?.kind === 'ref' && isEmpty(ref) && doerStep(who.ref)) return { ...crew, why: undone(this.def, who.ref) };
    const known = crew.kind === 'people' && crew.roleId ? this.state.workers[crew.roleId] : undefined;
    return keep && known && crew.kind === 'people' && crew.ids.includes(known) ? { ...crew, ids: [known] } : crew;
  }
  /** Чей руководитель нужен шагу: команда из поля или команда сотрудника из поля. Вызывать после prepare. */
  async teamBy(who: Executor | null): Promise<string | null> {
    if (who?.kind !== 'lead') return null;
    if (!who.of) return who.of === undefined ? this.teamId : null;
    const { field, value } = this.values.look(who.of);
    const id = [value].flat()[0];
    if (typeof id !== 'string' || !id) return null;
    return field?.type === 'user' ? ((await this.people()).list.get(id)?.teamId ?? null) : id;
  }
  /** У «того, кто выполнил шаг» бывает запасной исполнитель: он нужен, если шаг никто не выполнял. Вызывать после prepare. */
  actual(who: Executor | null): Executor | null {
    return who?.kind === 'ref' && who.otherwise && isEmpty(this.values.look(who.ref).value) ? who.otherwise : who;
  }
  /** Кому нельзя отдать это подтверждение по правилу компании: автору заявки. */
  async barred(step: { kind: string; who?: Executor | null }): Promise<string[]> {
    return step.kind === 'approval' && this.starterId && this.actual(step.who ?? null)?.kind !== 'starter' && !(await choiceOf(this.db, 'ownApprove')) ? [this.starterId] : [];
  }
  /** Экран «Мои задачи» этих людей обновится после сохранения. */
  touch(ids: (string | null | undefined)[]): void {
    for (const id of ids) if (id) this.touched.add(id);
  }

  /** Текст собирают через tr: фраза сохранится вместе с ним, и каждый прочитает историю на своём языке. */
  async log(kind: string, text: string | Phrase, o: { stepId?: string | null; userId?: string | null; comment?: string | null; data?: Record<string, Json> } = {}): Promise<void> {
    // Тысячи строк прохода засыпали бы историю заявки: в ней остаются только итоги, а ошибки лежат у самих строк.
    const said = typeof text === 'string' ? recall(text) : text;
    if (this.row) return;
    const data = o.comment || o.data ? { ...o.data, ...(o.comment ? { comment: o.comment } : {}) } : null;
    await this.db`insert into request_log (request_id, step_id, user_id, kind, text, phrase, data)
      values (${this.id}, ${o.stepId ?? null}, ${o.userId === undefined ? this.actorId : o.userId}, ${kind}, ${told(text).slice(0, 2000)}, ${typeof said === 'string' ? null : this.db.json(said as never)}, ${data && this.db.json(data as never)})`;
  }
  /** Сообщает людям о заявке. Себе о собственном действии не пишем. */
  async tell(ids: (string | null | undefined)[], text: string | Phrase, link: string | null = this.link, kind: NoticeKind = 'system'): Promise<void> {
    await notify(this.db, ids.filter((id): id is string => !!id && id !== this.actorId), typeof text === 'string' ? recall(text) : text, link ?? undefined, kind);
  }
  async timer(token: Token, kind: string, at: Date | 'infinity', payload: Record<string, unknown> = {}): Promise<void> {
    await this.db`insert into timers (request_id, step_id, visit, kind, payload, fire_at, item_id)
      values (${this.id}, ${token.step}, ${token.visit}, ${kind}, ${this.db.json(payload as never)}, ${at === 'infinity' ? this.db`'infinity'` : at}, ${this.row?.id ?? null})`;
  }

  /** Записывает значения полей заявки и пересчитывает формулы среди них. */
  setData(data: RowData): void {
    const fields = requestFields(this.def);
    const next = Object.fromEntries(Object.entries({ ...this.data, ...data }).filter(([, v]) => !isEmpty(v)));
    this.data = fields.some((f) => f.type === 'formula') ? withFormulas(fields, next) : next;
  }

  /** Секреты, которые принёс человек, сервис или расчёт, превращаются в ссылки раньше, чем заявка сохранится или пойдёт дальше. */
  async hide(): Promise<void> {
    this.data = await hideInRequest(this.db, this.id, requestFields(this.def), this.data);
  }

  // ——— Движение по схеме ———

  place(step: string, at: Fork[], from: Pick<Token, 'note' | 'by'> = {}): Token {
    const token: Token = { id: this.state.next++, step, visit: 0, at, since: new Date().toISOString(), ...(from.note ? { note: from.note, ...(from.by === undefined ? {} : { by: from.by }) } : {}) };
    this.state.tokens.push(token);
    return token;
  }
  private remove(token: Token): void {
    this.state.tokens = this.state.tokens.filter((t) => t !== token);
  }
  private move(token: Token, step: string, at = token.at): void {
    this.remove(token);
    this.place(step, at, token);
  }

  begin(): void {
    if (this.def.steps.length) this.place(this.def.steps[0].id, []);
  }
  /** Шаг закончен: метка идёт на следующий шаг, а в конце ветки выходит к шагу-владельцу. */
  async leave(token: Token): Promise<void> {
    let place = locate(this.def.steps, token.step);
    let at = token.at;
    while (place) {
      const next = place.list[place.index + 1];
      if (next) return this.move(token, next.id, at);
      // Конец цепочки для одной строки: дальше заявка пойдёт, когда закончатся все.
      if (place.owner?.kind === 'each') break;
      if (place.owner?.kind === 'approval' && closesAfter(place.owner, place.branch)) return this.refused(place.owner);
      if (place.owner?.kind === 'parallel') {
        const fork = at.at(-1);
        const others = this.state.tokens.filter((t) => t !== token && t.at.some((f) => f.id === fork?.id));
        if (place.owner.join === 'all' && others.length) return this.remove(token);
        if (others.length) {
          await this.drop(others);
          await this.returnBranches(place.owner.branches.filter((b) => b.id !== fork?.branch).flatMap((b) => allSteps(b.steps).map((s) => s.id)));
          await this.log('join', tr('Одна из веток закончена, остальные остановлены'), { stepId: place.owner.id });
        }
        at = at.slice(0, -1);
      }
      place = place.owner && locate(this.def.steps, place.owner.id);
    }
    this.remove(token);
  }
  /** Вход внутрь ветки условия. */
  enter(token: Token, step: Step, steps: Step[]): Promise<void> | void {
    if (steps.length) return this.move(token, steps[0].id);
    token.step = step.id;
    return this.leave(token);
  }
  async fork(token: Token, step: Extract<Step, { kind: 'parallel' }>): Promise<void> {
    const id = this.state.next++;
    const busy = step.branches.filter((b) => b.steps.length);
    // Пустая ветка заканчивается сразу, поэтому «дождаться первой» уже выполнено.
    if (!busy.length || (step.join === 'first' && busy.length < step.branches.length)) return this.leave(token);
    this.remove(token);
    for (const b of busy) this.place(b.steps[0].id, [...token.at, { id, step: step.id, branch: b.id }], token);
  }
  /** Возврат на шаг. Всё, что идёт рядом внутри покидаемых веток, останавливается. */
  async jump(token: Token, target: string | null, note?: string, by?: string | null): Promise<void> {
    const path = target ? trail(this.def.steps, target) : null;
    if (!path) throw bad('Шага, на который нужно вернуть заявку, нет в процессе');
    if (path.some((p) => p.owner?.kind === 'each')) throw bad('Заявку нельзя вернуть на шаг внутри «Для каждой строки»: неизвестно, на какую строку');
    const want = path.flatMap((p) => (p.owner?.kind === 'parallel' && p.branch ? [{ step: p.owner.id, branch: p.branch }] : []));
    const at: Fork[] = [];
    let i = 0;
    for (; i < want.length && token.at[i]?.step === want[i].step; i++) {
      at.push({ ...token.at[i], branch: want[i].branch });
      if (token.at[i].branch !== want[i].branch) {
        const { id } = token.at[i];
        await this.drop(this.state.tokens.filter((t) => t !== token && t.at.some((f) => f.id === id && f.branch === want[i].branch)));
        i++;
        break;
      }
    }
    const left = token.at[i];
    if (left) await this.drop(this.state.tokens.filter((t) => t !== token && t.at.some((f) => f.id === left.id)));
    for (; i < want.length; i++) at.push({ id: this.state.next++, ...want[i] });
    this.remove(token);
    this.place(target!, at, note === undefined ? token : { note, by });
  }

  /** Отменяет всё, чего ждут эти метки: задачи, таймеры, дочерние заявки. */
  async drop(tokens: Token[]): Promise<void> {
    for (const t of tokens) {
      this.remove(t);
      if (!t.visit) continue;
      const gone = await this.db`update tasks set status = 'cancelled', done_at = now() where request_id = ${this.id} and step_id = ${t.step} and visit = ${t.visit} and status = 'open' returning assignee_id, role_id, team_id`;
      const people = gone.length ? await this.people() : null;
      for (const x of gone) this.touch(x.assignee_id ? [x.assignee_id] : x.role_id ? people!.holders(x.role_id, x.team_id).map((p) => p.id) : []);
      await this.stopTimers(t);
      if (t.wait === 'each') await stopPass(this, t);
      if (t.child) {
        const child = await Run.load(this.db, t.child, this.actorId);
        if (child.open) await child.close('cancelled', tr('Остановлена вместе с основной заявкой'));
      }
    }
  }
  async stopTimers(t: Token): Promise<void> {
    // В задании на запрос лежат значения заявки: после отмены они там не нужны.
    await this.db`update timers set done_at = now(), payload = case when kind in ('http', 'code', 'tool', 'ai', 'module') then '{}' else payload end
      where request_id = ${this.id} and step_id = ${t.step} and visit = ${t.visit} and item_id is not distinct from ${this.row?.id ?? null} and done_at is null`;
  }
  private async returnBranches(stepIds: string[]): Promise<void> {
    await closeIssued(this.db, 'returned', this.db`request_id = ${this.id} and step_id = any(${stepIds})`);
  }

  /** Выполняет автоматические шаги, пока заявка не упрётся в ожидание, ошибку или конец. */
  async go(): Promise<void> {
    while (this.open) {
      const token = this.state.tokens.find((t) => !t.wait);
      if (!token) break;
      await this.attempt(token);
    }
    // close сохраняет заявку сам.
    if (!this.open) return;
    if (this.state.tokens.length) await this.save();
    else await this.close('done', tr('Заявка выполнена'));
  }
  private attempt(token: Token): Promise<void> {
    return this.guard(token, async () => {
      const step = this.step(token.step);
      if (this.depth > MAX_DEPTH) throw bad(tr('Процессы запускают друг друга по кругу: глубина цепочки больше {MAX_DEPTH}. Проверьте условия запуска', { MAX_DEPTH }));
      if (this.state.autos >= MAX_AUTO) throw bad(tr('Заявка прошла {MAX_AUTO} автоматических шагов подряд и, похоже, ходит по кругу. Проверьте условия возврата в процессе', { MAX_AUTO }));
      this.state.autos++;
      if (!token.visit) token.visit = this.state.visits[step.id] = (this.state.visits[step.id] ?? 0) + 1;
      await this.hide();
      if ('watchers' in step) this.watchRoles = [...new Set([...this.watchRoles, ...step.watchers])];
      await this.values.prepare(step);
      await execute(this, token, step);
    });
  }
  /** Работа в точке сохранения: ошибка возвращает и базу, и заявку в памяти к прежнему виду. */
  async trial(work: () => Promise<void>): Promise<void> {
    const before = structuredClone({ status: this.status, result: this.result, state: this.state, data: this.data, steps: this.steps, watchRoles: this.watchRoles });
    const outer = this.db;
    this.values.notes = [];
    this.me = { id: this.starterId, teamId: this.teamId };
    try {
      await savepoint(outer, async (sp) => {
        this.db = sp;
        await work();
        for (const text of this.values.notes) await this.log('note', text);
      });
    } catch (e) {
      Object.assign(this, before);
      throw e;
    } finally {
      this.db = outer;
    }
  }
  /** Ошибка отменяет только этот шаг и останавливает его с понятной причиной. */
  async guard(token: Token, work: () => Promise<void>): Promise<void> {
    try {
      await this.trial(work);
    } catch (e) {
      if (isBroken(e)) throw e;
      await this.fail(this.state.tokens.find((t) => t.id === token.id)!, this.reason(e));
    }
  }
  private reason(e: unknown): string | Phrase {
    if (e instanceof ExprError) return phrase('Ошибка в формуле: {message}', { message: e.phrase });
    if (e instanceof AppError) {
      const hidden = (id: string) => { const see = seeOf(this.values.look(`data.${id}`).field); return !!see && commonShow(see) === 'none'; };
      const details = Object.entries(e.fields ?? {}).map(([id, text]) => [hidden(id) ? tr('Закрытое поле') : this.values.fieldName(id), text]).filter(([name, text]) => name && !e.message.includes(text!));
      return details.length ? phrase('{message}: {list}', { message: e.phrase, list: details.map(([name, text]) => tr('«{name}» ({text})', { name: name ?? '', text: text!.toLowerCase() })).join(', ') }) : e.phrase;
    }
    if (codeOf(e) === '23503') return tr('Запись, на которую ссылается шаг, удалена');
    if (codeOf(e) === '22P02') return tr('В одном из значений шага неверная ссылка на запись');
    const far = tooFar(e);
    if (far) return far.phrase;
    console.error(tr('Заявка {id}:', { id: this.id }), e);
    return tr('Внутренняя ошибка сервера. Повторите шаг, а если не поможет, передайте номер заявки администратору');
  }
  /** Останавливает шаг с причиной. Остальные ветки продолжают работать. */
  async fail(token: Token, why: string | Phrase): Promise<void> {
    const reason = typeof why === 'string' ? recall(why) : why;
    token.wait = 'error';
    token.error = told(reason);
    if (typeof reason === 'string') delete token.why;
    else token.why = reason;
    const step = locate(this.def.steps, token.step)?.step;
    const name = step ? stepPhrase(step) : phrase('Неизвестный шаг');
    if (this.row) return finishRow(this, `${told(name)}: ${told(reason)}`);
    await this.log('error', phrase('Шаг «{name}» остановлен: {reason}', { name, reason }), { stepId: token.step });
    await notify(this.db, await editorsOf(this.db, { id: this.processId, kindId: this.kindId }), phrase('{request}: шаг «{name}» остановлен. {reason}', { request: this.called, name, reason }), this.link, 'error');
  }

  /** Заявка закрыта отказом: сотрудники читают причину, а в отчётах и у клиента стоит одно слово. */
  refused(step: Step): Promise<void> {
    const why = String(this.steps[step.id]?.comment ?? '').split('\n', 1)[0].trim();
    return this.close('failed', why ? phrase('Отказано: {why}', { why: why.length > 200 ? `${why.slice(0, 200)}…` : why }) : tr('Отказано'), undefined, tr('Отказано'));
  }
  /** Закрывает заявку целиком. brief: чем закончилась, в двух словах, если полный ответ не для всех. */
  async close(status: 'done' | 'failed' | 'cancelled', end: string | Phrase, comment?: string, brief?: string): Promise<void> {
    const said = typeof end === 'string' ? recall(end) : end;
    const result = brief ?? told(end);
    if (this.row) return finishRow(this, status === 'done' ? null : told(end));
    // Задача пропадёт из списка, и без слов это выглядит как ошибка.
    const doers = status === 'cancelled' ? await this.db<{ id: string }[]>`select distinct assignee_id as id from tasks where request_id = ${this.id} and status = 'open' and assignee_id is not null` : [];
    await this.drop([...this.state.tokens]);
    this.status = status;
    this.result = result;
    this.resultPhrase = typeof said === 'string' ? null : said;
    const n = await closeIssued(this.db, status === 'done' ? 'done' : 'returned', this.db`request_id = ${this.id}`);
    if (n && status !== 'done') await this.log('return', tr('Выданные строки вернулись в базу: {n} {n|строка|строки|строк}', { n }), { userId: null });
    if (status !== 'done') await dropSlots(this.db, { requestId: this.id });
    // 'done' в истории означает выполненную задачу, у конца заявки свой вид записи.
    const plain = typeof said !== 'string' && said.text === 'Отменена';
    await this.log(status === 'cancelled' ? 'cancelled' : 'finish', status !== 'cancelled' ? phrase('Заявка закрыта: {result}', { result: said }) : plain ? phrase('Заявка отменена') : phrase('Заявка отменена. {result}', { result: said }), { comment });
    // Человек поправил строку, а процесс всё сделал сам, без единой задачи: сообщать ему, что какая-то заявка выполнена, незачем.
    const quiet = status === 'done' && this.def.start.kind === 'row' && !(await this.db`select 1 from tasks where request_id = ${this.id} limit 1`).length;
    if (this.parentId) await emit(this.db, 'engine_child', { childId: this.id, parentId: this.parentId });
    else if (!quiet) await this.tell([this.starterId], status === 'cancelled' ? phrase('{request}: отменена', { request: this.called }) : phrase('{request}: {result}', { request: this.called, result: said }), undefined, 'finished');
    await this.tell(doers.map((x) => x.id).filter((id) => id !== this.starterId), phrase('{request}: отменена. Ваша задача в ней больше не нужна', { request: this.called }));
    await emit(this.db, 'request_finished', { requestId: this.id, processId: this.processId, status });
    // В ответах сервисов бывают чужие данные, после заявки они не нужны.
    await this.db`delete from answers a using answer_links l where l.token = a.token and l.request_id = ${this.id}`;
    await this.save();
  }

  async save(): Promise<void> {
    await this.hide();
    if (this.row) return saveRow(this);
    const failed = this.state.tokens.find((t) => t.wait === 'error');
    if (this.open) this.status = failed ? 'error' : 'active';
    const { db } = this;
    await db`update requests set title = ${this.title}, status = ${this.status}, result = ${this.result}, result_phrase = ${this.resultPhrase && db.json(this.resultPhrase as never)}, error = ${this.open ? (failed?.error ?? null) : null},
      data = ${db.json(this.data as never)}, steps = ${db.json(this.steps as never)}, state = ${db.json(this.state as never)}, watch_roles = ${this.watchRoles}::uuid[],
      updated_at = now(), finished_at = ${this.open ? null : db`coalesce(finished_at, now())`} where id = ${this.id}`;
    for (const follow of followers) await follow(this, this.was);
    this.was = this.state.tokens.map((t) => ({ ...t }));
    await emit(db, 'push', { userIds: 'all', topic: `request:${this.id}` });
    if (this.touched.size) await emit(db, 'push', { userIds: [...this.touched], topic: 'tasks' });
    this.touched.clear();
  }
  needOpen(): void {
    if (!this.open) throw conflict('Заявка уже закрыта');
  }
}
