// Кому и когда сообщить. Писем мало: об одном случае один раз, несколько случаев одним письмом, не чаще раза в полчаса на процесс.
import { phrase, type Phrase } from '@crm/shared/i18n';
import { rulesOf, whyText, type Cause, type WatchRules } from '@crm/shared/watch';
import { notify } from '../../core/events.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { editorsOf, People } from '../engine/people.ts';
import { atomic } from '../engine/run.ts';
import { loadWorkdays, minutesOf, weekday, zoned } from '../engine/time.ts';
import { clockOf, type WorkClock } from './clock.ts';
import { loadSettings } from './settings.ts';
import { nameOfStep, type CaseRow } from './steps.ts';

interface Process {
  id: string;
  name: string;
  kind_id: string;
  published: number | null;
  owners: string[];
  watch: Partial<WatchRules> | null;
  rules: WatchRules;
}
type Told = CaseRow & { no: number | null; title: string | null; version: number | null; team_id: string | null; came_at: Date | null; usual: number | null };
/** Случаи одного процесса для одного человека. */
interface Letter {
  process: Process;
  requests: Told[];
  steps: Told[];
}

/** Ответственному за архивный процесс его заявки уже не открыты: о них узнаёт только руководитель. */
const loadProcesses = async (tx: Db, ids: string[], common: WatchRules): Promise<Process[]> =>
  (await tx<Process[]>`select id, name, kind_id, published, watch, case when archived_at is null then array_remove(coalesce(owner_ids, array[created_by]), null) else '{}' end as owners from processes where id = any(${ids}::uuid[])`).map((p) => ({ ...p, rules: rulesOf(p.watch, common) }));

/** Случаи, о которых решено не писать. Время '-infinity' отличает их от рассказанных: если то же место застрянет по другой причине, о нём напишут. */
async function hush(tx: Db, processes: Process[]): Promise<void> {
  for (const { id, rules } of processes) {
    const silent = rules.tell === 'never' || !rules.to.length;
    const kinds = rules.about.filter((c) => c !== 'steps');
    await tx`update watch_cases set told_at = '-infinity' where id in (select id from watch_cases where process_id = ${id} and told_at is null and closed_at is null
      and (${silent}::boolean or case when request_id is null then ${!rules.about.includes('steps')}::boolean else kind <> all(${kinds satisfies Cause[]}::text[]) end) order by id for update skip locked)`;
  }
}

/** Отмечает случаи рассказанными и раскладывает по людям: ответственным всё, руководителю заявки его команды. */
async function sort(tx: Db, processes: Process[], people: People): Promise<Map<string, Letter[]>> {
  const ids = processes.map((p) => p.id);
  await hush(tx, processes);
  const cases = await tx<Told[]>`with mine as (update watch_cases set told_at = now() where id in (select id from watch_cases where process_id = any(${ids}::uuid[]) and told_at is null and closed_at is null order by id for update skip locked) returning *)
    select c.*, r.no, r.title, r.version, r.team_id, s.came_at, w.usual from mine c left join requests r on r.id = c.request_id left join request_stays s on s.request_id = c.request_id and s.token = c.token
      left join watch_steps w on w.process_id = c.process_id and w.step_id = c.step_id order by c.opened_at, c.id`;
  const out = new Map<string, Letter[]>();
  for (const process of processes) {
    // Об ошибке тем, кто правит процесс, уже написал движок.
    const own = cases.filter((c) => c.process_id === process.id);
    const knows = own.some((c) => c.kind === 'error') ? await editorsOf(tx, { id: process.id, kindId: process.kind_id }) : [];
    const { to } = process.rules;
    // Все ответственные ушли из компании: о застрявшей заявке узнаёт тот, кто может назначить нового.
    const left = to.includes('owners') && process.owners.length > 0 && !process.owners.some((id) => people.list.get(id)?.active);
    const owners = left && own.length ? await editorsOf(tx, { id: process.id, kindId: process.kind_id }) : process.owners;
    for (const c of own) {
      const lead = c.request_id && to.includes('lead') ? people.chief(c.team_id) : null;
      for (const id of new Set([...(to.includes('owners') ? owners : []), ...(lead ? [lead] : [])])) {
        if (!people.list.get(id)?.active || (c.kind === 'error' && knows.includes(id))) continue;
        const letters = out.get(id) ?? out.set(id, []).get(id)!;
        let letter = letters.find((x) => x.process === process);
        if (!letter) letters.push((letter = { process, requests: [], steps: [] }));
        (c.request_id ? letter.requests : letter.steps).push(c);
      }
    }
  }
  return out;
}

/** Причина на языке компании: внутри фразы она уже готовый текст с названиями, которые написали люди. */
async function reason(tx: Db, p: Process, c: Told, clock: WorkClock): Promise<string> {
  const step = await nameOfStep(tx, p.id, c.version ?? p.published, c.step_id);
  return whyText({ kind: c.kind, step, data: c.data }, c.came_at ? clock.minutes(c.came_at, new Date()) : 0, c.usual, clock.day);
}
const listLink = (p: Process) => `/watch/requests?process=${p.id}`;

