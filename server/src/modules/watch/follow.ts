// Учёт при каждом переходе заявки: сколько простояла на шаге, не остановилась ли, не просят ли помощи, не гоняют ли её по кругу.
// Работает в той же транзакции и под тем же замком на заявку, что и сам переход, поэтому случай закрывается ровно тогда, когда заявка сдвинулась.
import type { Phrase } from '@crm/shared/i18n';
import { rulesOf, settingsOf, type Why, type WatchRules, type WatchSettings } from '@crm/shared/watch';
import { allSteps } from '@crm/shared/tree';
import { emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { followers, type Run, type Token } from '../engine/run.ts';

export const changedCases = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'watch' });

interface Known {
  cases: { id: string; kind: Why; token: number; step: string }[];
  blocked: { step: string; visit: number; note: string | null }[];
  returns: number;
  rules: Partial<WatchRules> | null;
  common: Partial<WatchSettings> | null;
}
interface Wanted {
  kind: 'error' | 'blocked' | 'returns';
  token: number;
  step: string;
  data: Record<string, string | number | Phrase>;
}

/** С какого момента шаг стоит дольше, чем задумано. Ожидание со сроком: с самого срока. Вложенная заявка застревает сама, основная её просто ждёт. */
function standsFrom(run: Run, t: Token) {
  const { db } = run;
  if (t.wait === 'child') return db`'infinity'::timestamptz`;
  if (!t.wait || !['time', 'change', 'reply', 'answer', 'consent'].includes(t.wait)) return db`${t.since}::timestamptz`;
  return db`coalesce((select max(x.fire_at) from timers x where x.request_id = ${run.id} and x.step_id = ${t.step} and x.visit = ${t.visit} and x.kind = ${t.wait} and x.done_at is null and (x.kind = 'change' or isfinite(x.fire_at))), ${t.since}::timestamptz)`;
}

