// Срок хранения полей заявки: через столько дней после закрытия значение закрывают точками или стирают насовсем. Правило стоит у поля в процессе.
import { currencyOf, formatMoney } from '@crm/shared/money';
import { isEmpty, isSecretRef, kindOf, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { phrase, quoted, told, tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import { hushed, ruled, seeOf } from '@crm/shared/sight';
import { allSteps } from '@crm/shared/tree';
import { audit } from '../../core/events.ts';
import { inLang } from '../../core/lang.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { loadWorkdays } from '../engine/time.ts';
import { Values } from '../engine/values.ts';

const DOTS = '•••';
/** Столько заявок за один раз: дальше очередь переходит к другим делам. */
const PORTION = 50;
const EVERY = 60_000;

interface Closed {
  id: string;
  no: number;
  process_id: string;
  version: number;
  title: string;
  data: RowData;
  steps: Record<string, RowData>;
  starter_id: string | null;
  team_id: string | null;
  row_id: string | null;
  created_at: Date;
}
const FIELDS = ['id', 'no', 'process_id', 'version', 'title', 'data', 'steps', 'starter_id', 'team_id', 'row_id', 'created_at'];

/** Как значение могло быть записано в тексте: как есть и так, как его показывают людям. Короткое не ищем: вместе с ним исчезли бы чужие слова. */
async function formsOf(db: Db, r: Closed, def: ProcessDef, fields: FieldDef[]): Promise<string[]> {
  const out = new Set<string>();
  const values = new Values({ db, def, no: r.no, starterId: r.starter_id, teamId: r.team_id, createdAt: r.created_at, rowId: r.row_id, data: r.data, steps: r.steps, me: { id: null, teamId: null }, workdays: await loadWorkdays(db) });
  for (const f of fields) {
    const value = r.data[f.id];
    if (isEmpty(value) || isSecretRef(value)) continue;
    const bare = { ...f, see: undefined, mask: undefined } as FieldDef;
    if (typeof value === 'string' || (typeof value === 'number' && kindOf(f) !== 'money')) out.add(String(value));
    if (kindOf(f) !== 'bool') out.add(await inLang(null, () => values.text({ field: bare, value, data: r.data })));
    if (kindOf(f) === 'money' && typeof value === 'number') out.add(formatMoney(value, currencyOf(f, r.data)));
  }
  return [...out].map((x) => x.trim()).filter((x) => x.length >= 4).sort((a, b) => b.length - a.length);
}
const wash = (text: string, forms: string[]): string => forms.reduce((t, x) => t.replaceAll(x, DOTS), text);
/** Убирает из JSON сами поля и все упоминания их значений. */
function purge(v: Json | undefined, ids: ReadonlySet<string>, forms: string[]): Json {
  if (typeof v === 'string') return wash(v, forms);
  if (Array.isArray(v)) return v.map((x) => purge(x, ids, forms));
  if (typeof v !== 'object' || v === null) return v ?? null;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !ids.has(k)).map(([k, x]) => [k, purge(x as Json, ids, forms)]));
}

/** Переписывает строки таблицы, в которых что-то изменилось. */
async function rewrite(db: Db, table: string, columns: string[], where: unknown, ids: ReadonlySet<string>, forms: string[]): Promise<void> {
  const list = await db`select id, ${db(columns)} from ${db(table)} where ${where as Fragment}`;
  for (const row of list) {
    const next = Object.fromEntries(columns.flatMap((c) => {
      const now = purge(row[c] as Json, ids, forms);
      return row[c] == null || JSON.stringify(now) === JSON.stringify(row[c]) ? [] : [[c, typeof row[c] === 'string' ? now : db.json(now as never)]];
    }));
    if (Object.keys(next).length) await db`update ${db(table)} set ${db(next as never)} where id = ${row.id}`;
  }
}