/** Сразу, как заметили. */
async function tellNow(tx: Db, p: Process, people: People, clock: WorkClock): Promise<boolean> {
  const sorted = await sort(tx, [p], people);
  for (const [id, letters] of sorted) {
    for (const { requests, steps } of letters) {
      const [first] = requests;
      if (requests.length === 1) await notify(tx, [id], phrase('Заявка № {no} «{title}»: {why}', { no: String(first.no), title: first.title ?? '', why: await reason(tx, p, first, clock) }), `/requests/${first.request_id}`, 'stuck');
      else if (first) await notify(tx, [id], phrase('«{process}»: {n} {n|заявка требует|заявки требуют|заявок требуют} внимания', { process: p.name, n: requests.length }), listLink(p), 'stuck');
      for (const c of steps) await notify(tx, [id], phrase('«{process}»: {why}', { process: p.name, why: await reason(tx, p, c, clock) }), '/watch', 'stuck');
    }
  }
  return sorted.size > 0;
}
/** Одна сводка на человека по всем его процессам. */
async function tellDigest(tx: Db, processes: Process[], people: People): Promise<void> {
  for (const [id, letters] of await sort(tx, processes, people)) {
    const count = (get: (x: Letter) => unknown[]) => letters.reduce((s, x) => s + get(x).length, 0);
    const n = count((x) => x.requests);
    const steps = count((x) => x.steps);
    const names = letters.slice(0, 5).map((x) => phrase('«{name}»', { name: x.process.name })).reduce((a, b) => phrase('{a}, {b}', { a, b }));
    const list = letters.length > 5 ? phrase('{names}…', { names }) : names;
    const text: Phrase = !steps ? phrase('Присмотр за день: {n} {n|заявка требует|заявки требуют|заявок требуют} внимания. {list}', { n, list })
      : !n ? phrase('Присмотр за день: {steps} {steps|шаг идёт|шага идут|шагов идут} хуже обычного. {list}', { steps, list })
        : phrase('Присмотр за день: {n} {n|заявка требует|заявки требуют|заявок требуют} внимания, {steps} {steps|шаг идёт|шага идут|шагов идут} хуже обычного. {list}', { n, steps, list });
    await notify(tx, [id], text, n ? (letters.length === 1 ? listLink(letters[0].process) : '/watch/requests') : '/watch', 'stuck');
  }
}

export async function tellCases(sql: Sql, now = new Date()): Promise<void> {
  const waiting = await sql<{ id: string }[]>`select distinct process_id as id from watch_cases where told_at is null and closed_at is null`;
  if (!waiting.length) return;
  const w = await loadWorkdays(sql);
  const { rules, pause, digestAt } = await loadSettings(sql);
  const { date, minutes } = zoned(now, w.timezone);
  const clock = clockOf(w);
  const all = await loadProcesses(sql, waiting.map((x) => x.id), rules);
  // Молчаливым процессам очередь не нужна: их случаи сразу отмечаются, чтобы не прийти потом все разом, когда писать разрешат.
  const quiet = all.filter((p) => p.rules.tell === 'never' || !p.rules.to.length || !p.rules.about.length);
  if (quiet.length) await atomic(sql, (tx) => hush(tx, quiet));
  const list = all.filter((p) => !quiet.includes(p));
  const daily = (p: Process) => p.rules.tell === 'daily';
  /** Очередь на процесс: второй проверяющий ждёт здесь и увидит, что уже написано. */
  const hold = async (tx: Db, ids: string[], ready: { where: Fragment }): Promise<string[]> => {
    await tx`insert into watch_told (process_id) select unnest(${ids}::uuid[]) on conflict do nothing`;
    return (await tx<{ process_id: string }[]>`select process_id from watch_told where process_id = any(${ids}::uuid[]) and ${ready.where} order by process_id for update`).map((x) => x.process_id);
  };
  for (const p of list.filter((x) => !daily(x))) {
    await atomic(sql, async (tx) => {
      const free = await hold(tx, [p.id], { where: tx`(told_at is null or told_at < now() - make_interval(mins => ${pause}))` as Fragment });
      if (!free.length) return;
      // Паузу начинает только настоящее письмо: иначе случай, о котором молчим, задержал бы тот, о котором писать нужно.
      if (await tellNow(tx, p, await People.load(tx, date), clock)) await tx`update watch_told set told_at = now() where process_id = ${p.id}`;
    });
  }
  const morning = list.filter(daily);
  if (!morning.length || minutes < minutesOf(digestAt ?? w.from) || !w.days.includes(weekday(date)) || w.holidays.includes(date)) return;
  await atomic(sql, async (tx) => {
    const free = await hold(tx, morning.map((p) => p.id), { where: tx`(digest_on is null or digest_on < ${date})` as Fragment });
    if (!free.length) return;
    await tx`update watch_told set digest_on = ${date} where process_id = any(${free}::uuid[])`;
    await tellDigest(tx, morning.filter((p) => free.includes(p.id)), await People.load(tx, date));
  });
}
