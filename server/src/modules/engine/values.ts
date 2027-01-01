// Значения внутри заявки: чтение ссылок Ref, приведение к типу поля, тексты с подстановками и условия.
import { bindSides, constantMinor, labelsOf, recast, testFilter, WORDS, type CastEnv, type Found } from '@crm/shared/cast';
import { calc, exprRefs } from '@crm/shared/expr';
import { coverValue, isComputed, isCovered, isEmpty, isMasked, isSecretRef, kindOf as fieldKind, numberText, parseValue, SYSTEM_FIELDS, toHuman, type FieldDef, type FieldType, type Filter, type Json, type Pick, type RowData } from '@crm/shared/fields';
import { live, tr } from '@crm/shared/i18n';
import { convertMinor, currencyOf, formatMoney } from '@crm/shared/money';
import { fillText, textRefs, type Operand, type ProcessDef, type Ref } from '@crm/shared/process';
import { commonField, commonShow, ruled, seenField, seeOf, showFor, type Viewer } from '@crm/shared/sight';
import { allSteps, loopOf } from '@crm/shared/tree';
import { MAIL_VALUES } from '@crm/shared/mail';
import { ANSWERED, ANSWER_URL, BY_PERSON, CALLED, CAME, CLIENT_VALUES, DECISION, DONE_AT, DONE_BY, doneValues, isLoopResult, LOOP_CURRENCY, LOOP_VALUES, loopSum, MAILED, PAPER_AGREED, PAPER_ANSWERED, PAPER_NUMBER, REPLIED, REQUEST_VALUES, ROLE_OF, SENT, SUBPROCESS_STATUS } from '@crm/shared/values';
import { getAction } from '../../core/actions.ts';
import { rowTyped, rowValue } from '../../core/base-fields.ts';
import { companyOfRequest, ourCompany, type OurCompany } from '../../core/companies.ts';
import { bad } from '../../core/errors.ts';
import { exprEnv, rateNow } from '../../core/rates.ts';
import { freshRows, loadFields, loadLabels, toRow, type RowRecord } from '../../core/rows.ts';
import { openRef } from '../../core/vault.ts';
import type { Db } from '../../db.ts';
import { loadDef } from './defs.ts';
import { dateText, momentText, zoned, type Workdays } from './time.ts';

/** Откуда читаются значения. Это сама заявка (Run) или её замена при проверке условия запуска. */
export interface Subject {
  db: Db;
  /** Адреса, на которые ответят сервисы: { id шага: адрес }. Пока заявки нет, нет и адресов. */
  urls?: (stepIds: string[]) => Promise<Map<string, string>>;
  def: ProcessDef;
  no: number | null;
  starterId: string | null;
  teamId: string | null;
  createdAt: Date;
  rowId: string | null;
  data: RowData;
  steps: Record<string, RowData>;
  /** Кто такой «я». На шаге выдачи это получатель строк. */
  me: { id: string | null; teamId: string | null };
  workdays: Workdays;
  /** Курс для условий и записи в поле. Нет: курс сейчас. */
  rate?: (from: string, to: string) => number | null;
}
export type Typed = Found;

const kindOf = (f: FieldDef | undefined): FieldType | undefined => f && fieldKind(f);
const listed = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : isEmpty(v) ? [] : [v as Json]);

export { rowTyped, rowValue };