/** Стирает поля одной закрытой заявки везде, где лежит их значение. from: заявки, в которые его передал процесс, стираются вместе с ней. */
async function eraseIn(db: Db, r: Closed, ids: Set<string>, outer: string[] = [], depth = 0): Promise<string[]> {
  const def = await loadDef(db, r.process_id, r.version);
  const fields = ruled(def).fields.filter((f) => ids.has(f.id));
  const forms = [...new Set([...(await formsOf(db, r, def, fields)), ...outer])];
  const files = fields.filter((f) => f.type === 'file').flatMap((f) => (Array.isArray(r.data[f.id]) ? (r.data[f.id] as string[]) : []));

  const mine = db`request_id = ${r.id}`;
  await rewrite(db, 'requests', ['title', 'result', 'error', 'data'], db`id = ${r.id}`, ids, forms);
  // Результаты шагов лежат под именами чужих полей: другая заявка могла назвать своё поле так же.
  await rewrite(db, 'requests', ['steps', 'state', 'result_phrase'], db`id = ${r.id}`, new Set(), forms);
  await rewrite(db, 'tasks', ['title', 'comment', 'returned_with', 'blocked_note', 'result'], mine, ids, forms);
  await rewrite(db, 'request_log', ['text', 'phrase', 'data'], mine, ids, forms);
  await rewrite(db, 'timers', ['payload'], mine, ids, forms);
  // «Присмотр» хранит свою копию: чем остановлен шаг и что написал тот, у кого не получается.
  await rewrite(db, 'watch_cases', ['data'], mine, ids, forms);
  await rewrite(db, 'talk_messages', ['text'], mine, ids, forms);
  await rewrite(db, 'telegram_jobs', ['payload'], mine, ids, forms);
  await rewrite(db, 'drafts', ['data', 'comment'], db`task_id in (select id from tasks where ${mine})`, ids, forms);
  await rewrite(db, 'each_rows', ['data', 'error'], db`pass_id in (select id from each_passes where ${mine})`, ids, forms);
  await rewrite(db, 'each_rows', ['steps'], db`pass_id in (select id from each_passes where ${mine})`, new Set(), forms);
  // У кого заявка не открыта, тому уведомление пришло без ссылки: его узнаём по минуте записи в истории.
  await rewrite(db, 'notifications', ['text', 'phrase'], db`(link = any(array[${`/requests/${r.id}`}] || array(select '/tasks/' || t.id from tasks t where t.request_id = ${r.id})) or (link is null and created_at in (select l.at from request_log l where l.request_id = ${r.id})))`, new Set(), forms);
  await rewrite(db, 'webhook_deliveries', ['body'], db`created_at >= ${r.created_at} and body like ${`%${r.id}%`}`, new Set(), forms);
  await eraseBodies(db, r.id, fields);
  // Сообщение чужого сервиса, с которого началась заявка, хранит то же значение.
  await db`update hook_log set body = null, detail = null where request_ids @> array[${r.id}]::uuid[]`;
  await db`update hook_samples set body = null where process_id = ${r.process_id} and not own`;
  await db`update documents set content = null where ${mine} and status <> 'making' and content is not null`;
  await db`delete from request_sums where ${mine} and field = any(${fields.map((f) => `data.${f.id}`)})`;
  await db`delete from slot_bookings where ${mine} and row_id is null and request_field = any(${fields.map((f) => f.id)}) and ends_at < now()`;
  await db`delete from sealed_values where ${mine} and field_id = any(${fields.map((f) => f.id)})`;
  if (fields.some((f) => f.type === 'secret')) await db`delete from sealed_messages where message_id in (select message_id from secret_handouts where ${mine} and message_id is not null)`;
  await dropFiles(db, r.id, files);

  if (depth < 10) {
    // Процесс передал значение в другую заявку: там лежит его копия.
    for (const s of allSteps(def.steps)) {
      if (s.kind !== 'subprocess') continue;
      const given = s.inputs.filter((x) => x.value && 'ref' in x.value && ids.has(x.value.ref.split('.')[1]) && x.value.ref.startsWith('data.')).map((x) => x.fieldId);
      if (!given.length && !forms.length) continue;
      for (const child of await db<Closed[]>`select ${db(FIELDS)} from requests where parent_id = ${r.id} and parent_step = ${s.id} for update`) {
        await eraseIn(db, child, new Set(given), forms, depth + 1);
        await dropResult(db, r.id, s.id, new Set(given), forms);
      }
    }
    // И обратно: результат заявки лежит у той, что её запустила.
    const [up] = depth ? [] : await db<{ parent_id: string; parent_step: string }[]>`select parent_id, parent_step from requests where id = ${r.id} and parent_id is not null and parent_step is not null`;
    if (up) await dropResult(db, up.parent_id, up.parent_step, ids, forms);
  }
  return fields.filter((f) => f.id in r.data).map((f) => f.name);
}
async function dropResult(db: Db, requestId: string, step: string, ids: ReadonlySet<string>, forms: string[]): Promise<void> {
  const [r] = await db<{ steps: Record<string, RowData> }[]>`select steps from requests where id = ${requestId} for update`;
  if (r?.steps[step]) await db`update requests set steps = ${db.json({ ...r.steps, [step]: purge(r.steps[step] as Json, ids, forms) } as never)} where id = ${requestId}`;
}
/** Веб-хук отправляет значения под названиями полей, поэтому короткие и числовые значения находят по названию. */
async function eraseBodies(db: Db, requestId: string, fields: FieldDef[]): Promise<void> {
  const names = new Set(fields.flatMap((f) => [f.id, f.name]));
  for (const d of await db<{ id: string; body: string }[]>`select id, body from webhook_deliveries where body like ${`%${requestId}%`}`) {
    let body: Json;
    try { body = JSON.parse(d.body) as Json; } catch { continue; }
    const next = JSON.stringify(purge(body, names, []));
    if (next !== JSON.stringify(body)) await db`update webhook_deliveries set body = ${next} where id = ${d.id}`;
  }
}
/** Файл, который больше нигде не приложен, уберёт обычная уборка файлов. */
async function dropFiles(db: Db, requestId: string, files: string[]): Promise<void> {
  if (!files.length) return;
  const [r] = await db<{ data: RowData }[]>`select data from requests where id = ${requestId}`;
  const left = JSON.stringify(r.data);
  const gone = files.filter((id) => !left.includes(id));
  if (!gone.length) return;
  await db`delete from file_links where request_id = ${requestId} and file_id = any(${gone}::uuid[])`;
  await db`update files f set used_at = null, created_at = least(created_at, now() - interval '2 days') where f.id = any(${gone}::uuid[]) and not exists (select 1 from file_links l where l.file_id = f.id)`;
}

