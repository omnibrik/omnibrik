// Приём сообщения другого сервиса: проверить отправителя, отобрать нужное, разложить по полям и начать заявку. Всё, что пришло, остаётся в журнале.
import { isCovered, isEmpty, parseValue, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { inItem, itemsAt, listAt, misfit, onceKey, readHook, secretKey, takesOf, type HookItem, type HookMessage, type HookReading, type HookRowsRead } from '@crm/shared/hook';
import { mark, phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import type { HookStart, ProcessDef } from '@crm/shared/process';
import { seeOf } from '@crm/shared/sight';
import { AppError, bad } from '../../../core/errors.ts';
import { companyZone } from '../../../core/lang.ts';
import { loadPhoneRule, phoneKeySql } from '../../../core/phones.ts';
import { createRow, loadBase } from '../../../core/rows.ts';
import { secretPrint } from '../../../core/security.ts';
import type { Db, Sql } from '../../../db.ts';
import type { Published } from '../defs.ts';
import { atomic } from '../run.ts';
import { byName, startRequest } from '../start.ts';
import { LOG_MARK, writeLog, type LogEntry } from './log.ts';

export type HookState = 'taken' | 'skipped' | 'repeat';
export interface Taken {
  state: HookState;
  requests: string[];
}
/** Больше заявок по одному сообщению не начинаем: это уже выгрузка, а не событие. */
const MAX_EACH = 100;

export const hookStart = (def: ProcessDef): HookStart => def.start as HookStart;
/** Поля баз, в которые сообщение добавляет строки. */
export async function basesFor(db: Db, def: Pick<ProcessDef, 'form'>, start: HookStart): Promise<Map<string, FieldDef[]>> {
  const out = new Map<string, FieldDef[]>();
  for (const t of start.take ?? []) {
    const id = t.rows && def.form.find((f) => f.id === t.field)?.linkBaseId;
    if (id && !out.has(id)) out.set(id, (await loadBase(db, id)).fields);
  }
  return out;
}

/** Строки, которые сообщение приносит в базу. Уже имеющуюся узнают по полю key: второй раз тот же клиент или товар не заводится. */
async function putRows(tx: Db, r: HookRowsRead, fields: FieldDef[], teamId: string | null): Promise<string[]> {
  const key = fields.find((f) => f.id === r.key && f.type !== 'secret');
  const rule = key?.type === 'phone' ? await loadPhoneRule(tx) : null;
  const ids: string[] = [];
  for (const raw of r.list) {
    const parsed = key && raw[key.id] !== undefined ? parseValue(key, raw[key.id], raw) : null;
    if (parsed?.ok && !isEmpty(parsed.value)) {
      const v = parsed.value!;
      // Два сообщения об одном новом клиенте приходят разом: второе дождётся первого.
      await tx`select pg_advisory_xact_lock(hashtextextended(${`${key!.id}:${JSON.stringify(v)}`}, 0))`;
      const fits = key!.type === 'phone' ? tx`r.data ->> ${key!.id} is not null and ${phoneKeySql(tx, tx`r.data ->> ${key!.id}` as never, rule)} = ${phoneKeySql(tx, tx`${String(v)}::text` as never, rule)}` : tx`r.data @> ${tx.json({ [key!.id]: v } as never)}`;
      const [old] = await tx<{ id: string }[]>`select r.id from rows r where r.base_id = ${r.baseId} and r.deleted_at is null and ${fits} order by r.created_at limit 1`;
      if (old) {
        if (!ids.includes(old.id)) ids.push(old.id);
        continue;
      }
    }
    ids.push((await createRow(tx, r.baseId, raw, { userId: null }, { teamId })).id);
  }
  return ids;
}

const plain = (v: Json): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
/** Поле с правилом видимости не раскрывает и своей ошибки: в ней бывает само значение. */
const closed = (def: ProcessDef, id: string): boolean => { const f = def.form.find((x) => x.id === id); return !!f && !!seeOf(f); };
/** Значение по этому пути попадает в поле, открытое не всем, или само похоже на ключ: в журнале его нет. */
const hushed = (def: ProcessDef, path: string): boolean => secretKey(path.split('.').at(-1)!) || takesOf(def.form, hookStart(def), null).some((t) => { const f = def.form.find((x) => x.id === t.field); return t.path === path && !!f && (!!seeOf(f) || isCovered(f) || !!f.personal); });
const notesOf = (def: ProcessDef, r: HookReading): string[] => r.notes.map((n) => (n.soft ? tr('Проверьте «{name}»: {text}', { name: n.name, text: n.text }) : tr('Из сообщения не взято «{name}»: {text}', { name: n.name, text: closed(def, n.field) ? tr('значение не подошло') : lower(n.text) })));
/** Защита от повторов включена, а узнавать повтор не по чему. */
export const NO_ONCE = (start: HookStart): Phrase => phrase('Номера «{path}» в сообщении нет, поэтому повтор не проверен', { path: start.once! });

/** Заявка началась, а эти поля пустые. Самих значений здесь нет: журнал читают и те, кому они закрыты. */
const LOST = (names: string[]): Phrase => phrase('Взято не всё: {list}. Причина в истории заявки', { list: names.slice(0, 10).join(', ') });
/** Почему сообщение не принято: коротко, без значений, и подробно. */
export function whyFailed(def: ProcessDef, e: unknown): { why: Phrase; detail: Phrase | null } {
  if (!(e instanceof AppError)) return { why: phrase('Сбой на сервере, причина записана в «Сервер и хранение»'), detail: null };
  const list = Object.entries(e.fields ?? {}).map(([id, text]) => ({ name: def.form.find((f) => f.id === id)?.name ?? id, text: closed(def, id) ? tr('значение не подошло') : lower(tr(text)) }));
  if (!list.length) return { why: e.phrase, detail: null };
  return { why: phrase('Не подошли поля: {list}', { list: list.map((x) => tr('«{name}»', { name: x.name })).join(', ') }), detail: phrase('{list}', { list: list.map((x) => `${tr('«{name}»', { name: x.name })}: ${x.text}`).join('; ') }) };
}

/** Запись журнала уже повторил кто-то ещё, или человек нажал дважды. */
export class AlreadyAgain extends AppError {
  constructor() {
    super(409, 'conflict', mark('Это сообщение только что повторили. Обновите журнал: заявка уже есть'));
  }
}
/** Запись блокируется до конца: из двух одновременных повторов второй увидит, что первый уже сделал. */
async function stillSame(tx: Db, processId: string, e: LogEntry): Promise<void> {
  const [r] = await tx<{ mark: string }[]>`select ${LOG_MARK(tx)} as mark from hook_log where process_id = ${processId} and id = ${e.id!} for update`;
  if (e.mark !== undefined && r?.mark !== e.mark) throw new AlreadyAgain();
}

export interface AcceptOptions {
  link: string;
  /** Запись журнала: новая или та, которую повторяют. */
  entry: LogEntry;
  /** Повторяют намеренно: заявка по этому номеру уже есть, но человек просит ещё одну. */
  force?: boolean;
  teamId: string | null;
}
/** Сообщение от настоящего отправителя. Всё, что по нему заводится, записывается вместе или не записывается совсем. */
export async function acceptMessage(sql: Sql, p: Published, m: HookMessage, o: AcceptOptions): Promise<Taken> {
  const start = hookStart(p.def);
  const chosen = !!start.take?.length || !!start.each;
  if (!chosen && (typeof m.body !== 'object' || m.body === null || Array.isArray(m.body))) throw bad('Пришлите JSON с полями формы');
  const list = start.each ? itemsAt(m, start.each) : null;
  if (list && list.length > MAX_EACH) throw bad(tr('В списке «{path}» {n} {n|элемент|элемента|элементов}, а за одно сообщение начинается не больше {max} заявок', { path: start.each!, n: list.length, max: MAX_EACH }));
  const all: (HookItem | undefined)[] = list ?? [undefined];
  const fit = all.filter((i) => !misfit(start, m, i));
  if (!fit.length) {
    const rule = all.length ? misfit(start, m, all[0])! : null;
    const why = rule ? phrase('Не подошло под условие: {path}', { path: rule.path }) : phrase('В сообщении нет списка «{path}» или он пустой', { path: start.each! });
    await writeLog(sql, p, { ...o.entry, state: 'skipped', why, detail: rule && !hushed(p.def, rule.path) ? cameText(m, rule.path, inItem(rule.path, start.each, all[0])) : null });
    return { state: 'skipped', requests: [] };
  }
  const done = await atomic(sql, async (tx): Promise<Taken> => {
    if (o.entry.id) await stillSame(tx, p.id, o.entry);
    const bases = await basesFor(tx, p.def, start);
    const made: string[] = [];
    const before: string[] = [];
    let blind = false;
    const lost = new Set<string>();
    for (const i of fit) {
      const key = onceKey(start, m, i);
      const print = key === null ? null : secretPrint(`${start.once}\n${key}`);
      const unsure = key === null && !!start.once;
      blind ||= unsure;
      if (print) {
        // Второе такое же сообщение, пришедшее в тот же миг, подождёт здесь, чем кончится первое.
        const [fresh] = await tx`insert into hook_keys (process_id, key) values (${p.id}, ${print}) on conflict do nothing returning 1`;
        if (!fresh && !o.force) {
          const [old] = await tx<{ request_id: string | null }[]>`select request_id from hook_keys where process_id = ${p.id} and key = ${print}`;
          if (old?.request_id) before.push(old.request_id);
          continue;
        }
      }
      // Человек ничего не выбирал: ключи сообщения это названия полей, и правила прежние, без поблажек.
      const read: HookReading = start.take?.length ? readHook(p.def.form, start, m, { zone: companyZone(), base: (id) => bases.get(id) }, i)
        : { data: byName(p.def, plain(i ? i.value : m.body)), rows: [], notes: [] };
      for (const n of read.notes) if (!n.soft) lost.add(n.name);
      const own: RowData = {};
      for (const r of read.rows) {
        const ids = await putRows(tx, r, bases.get(r.baseId)!, o.teamId);
        if (ids.length) own[r.field] = ids as Json;
      }
      const run = await startRequest(tx, p, {
        data: read.data, strict: true, doer: { link: o.link }, own, starterId: null, teamId: o.teamId, many: fit.length > 1, notes: [...notesOf(p.def, read), ...(unsure ? [told(NO_ONCE(start))] : [])], how: tr('Заявка создана другим сервисом'),
      });
      made.push(run.id);
      if (print) await tx`update hook_keys set request_id = ${run.id}, at = now() where process_id = ${p.id} and key = ${print}`;
    }
    const state: HookState = made.length ? 'taken' : 'repeat';
    const why = !made.length ? phrase('Повтор: сообщение с таким номером уже приходило') : before.length ? phrase('Часть списка уже приходила раньше, новых заявок: {n}', { n: made.length }) : lost.size ? LOST([...lost]) : blind ? NO_ONCE(start) : null;
    await writeLog(tx, p, { ...o.entry, state, why, detail: null, requests: made.length ? made : before, partly: made.length > 0 && lost.size > 0 });
    return { state, requests: made };
  });
  return done;
}
/** Значение, из-за которого сообщение пропущено. Его увидит только тот, кому открыты сообщения. */
function cameText(m: HookMessage, name: string, path: string): Phrase {
  const v = listAt(m, path);
  return v.length ? phrase('Пришло {path} = {value}', { path: name, value: v.slice(0, 5).map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ').slice(0, 200) }) : phrase('Такого значения в сообщении нет');
}