async function follow(run: Run, was: Token[]): Promise<void> {
  const { db } = run;
  const here = run.open ? run.state.tokens.filter((t) => t.wait) : [];
  const old = was.filter((t) => t.wait);
  const before = (t: Token) => old.find((x) => x.id === t.id);
  const gone = old.filter((t) => !here.some((x) => x.id === t.id));
  const fresh = here.filter((t) => { const o = before(t); return !o || o.wait !== t.wait || o.visit !== t.visit; });

  // Назад: заявка пришла на более ранний шаг, где уже бывала. Шаг, который упал с первой же попытки, ещё не засчитан, поэтому у него сравнение другое.
  const order = new Map(allSteps(run.def.steps).map((s, i) => [s.id, i]));
  const again = here.filter((t) => !before(t) && (run.state.visits[t.step] ?? 0) > (t.visit ? 1 : 0));
  const back = (t: Token) => again.some((x) => order.get(x.step)! <= order.get(t.step)!);

  if (gone.length) {
    // Соседние ветки при возврате тоже останавливаются, но вернули не с них: у них нет ни одного ответа.
    await db`update request_stays s set left_at = now(), returned = x.back and (${gone.length === 1}::boolean or exists (select 1 from tasks t where t.request_id = s.request_id and t.step_id = s.step_id and t.visit = s.visit and t.status in ('done', 'rejected'))),
        late = s.late or exists (select 1 from tasks t where t.request_id = s.request_id and t.step_id = s.step_id and t.visit = s.visit and t.due_at < coalesce(t.done_at, now()))
      from unnest(${gone.map((t) => t.id)}::int[], ${gone.map(back)}::boolean[]) as x(token, back) where s.request_id = ${run.id} and s.token = x.token and s.left_at is null`;
  }
  for (const t of fresh) {
    await db`insert into request_stays (process_id, request_id, token, step_id, visit, wait, came_at, from_at, failed)
      values (${run.processId}, ${run.id}, ${t.id}, ${t.step}, ${t.visit}, ${t.wait!}, ${t.since}, ${standsFrom(run, t)}, ${t.wait === 'error'})
      on conflict (request_id, token) do update set visit = excluded.visit, wait = excluded.wait, from_at = excluded.from_at, failed = request_stays.failed or excluded.failed`;
  }
  if (run.status === 'done' || run.status === 'failed') {
    await db`insert into request_stays (process_id, request_id, token, came_at, from_at, left_at) values (${run.processId}, ${run.id}, 0, ${run.createdAt}, ${run.createdAt}, now()) on conflict (request_id, token) do nothing`;
  }

  const [now] = await db<Known[]>`select
    coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'token', c.token, 'step', c.step_id)) from watch_cases c where c.request_id = ${run.id} and c.closed_at is null), '[]') as cases,
    coalesce((select jsonb_agg(jsonb_build_object('step', t.step_id, 'visit', t.visit, 'note', t.blocked_note)) from tasks t where t.request_id = ${run.id} and t.status = 'open' and t.blocked_at is not null), '[]') as blocked,
    (select count(*) from request_stays s where s.request_id = ${run.id} and s.returned) as returns, (select p.watch from processes p where p.id = ${run.processId}) as rules, (select value from settings where key = 'watch') as common`;

  const wanted: Wanted[] = here.flatMap((t): Wanted[] => (t.wait === 'error' ? [{ kind: 'error', token: t.id, step: t.step, data: { text: t.error ?? '', ...(t.why ? { why: t.why } : {}) } }] : []));
  for (const b of now.blocked) {
    const t = here.find((x) => x.step === b.step && x.visit === b.visit);
    if (t && !wanted.some((w) => w.kind === 'blocked' && w.token === t.id)) wanted.push({ kind: 'blocked', token: t.id, step: t.step, data: { note: b.note ?? '' } });
  }
  const turned = gone.find(back);
  const round = now.cases.find((c) => c.kind === 'returns');
  const landed = again[0] ?? here[0];
  if (turned && landed && !round && now.returns > rulesOf(now.rules, settingsOf(now.common).rules).returns) wanted.push({ kind: 'returns', token: landed.id, step: turned.step, data: { n: now.returns } });

  const over = now.cases.filter((c) => {
    if (!run.open) return true;
    // Круг закончился, когда шаг, с которого возвращали, заявку пропустил.
    if (c.kind === 'returns') return gone.some((t) => t.step === c.step && !back(t));
    if (!here.some((t) => t.id === c.token)) return true;
    return (c.kind === 'error' || c.kind === 'blocked') && !wanted.some((w) => w.kind === c.kind && w.token === c.token);
  });
  if (over.length) await db`update watch_cases set closed_at = now() where id = any(${over.map((c) => c.id)}::uuid[]) and closed_at is null`;
  if (round && !over.includes(round) && landed && (round.token !== landed.id || turned)) await db`update watch_cases set token = ${landed.id}, data = ${db.json({ n: now.returns })} where id = ${round.id}`;

  const added = wanted.filter((w) => !now.cases.some((c) => c.kind === w.kind && c.token === w.token));
  for (const w of added) {
    // Фраза для перевода у одной и той же причины складывается по-разному, поэтому сравнивается готовый текст.
    const { why: _, ...said } = w.data;
    // О «Не получается» движок пишет сам в ту же секунду. Об одном и том же после повтора шага второй раз не пишем.
    await db`insert into watch_cases (process_id, request_id, token, step_id, kind, data, told_at) values (${run.processId}, ${run.id}, ${w.token}, ${w.step}, ${w.kind}, ${db.json(w.data as never)},
      ${w.kind === 'blocked' ? db`now()` : db`(select max(c.told_at) from watch_cases c where c.request_id = ${run.id} and c.token = ${w.token} and c.kind = ${w.kind} and c.data - 'why' = ${db.json(said as never)} and isfinite(c.told_at))`}) on conflict do nothing`;
  }
  if (added.length || over.length) await changedCases(db);
}
followers.push(follow);