/** Названия заявки и её задач читают все, поэтому закрытое в них заменяется точками. */
async function dotTitles(db: Db, r: Closed, def: ProcessDef, ids: Set<string>): Promise<void> {
  const forms = await formsOf(db, r, def, ruled(def).fields.filter((f) => ids.has(f.id)));
  if (!forms.length) return;
  await rewrite(db, 'requests', ['title'], db`id = ${r.id}`, new Set(), forms);
  await rewrite(db, 'tasks', ['title'], db`request_id = ${r.id}`, new Set(), forms);
}

interface Rule {
  process: string;
  version: number;
  what: 'dots' | 'erase';
  days: number;
  fields: string[];
}
/** Сроки всех версий, в которых они есть. Срок работающей версии действует и на прежние заявки, это решает loadDef. */
let known: { key: string; list: { process_id: string; version: number }[] } | null = null;
async function rulesNow(db: Db): Promise<Rule[]> {
  // Версии не меняются, поэтому все их описания перечитываем, только когда появилась новая.
  const [{ key }] = await db<{ key: string }[]>`select count(*) || ':' || coalesce(max(published_at)::text, '') as key from process_versions`;
  if (known?.key !== key) known = { key, list: await db`select process_id, version from process_versions where process_id in (select process_id from process_versions where def::text like '%"later":%') order by process_id, version` };
  const versions = known.list;
  const out: Rule[] = [];
  for (const v of versions) {
    const def = await loadDef(db, v.process_id, v.version);
    for (const f of ruled(def).fields) {
      const later = seeOf(f)?.later;
      if (!later || later.do === 'keep') continue;
      const same = out.find((x) => x.process === v.process_id && x.version === v.version && x.what === later.do && x.days === later.days);
      if (same) same.fields.push(f.id);
      else out.push({ process: v.process_id, version: v.version, what: later.do, days: later.days, fields: [f.id] });
    }
  }
  return out;
}
/** Одна порция: заявки, которые уже взял другой сервер, пропускаются. Возвращает, сколько обработано. */
async function portion(sql: Sql, rule: Rule): Promise<number> {
  return sql.begin(async (tx) => {
    // Пока открыта заявка, которая запустила эту или запущена ею, значение ещё может понадобиться.
    const list = await tx<Closed[]>`select ${tx(FIELDS)} from requests r where process_id = ${rule.process} and version = ${rule.version} and status in ('done', 'failed', 'cancelled') and finished_at <= now() - make_interval(days => ${rule.days}) and data ?| ${rule.fields}::text[]
      ${rule.what === 'dots' ? tx`and exists (select 1 from unnest(${rule.fields}::text[]) x(id) where r.data ? x.id and not exists (select 1 from sight_done d where d.request_id = r.id and d.field_id = x.id and d.what = 'dots'))` : tx``}
      and not exists (select 1 from requests p where p.id = r.parent_id and p.status in ('active', 'error')) and not exists (select 1 from requests c where c.parent_id = r.id and c.status in ('active', 'error'))
      order by finished_at limit ${PORTION} for update skip locked`;
    const def = list.length ? await loadDef(tx, rule.process, rule.version) : null;
    for (const r of list) {
      const ids = new Set(rule.fields.filter((id) => id in r.data));
      if (rule.what === 'dots') await dotTitles(tx, r, def!, ids);
      else {
        const names = await eraseIn(tx, r, ids);
        const said = phrase('По сроку хранения стёрто: {fields}', { fields: names.map(quoted).join(', ') });
        await tx`insert into request_log (request_id, kind, text, phrase) values (${r.id}, 'erased', ${told(said)}, ${tx.json(said as never)})`;
        await audit(tx, { userId: null, action: 'erase', entity: 'request', entityId: r.id, title: tr('Заявка № {no}', { no: r.no }), data: { fields: [...ids], days: rule.days } });
      }
      await tx`insert into sight_done (request_id, field_id, what) select ${r.id}, x, ${rule.what} from unnest(${[...ids]}::text[]) x on conflict do nothing`;
    }
    return list.length;
  }) as Promise<number>;
}