export const PICK_TABLES: Record<Pick, string> = { role: 'roles', account: 'accounts', category: 'categories', project: 'projects', rateSet: 'rate_sets', kind: 'process_kinds', base: 'bases', process: 'processes', company: 'companies', grade: 'grades', chat: 'telegram_groups' };
const COUNT: FieldDef = live({ id: 'count', name: 'Сколько', type: 'number' });
const REF = /\b(data|row|step)\.([^\s"'{}.\\;()]+)(?:\.([^\s"'{}.\\;()]+))?/g;

/** Ссылка на поле строки, которую выдал шаг «Выдать строки». */
const isIssued = (def: ProcessDef, ref: Ref): boolean => {
  const [root, a, b] = ref.trim().split('.');
  return root === 'step' && !!b && allSteps(def.steps).some((x) => x.id === a && x.kind === 'issue');
};

export class Values {
  s: Subject;
  private rows = new Map<string, RowRecord>();
  private bases = new Map<string, FieldDef[]>();
  /** Роли сотрудников, о которых спросил шаг. У уволенного ролей нет: по этому видно, что он больше не работает. */
  private roles = new Map<string, string[]>();
  private outputs = new Map<string, FieldDef[]>();
  private urls: Map<string, string> | undefined;
  private fields: Map<string, FieldDef>;
  private our: OurCompany | null = null;
  /** Что стоит записать в историю заявки: например, пересчёт суммы по курсу. */
  notes: string[] = [];

  constructor(s: Subject) {
    this.s = s;
    this.fields = new Map(ruled(s.def).fields.map((f) => [f.id, f]));
  }

  async baseFields(baseId: string): Promise<FieldDef[]> {
    let list = this.bases.get(baseId);
    if (!list) this.bases.set(baseId, (list = await loadFields(this.s.db, baseId)));
    return list;
  }
  /** Поля базы, с которой работает шаг: по ним ошибка назовёт поле, которое её вызвало. */
  know(baseId: string, fields: FieldDef[]): void {
    this.bases.set(baseId, fields);
  }
  /** Значение поля заявки для её истории: «Сумма» = 1 500 €. Историю читают все, поэтому закрытое в ней закрыто. */
  async result(id: string): Promise<string> {
    return (await this.text(this.look(`data.${id}`))) || tr('пусто');
  }
  /** Берётся ли значение из поля, которое видно не всем. */
  hushed(o: Operand | null | undefined): boolean {
    const refs = !o || 'value' in o ? [] : 'ref' in o ? [o.ref] : exprRefs(o.expr);
    return refs.some((ref) => { const see = seeOf(this.look(ref).field); return !!see && commonShow(see) !== 'full'; });
  }
  /** Название поля для сообщения об ошибке. */
  fieldName(id: string): string | undefined {
    return this.fields.get(id)?.name ?? [...this.bases.values()].flat().find((f) => f.id === id)?.name;
  }
  private async load(ids: unknown[]): Promise<void> {
    const list = [...new Set(ids)].filter((x): x is string => typeof x === 'string' && !this.rows.has(x));
    if (!list.length) return;
    const found = (await this.s.db`select * from rows where id = any(${list}::uuid[])`).map(toRow);
    for (const r of await freshRows(this.s.db, found, (id) => this.baseFields(id))) this.rows.set(r.id, r);
    for (const id of new Set([...this.rows.values()].map((r) => r.baseId))) await this.baseFields(id);
  }

  /** Загружает всё, на что ссылается шаг. После этого look работает без запросов. */
  async prepare(...parts: unknown[]): Promise<void> {
    this.rows.clear();
    const text = JSON.stringify(parts);
    this.our = /\bour\./.test(text) ? await ourCompany(this.s.db, companyOfRequest(this.s.def, this.s.data)) : null;
    const refs = [...text.matchAll(REF)].map(([, root, a, b]) => ({ root, a, b }));
    const kinds = new Map(allSteps(this.s.def.steps).map((x) => [x.id, x]));
    await this.load([this.s.rowId, ...refs.filter((r) => r.root === 'step').map((r) => this.s.steps[r.a]?.rowId)]);
    for (const r of refs) {
      const step = r.root === 'step' ? kinds.get(r.a) : undefined;
      if (step?.kind === 'subprocess' && !this.outputs.has(step.id)) {
        const child = this.s.steps[step.id]?.requestId;
        const [c] = typeof child === 'string' ? await this.s.db`select process_id, version from requests where id = ${child}` : [];
        this.outputs.set(step.id, c ? ruled(await loadDef(this.s.db, c.process_id, c.version)).fields : []);
        if (!c) this.outputs.delete(step.id);
      }
    }
    const waits = [...new Set(refs.filter((r) => r.root === 'step' && r.b === 'url' && kinds.get(r.a)?.kind === 'answer').map((r) => r.a))];
    this.urls = waits.length ? await this.s.urls?.(waits) : undefined;
    const links = refs.filter((r) => r.b && r.root !== 'step').map((r) => this.look(`${r.root}.${r.a}`)).filter((t) => t.field?.type === 'link');
    for (const t of links) if (t.field!.linkBaseId) await this.baseFields(t.field!.linkBaseId);
    await this.load(links.map((t) => listed(t.value)[0]));
    const folk = [...new Set(refs.filter((r) => r.b === ROLE_OF.id && r.root !== 'step').map((r) => this.look(`${r.root}.${r.a}`)).filter((t) => t.field?.type === 'user').map((t) => String(listed(t.value)[0] ?? '')))].filter(Boolean);
    this.roles = new Map(folk.length ? (await this.s.db<{ id: string; list: string[] }[]>`select ur.user_id::text as id, array_agg(ur.role_id::text order by ur.role_id) as list from user_roles ur join users u on u.id = ur.user_id and u.status <> 'dismissed' where ur.user_id = any(${folk}::uuid[]) group by ur.user_id`).map((x) => [x.id, x.list]) : []);
  }

  private deep(t: Typed, sub: string | undefined): Typed {
    if (!sub) return t;
    if (sub === ROLE_OF.id && t.field?.type === 'user') return { field: ROLE_OF, value: this.roles.get(String(listed(t.value)[0] ?? '')) ?? null };
    if (t.field?.type !== 'link') return { value: undefined };
    const field = (this.bases.get(t.field.linkBaseId ?? '') ?? []).find((f) => f.id === sub) ?? SYSTEM_FIELDS.find((f) => f.id === sub);
    const row = this.rows.get(String(listed(t.value)[0]));
    return { field, value: row && rowValue(row, sub), data: row?.data };
  }

  look(ref: Ref): Typed {
    const { s } = this;
    const [root, a, b] = ref.trim().split('.');
    const own = REQUEST_VALUES.find((f) => f.id === ref.trim());
    if (root === 'data') return this.deep({ field: this.fields.get(a), value: s.data[a], data: s.data }, b);
    if (root === 'row') {
      const row = s.rowId ? this.rows.get(s.rowId) : undefined;
      return row ? this.deep(rowTyped(this.bases.get(row.baseId) ?? [], row, a), b) : { value: undefined };
    }
    if (root === 'step') {
      const result = s.steps[a] ?? {};
      const step = allSteps(s.def.steps).find((x) => x.id === a);
      // Кто и когда закончил шаг. Повторный проход пишет поверх прежнего, поэтому здесь всегда последний.
      if (step && (b === DONE_BY.id || b === DONE_AT.id)) return { field: doneValues(step).find((f) => f.id === b), value: (b === DONE_BY.id ? result.userId : result.at) ?? null };
      if (step?.kind === 'approval' && step.branches && b === DECISION.id) return { field: DECISION, value: result.decision ?? null };
      if (step?.kind === 'record' || step?.kind === 'issue') {
        if (b === 'count') return { field: COUNT, value: result.count };
        if (b === 'rowId' || b === 'rowIds') return { field: { id: b, name: tr('Строка'), type: 'link', linkBaseId: step.baseId ?? undefined }, value: result[b] };
        const row = this.rows.get(String(result.rowId));
        return row ? rowTyped(this.bases.get(row.baseId) ?? [], row, b) : { value: undefined };
      }
      if (step?.kind === 'each') {
        if (isLoopResult(b)) return { field: b === '@sum' ? loopSum(LOOP_CURRENCY.id in result) : b === LOOP_CURRENCY.id ? LOOP_CURRENCY : LOOP_VALUES.find((f) => f.id === b), value: result[b], data: result };
        const row = this.rows.get(String(result.rowId));
        if (b === 'rowId') return { field: { id: b, name: tr('Строка'), type: 'link', linkBaseId: step.baseId ?? undefined }, value: row && [row.id] };
        return row ? rowTyped(this.bases.get(row.baseId) ?? [], row, b) : { value: undefined };
      }
      if (step?.kind === 'answer') return b === 'url' ? { field: ANSWER_URL, value: this.urls?.get(a) } : { field: ANSWERED, value: result.answered ?? false };
      if (step?.kind === 'tool') return { field: CALLED, value: result.called ?? false };
      if (step?.kind === 'ai') return { field: BY_PERSON, value: result.person ?? false };
      if (step?.kind === 'message' && b === SENT.id) return { field: SENT, value: result.sent ?? false };
      if (step?.kind === 'message' && b === 'replied') return { field: REPLIED, value: result.replied ?? false };
      if (step?.kind === 'mail') return { field: MAILED, value: result.sent ?? false };
      if (step?.kind === 'wait') return { field: CAME, value: result.came ?? false };
      if (step?.kind === 'paper') return b === 'number' ? { field: PAPER_NUMBER, value: result.number } : b === PAPER_ANSWERED.id ? { field: PAPER_ANSWERED, value: result.answered ?? false } : { field: PAPER_AGREED, value: result.agreed ?? false };
      if (step?.kind === 'subprocess' && b === 'status') return { field: SUBPROCESS_STATUS, value: result.status };
      const field = step?.kind === 'action' ? getAction(step.action)?.outputs.find((f) => f.id === b) : this.outputs.get(a)?.find((f) => f.id === b);
      return { field, value: result[b], data: result };
    }
    if (root === 'our') return { field: this.our?.fields.find((f) => f.id === a), value: this.our?.data[a] };
    if (root === 'client') return { field: (s.def.start.kind === 'mail' ? MAIL_VALUES : CLIENT_VALUES).find((f) => f.id === ref.trim()), value: s.steps['@client']?.[a] };
    if (ref === 'me') return { field: { id: ref, name: tr('Я'), type: 'user' }, value: s.me.id };
    if (ref === 'my.team') return { field: { id: ref, name: tr('Моя команда'), type: 'team' }, value: s.me.teamId };
    const now = new Date();
    const value = { 'req.no': s.no, 'req.starter': s.starterId, 'req.team': s.teamId, 'req.created': s.createdAt.toISOString(), today: zoned(now, s.workdays.timezone).date, now: now.toISOString() }[ref];
    return { field: own, value };
  }

  /**
   * Значения поля во всех строках шага: выдать или найти он мог несколько. rowId null: строка одна или значение не из строки. Вызывать после prepare.
   * handed: что заявка выдала и не забрала (handedRows). С ним у шага выдачи берутся именно эти строки, а не те, что он выдал в последний раз.
   */
  async every(ref: Ref, handed?: Map<string, string[]>): Promise<{ rowId: string | null; typed: Typed }[]> {
    const [root, a, b] = ref.trim().split('.');
    const step = root === 'step' ? allSteps(this.s.def.steps).find((x) => x.id === a) : undefined;
    const given = (step?.kind === 'issue' || step?.kind === 'record') && b && !['count', 'rowId', 'rowIds'].includes(b) ? listed(this.s.steps[a]?.rowIds).map(String) : [];
    const real = step?.kind === 'issue' && b && !['count', 'rowId', 'rowIds'].includes(b) ? handed && (handed.get(a) ?? []) : undefined;
    // Внутри «Для каждой строки» выдача одного прохода не относится к другому: там строки берутся только из своего прохода.
    const ids = !real ? given : loopOf(this.s.def.steps, a) ? given.filter((id) => real.includes(id)) : real;
    if (ids.length < 2 && !real) return [{ rowId: null, typed: this.look(ref) }];
    await this.load(ids);
    return ids.flatMap((id) => {
      const row = this.rows.get(id);
      return row ? [{ rowId: ids.length > 1 ? row.id : null, typed: rowTyped(this.bases.get(row.baseId) ?? [], row, b) }] : [];
    });
  }

  /** Значение для формул: деньги в основных единицах, список подписью. */
  human = (ref: Ref): Json => {
    const t = this.look(ref);
    return toHuman(t.field, t.value, t.data);
  };
  calc(expr: string): Json {
    const v = calc(expr, this.human, undefined, exprEnv);
    if (typeof v === 'number' && !Number.isFinite(v)) throw bad('Формула дала бесконечное число');
    return v;
  }

  /** Пересчёт по основному набору курсов и часы компании: ими пользуется приведение значений из cast.ts. */
  get cast(): CastEnv {
    return {
      timezone: this.s.workdays.timezone,
      exchange: (amount, from, to) => {
        const rate = (this.s.rate ?? rateNow)(from, to);
        if (!rate) throw bad(tr('Нет курса {from} к {to}. Добавьте его в разделе «Финансы», «Курсы»', { from, to }));
        return convertMinor(amount, from, to, rate);
      },
    };
  }

  private async names(t: Typed): Promise<string[]> {
    const kind = kindOf(t.field);
    const ids = listed(t.value).map(String);
    if (t.field?.pick) return (await this.s.db<{ name: string }[]>`select name from ${this.s.db(PICK_TABLES[t.field.pick])} where id::text = any(${ids})`).map((x) => x.name);
    if (kind === 'user' || kind === 'team') {
      const found = await this.s.db<{ id: string; name: string }[]>`select id, name from ${this.s.db(kind === 'user' ? 'users' : 'teams')} where id = any(${ids}::uuid[])`;
      return ids.map((id) => found.find((x) => x.id === id)?.name ?? '');
    }
    const found = await loadLabels(this.s.db, [{ id: 'x', name: '', type: kind as 'link' }], [{ x: ids }]);
    return ids.map((id) => found[id] ?? '');
  }
  /**
   * Текст для человека. Скрытое закрыто точками; open: значение уходит туда, где автор разрешил его показать, или копируется в другое поле.
   * Поле с правилом видимости показывается так, как его видит самый закрытый из участников: такой текст читают все. Кому известно, кто читает, передаёт поле уже глазами этого человека.
   */
  async text(t: Typed, open = false): Promise<string> {
    const v = t.value;
    if (isEmpty(v)) return '';
    const field = open ? t.field : commonField(t.field);
    if (isCovered(field) || isSecretRef(v)) {
      if (!open) return isMasked(field) && !field?.shut ? String(coverValue(field, v)) : '•••';
      if (isSecretRef(v)) return openRef(this.s.db, v);
      if (isCovered({ ...t.field!, shut: undefined })) return String(v);
    }
    if (t.field?.pick) return (await this.names(t)).join(', ');
    switch (kindOf(t.field)) {
      case 'money': return typeof v === 'number' ? formatMoney(v, currencyOf(t.field, t.data)) : String(v);
      case 'list':
      case 'multi': return labelsOf(t).join(', ');
      case 'user':
      case 'team':
      case 'link':
      case 'file': return (await this.names(t)).filter(Boolean).join(', ');
      case 'date': return dateText(String(v));
      case 'datetime': return momentText(new Date(String(v)), this.s.workdays.timezone);
      default:
        if (typeof v === 'boolean') return v ? tr('Да') : tr('Нет');
        return typeof v === 'number' ? numberText(v) : typeof v === 'object' ? listed(v).join(', ') : String(v);
    }
  }
  /** Значение для другой программы: числа и даты без оформления. open: телефон и почта целиком. Секрета здесь не бывает никогда. */
  async plain(t: Typed, open = false): Promise<Json> {
    if (isEmpty(t.value)) return null;
    if (open && isMasked(t.field)) return t.value as Json;
    const kind = kindOf(t.field);
    if (t.field?.pick || kind === 'user' || kind === 'team' || kind === 'link' || kind === 'file') return (await this.names(t)).join(', ');
    return toHuman(t.field, t.value, t.data);
  }
  /** wrap: что сделать с каждым подставленным значением, например убрать из него разметку. seen: поле глазами того, кто прочтёт текст. */
  async fill(text: string, wrap: (value: string) => string = (x) => x, seen?: (f: FieldDef) => FieldDef | null): Promise<string> {
    const out = new Map<string, string>();
    for (const ref of textRefs(text)) out.set(ref, wrap(await this.textFor(this.look(ref), seen)));
    return fillText(text, (ref) => out.get(ref) ?? '').trim();
  }
  /** Текст для одного человека. Секрет, который ему разрешили видеть сразу, подставляется целиком. */
  async textFor(t: Typed, seen?: (f: FieldDef) => FieldDef | null): Promise<string> {
    if (!seen || !seeOf(t.field) || isEmpty(t.value)) return this.text(t);
    const field = seen(t.field!);
    if (!field) return '•••';
    // Такой текст остаётся лежать в базе, поэтому секрет в нём закрыт и для того, кому он открыт в заявке.
    return !isSecretRef(t.value) && !isCovered(field) ? this.text(t, true) : this.text({ ...t, field });
  }
  /**
   * Текст для клиента. full: скрытые значения из open и открытое ему правилом поля подставлены целиком, shown: то же для своих людей, с точками.
   * handed: см. every. Выдали несколько строк: скрытое из open подставляется из каждой, по одному на строчку.
   */
  async fillOpen(text: string, open: Ref[], wrap: (value: string) => string = (x) => x, handed?: Map<string, string[]>): Promise<{ shown: string; full: string; given: { ref: Ref; name: string; id: string | null }[] }> {
    const given: { ref: Ref; name: string; id: string | null }[] = [];
    const out = new Map<string, string>();
    const dots = new Map<string, string>();
    let ruledText = false;
    for (const ref of textRefs(text)) {
      const t = this.look(ref);
      dots.set(ref, wrap(await this.text(t)));
      if (handed && open.includes(ref) && isCovered(t.field) && isIssued(this.s.def, ref)) {
        const list = (await this.every(ref, handed)).filter((x) => !isEmpty(x.typed.value));
        const [whole, closed] = [[] as string[], [] as string[]];
        for (const { typed } of list) {
          whole.push(wrap(await this.text(typed, true)));
          closed.push(wrap(await this.text(typed)));
          given.push({ ref, name: typed.field!.name, id: isSecretRef(typed.value) ? typed.value.secret : null });
        }
        out.set(ref, whole.join('\n'));
        dots.set(ref, closed.join('\n'));
        continue;
      }
      const see = seeOf(t.field);
      const byRule = see ? showFor(see, new Set<Viewer>(['client'])) : null;
      const hidden = !isEmpty(t.value) && (open.includes(ref) || byRule === 'full') && isCovered(t.field);
      const own = !isEmpty(t.value) && !!see && !hidden;
      out.set(ref, wrap(own && !open.includes(ref) ? await this.text({ ...t, field: seenField(t.field!, byRule!, false) ?? { ...t.field!, shut: 'filled' } as FieldDef }) : await this.text(t, hidden || own)));
      if (hidden) given.push({ ref, name: t.field!.name, id: isSecretRef(t.value) ? t.value.secret : null });
      ruledText ||= own;
    }
    const shown = fillText(text, (ref) => dots.get(ref) ?? '').trim();
    return { shown, full: given.length || ruledText ? fillText(text, (ref) => out.get(ref) ?? '').trim() : shown, given };
  }

  /** Приводит значение к типу поля назначения. dest: соседние значения назначения, по ним узнаётся валюта. */
  async convert(t: Typed, to: FieldDef, dest: RowData = {}): Promise<Json | undefined> {
    if (isEmpty(t.value) || isComputed(to)) return undefined;
    if (isSecretRef(t.value)) {
      if (to.type !== 'secret') throw bad(tr('Секрет «{name}» нельзя записать в поле «{name2}»: там его увидят все. Выберите поле типа «Секрет»', { name: t.field?.name ?? '', name2: to.name }));
      return t.value as unknown as Json;
    }
    const ready = recast(t, to, dest, this.cast, (before, own, after, code) => {
      this.notes.push(tr('Поле «{name}»: {sum} пересчитано в {sum2} по текущему курсу', { name: to.name, sum: formatMoney(before, own), sum2: formatMoney(after, code) }));
    });
    const v = ready === WORDS ? await this.text(t, true) : ready;
    const r = parseValue(to, v, dest);
    if (!r.ok) throw bad(tr('Поле «{name}»: {error}', { name: to.name, error: r.error.toLowerCase() }));
    return r.value;
  }
  read(o: Operand): Typed {
    if ('ref' in o) return this.look(o.ref);
    if ('expr' in o) return { value: this.calc(o.expr) };
    return { value: o.value };
  }
  /** near: настройки соседних полей назначения, по ним видно, в какой валюте записана постоянная сумма. */
  async operand(o: Operand | null | undefined, to: FieldDef, dest: RowData = {}, near?: (fieldId: string) => Operand | undefined): Promise<Json | undefined> {
    if (!o) return undefined;
    if (!('value' in o)) return this.convert(this.read(o), to, dest);
    const r = parseValue(to, to.type === 'money' && typeof o.value === 'number' ? constantMinor(o.value, to, dest, near) : o.value, dest);
    if (!r.ok) throw bad(tr('Поле «{name}»: {error}', { name: to.name, error: r.error.toLowerCase() }));
    return r.value;
  }

  // ——— Условия ———

  /** Подставляет в условие по базе значения заявки. Результат понимает whereSql. */
  bind(filter: Filter, fields: FieldDef[]): Filter {
    return bindSides(filter, fields, (ref) => this.look(ref), this.cast);
  }
  /** Проверяет условие в памяти. get находит левую часть: по ссылке заявки или по полю строки. */
  test(filter: Filter, get: (field: string) => Typed = (ref) => this.look(ref)): boolean {
    return testFilter(filter, get, (ref) => this.look(ref), this.cast);
  }
}