// ——— Поле закрыли в новой версии ———

/** Поля, которые в новой версии закрыты хоть для кого-то, а в прежней были открыты всем. */
export async function closedNow(db: Db, processId: string, before: ProcessDef | null, after: ProcessDef): Promise<void> {
  if (!before) return;
  const was = new Set(ruled(before).fields.filter(hushed).map((f) => f.id));
  const fields = ruled(after).fields.filter((f) => hushed(f) && !was.has(f.id)).map((f) => f.id);
  if (fields.length) await db`insert into sight_titles (process_id, fields) values (${processId}, ${fields})`;
}
async function titles(sql: Sql): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [job] = await tx<{ id: number; process_id: string; fields: string[]; after_id: string | null }[]>`select * from sight_titles order by id limit 1 for update skip locked`;
    if (!job) return false;
    const list = await tx<Closed[]>`select ${tx(FIELDS)} from requests where process_id = ${job.process_id} and data ?| ${job.fields}::text[] ${job.after_id ? tx`and id > ${job.after_id}` : tx``} order by id limit ${PORTION * 4}`;
    for (const r of list) {
      const def = await loadDef(tx, r.process_id, r.version);
      // Компания могла решить, что новая версия прежних заявок не касается.
      await dotTitles(tx, r, def, new Set(ruled(def).fields.filter((f) => job.fields.includes(f.id) && hushed(f)).map((f) => f.id)));
    }
    if (list.length < PORTION * 4) await tx`delete from sight_titles where id = ${job.id}`;
    else await tx`update sight_titles set after_id = ${list.at(-1)!.id} where id = ${job.id}`;
    return true;
  }) as Promise<boolean>;
}

let next = 0;
export async function sightTick(sql: Sql): Promise<void> {
  if (await titles(sql)) return;
  if (Date.now() < next) return;
  next = Date.now() + EVERY;
  await eraseDue(sql);
}
/** Проходит все сроки. more: порция была полной, и продолжить нужно сразу. */
export async function eraseDue(sql: Sql): Promise<void> {
  for (const rule of await rulesNow(sql)) if ((await portion(sql, rule)) === PORTION) next = 0;
}
