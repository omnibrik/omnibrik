// Перемены посреди работы: люди, поля, базы, процессы, правила, счета, модули. Часть потом возвращают, как это бывает у людей.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { books } from './life-checks.ts';
import type { Person, Reply } from './life-kit.ts';
import type { World } from './life-world.ts';
import { TEAMS } from './life-world.ts';

type Row = Record<string, any>;
/** heavy: поднимает ещё один процесс сервера, в коротком прогоне не нужен. */
export interface Change { name: string; heavy?: boolean; run: (w: World) => Promise<(() => Promise<unknown>) | void | unknown> }

const A = (w: World, method: string, url: string, body: unknown = {}) => w.act(w.admin, method, url, body);
/** Отказ с понятным текстом здесь тоже ответ: например, база нужна процессу. Поломкой считается только 5xx, её ловит сам стенд. */
const fine = (r: Reply) => r.status === 200;
/** Ответ потерялся вместе со связью: перемена могла и случиться, поэтому её тоже нужно вернуть. */
export const lost = (r: Reply) => r.status === 0 || r.status >= 500;
const went = (r: Reply) => fine(r) || lost(r);
const someone = (w: World, ...roles: string[]): Person | null => { const l = w.with(...(roles.length ? roles : ['junior', 'sales', 'tester'])); return l.length > 3 ? w.rnd.one(l) : null; };
const processRow = async (w: World, key: string) => (await w.L.sql<Row[]>`select id, draft_rev as rev, published, archived_at from processes where id = ${w.id[`processes.${key}`]}`)[0];
const LIVE = ['assignment', 'digital_sale', 'service_tasks', 'rent', 'scoring', 'reward', 'payment', 'stock_sale'];

async function publish(w: World, key: string, change: (def: any) => any): Promise<Reply> {
  const now = await w.get(w.admin, `/processes/${w.id[`processes.${key}`]}`);
  if (!fine(now)) return now;
  const saved = await w.raw(w.admin, 'PUT', `/processes/${now.body.id}/draft`, { rev: now.body.rev, def: change(structuredClone(now.body.def)) });
  if (!fine(saved)) return saved;
  return A(w, 'POST', `/processes/${now.body.id}/publish`, { rev: saved.body.rev });
}

export const CHANGES: Change[] = [
  { name: 'увольнение с открытыми задачами', run: async (w) => {
    const [busy] = await w.L.sql<Row[]>`select t.assignee_id as id from tasks t join users u on u.id = t.assignee_id where t.status = 'open' and u.status = 'active' and u.login like 'worker%' group by 1 order by count(*) desc offset ${w.rnd.int(3)} limit 1`;
    const p = w.people.find((x) => x.id === busy?.id) ?? someone(w);
    if (!p || p.roles.has('findir') || p.roles.has('keeper') || w.with(...p.roles).length < 3) return;
    const hr = w.rnd.one(w.with('hr'));
    const r = await w.act(w.rnd.odds(0.6) ? hr : w.admin, 'POST', `/users/${p.id}/${w.rnd.odds(0.7) ? 'dismiss' : 'block'}`);
    if (fine(r)) return async () => {
      await A(w, 'POST', `/users/${p.id}/return`);
      const back = await w.L.send('POST', '/login', { body: { login: p.login, password: p.password } });
      if (back.status === 200) p.cookie = back.cookies.find((c) => c.startsWith('crm_session='))?.split(';')[0] ?? p.cookie;
    };
  } },
  { name: 'увольнение через процесс', run: async (w) => {
    const p = someone(w, 'junior');
    if (!p || w.with('junior').length < 9) return;
    const [card] = await w.L.sql<Row[]>`select id from rows where base_id = ${w.id['bases.staff']} and data ->> 'st_user' = ${p.id} and deleted_at is null`;
    if (card) await w.act(w.rnd.one(w.with('hr')), 'POST', `/processes/${w.id['processes.dismissal']}/start`, { data: { ds_person: [card.id], ds_reason: 'По своему желанию', ds_last: new Date(w.L.now()).toISOString().slice(0, 10) } });
  } },
  { name: 'забрали роль', run: async (w) => {
    const p = someone(w);
    if (!p) return;
    const roles = [...p.roles].map((r) => w.id[`roles.${r}`]);
    if (went(await A(w, 'PATCH', `/users/${p.id}`, { roleIds: [w.id['roles.junior']] }))) return () => A(w, 'PATCH', `/users/${p.id}`, { roleIds: roles });
  } },
  { name: 'другая команда', run: async (w) => { const p = someone(w); if (p) await A(w, 'PATCH', `/users/${p.id}`, { teamId: w.id[`teams.${w.rnd.one(TEAMS)}`] }); } },
  { name: 'новый тимлид', run: async (w) => { const p = someone(w, 'lead'); if (p?.team) await A(w, 'PATCH', `/teams/${w.id[`teams.${p.team}`]}`, { leadId: p.id }); } },
  { name: 'поле удалили', run: async (w) => {
    const id = w.rnd.one(['ord_contact', 'acc_quality', 'good_price', 'srv_url', 'bk_note', 'ord_amount', 'acc_note']);
    if (went(await A(w, 'DELETE', `/fields/${id}`))) return () => A(w, 'POST', `/fields/${id}/restore`);
  } },
  { name: 'вариант списка переименовали', run: async (w) => {
    const [id, option] = w.rnd.one([['ord_type', 'key'], ['acc_status', 'active'], ['good_status', 'stock'], ['bk_status', 'free']] as const);
    const [f] = await w.L.sql<Row[]>`select config -> 'options' as options from fields where id = ${id}`;
    await A(w, 'PATCH', `/fields/${id}`, { options: f.options.map((o: Row) => (o.id === option ? { ...o, label: `${String(o.label).slice(0, 20)} ${w.step}` } : o)) });
  } },
  { name: 'тип поля', run: async (w) => {
    const [f] = await w.L.sql<Row[]>`select type from fields where id = 'bk_note'`;
    const type = f.type === 'text' ? 'long' : 'text';
    const look = await A(w, 'POST', '/fields/bk_note/convert', { type });
    if (fine(look)) await A(w, 'POST', '/fields/bk_note/convert', { type, apply: true, lost: look.body.lost ?? 0 });
  } },
  { name: 'база в корзине', run: async (w) => {
    const id = w.id[`bases.${w.rnd.one(['partners', 'partners', 'bikes', 'orders'])}`];
    if (went(await A(w, 'DELETE', `/bases/${id}`))) return () => A(w, 'POST', `/bases/${id}/restore`);
  } },
  { name: 'новая версия процесса', run: async (w) => {
    const key = w.rnd.one(LIVE);
    return void (await publish(w, key, (def) => {
      const first = def.steps.find((s: Row) => ['task', 'approval'].includes(s.kind));
      if (first) first.due = { n: 1 + w.rnd.int(5), unit: 'hour' };
      if (w.rnd.odds(0.5)) def.steps = [...def.steps.filter((s: Row) => !String(s.id).startsWith('extra')), ...(def.steps.at(-1)?.kind === 'end' ? [] : [{ id: `extra${w.step}`, kind: 'notify', who: { kind: 'role', roleId: w.id['roles.lead'], team: 'any' }, text: 'Готово' }])];
      return def;
    }));
  } },
  { name: 'шаг, на котором стоят заявки, убрали', run: async (w) => void (await publish(w, 'assignment', (def) => {
    const has = def.steps.some((s: Row) => s.id === 'as_check');
    def.steps = has ? def.steps.filter((s: Row) => s.id !== 'as_check') : [def.steps[0], { id: 'as_check', kind: 'task', who: { kind: 'starter' }, action: 'смотрит результат', form: [], due: { n: 1, unit: 'hour' }, late: 'remind', watchers: [] }, ...def.steps.slice(1)];
    return def;
  })) },
  { name: 'прежняя версия процесса', run: async (w) => {
    const p = await processRow(w, w.rnd.one(LIVE));
    if (!p?.published) return;
    const r = await A(w, 'POST', `/processes/${p.id}/versions/${1 + w.rnd.int(p.published)}/restore`, { rev: p.rev });
    if (fine(r)) await A(w, 'POST', `/processes/${p.id}/publish`, { rev: r.body.rev });
  } },
  { name: 'процесс в архив', run: async (w) => {
    const id = w.id[`processes.${w.rnd.one(LIVE)}`];
    if (went(await A(w, 'POST', `/processes/${id}/archive`))) return () => A(w, 'POST', `/processes/${id}/restore`);
  } },
  { name: 'часовой пояс', run: async (w) => {
    const next = w.rnd.one(['America/New_York', 'Asia/Tokyo', 'Europe/London', 'Europe/Berlin', 'Australia/Sydney', 'Asia/Kolkata']);
    const now = (await w.get(w.admin, '/settings')).body?.workdays;
    if (now && fine(await A(w, 'PUT', '/settings', { workdays: { ...now, timezone: next } }))) {
      for (const n of [-1, 0, 1]) w.shifted.add(new Date(w.L.now() + n * 86_400_000).toISOString().slice(0, 10));
      w.zone(next);
    }
  } },
  { name: 'правила компании', run: async (w) => {
    const [id, value] = w.rnd.one([['ownApprove', w.rnd.odds(0.5)], ['taskGone', w.rnd.one(['lead', 'owner'])], ['rateSince', w.rnd.one(['day', 'month', 'next'])], ['payMinus', 'stop'], ['weekStart', w.rnd.one(['monday', 'sunday'])], ['commissionPaid', w.rnd.odds(0.5)], ['freeTaskTell', 3], ['rowReason', false]] as const);
    await A(w, 'PUT', `/choices/${id}`, { value });
  } },
  { name: 'счёт отключили', run: async (w) => {
    const id = w.id[`accounts.${w.rnd.one(['Резерв', 'Иены', 'Касса', 'Основной'])}`];
    if (went(await A(w, 'POST', `/finance/accounts/${id}/archive`))) return () => A(w, 'POST', `/finance/accounts/${id}/restore`);
  } },
  { name: 'курс', run: (w) => w.act(w.with('findir')[0] ?? w.admin, 'PUT', '/finance/rates', { setId: w.id.rates, code: w.rnd.one(['EUR', 'JPY']), rate: w.rnd.one(['1.05', '1.2', '0.0071']), sure: true }) },
  { name: 'закрыли месяц', run: async (w) => {
    const now = new Date(w.L.now());
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const shut = await w.act(w.with('findir')[0] ?? w.admin, 'POST', `/finance/months/${month}/close`);
    if (fine(shut)) await books(w).catch(() => {});
    if (went(shut)) return () => A(w, 'POST', `/finance/months/${month}/open`, { reason: 'Поправить' });
  } },
  { name: 'права роли', run: async (w) => {
    const grant = (start: boolean) => A(w, 'PUT', '/grants', { roleId: w.id['roles.sales'], object: 'process', objectId: w.id['processes.scoring'], rights: { start, watch: 'own', edit: false } });
    if (went(await grant(false))) return () => grant(true);
  } },
  { name: 'документ настройки', run: async (w) => {
    const n = w.step;
    const doc = { version: 1, parts: { projects: { [`proekt_${n}`]: { name: `Проект ${n}` } }, categories: { [`statya_${n}`]: { name: `Статья ${n}`, kind: 'expense' } }, bases: { bikes: { fields: { [`bk_x${n}`]: { name: `Поле ${n}`, type: 'text' } } } } } };
    const plan = await A(w, 'POST', '/config/plan', { doc });
    const done = fine(plan) ? await w.raw(w.admin, 'POST', '/config/apply', { doc, stamp: plan.body.stamp }) : plan;
    if (!fine(done)) return;
    const undo = Number(done.body.historyId);
    // Откат именно этого документа: всё, что в систему успели внести после него, остаётся. Базу из корзины откат не трогает.
    return async () => {
      const back = await A(w, 'POST', '/config/plan', { undo });
      if (!fine(back)) return back;
      const r = await w.raw(w.admin, 'POST', '/config/apply', { undo, stamp: back.body.stamp });
      if (!fine(r) || r.body.plan.warnings.length) return r;
      const [x] = await w.L.sql<Row[]>`select (select count(*) from projects where name = ${`Проект ${n}`} and archived_at is null) + (select count(*) from categories where name = ${`Статья ${n}`} and archived_at is null) + (select count(*) from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.id = ${`bk_x${n}`} and f.archived_at is null) as n`;
      if (Number(x.n)) w.say(`откат документа ${n} оставил ${x.n} из трёх его частей: ${JSON.stringify(r.body.plan.changes).slice(0, 300)}`);
      return r;
    };
  } },
  { name: 'много правок сразу', run: async (w) => {
    const ids = (await w.L.sql<Row[]>`select id from rows where base_id = ${w.id['bases.accounts']} and deleted_at is null order by no limit 100`).map((r) => r.id);
    await Promise.all([0, 1, 2, 3].map(() => w.raw(w.admin, 'POST', `/bases/${w.id['bases.accounts']}/bulk`, { ids, action: 'edit', data: { acc_quality: w.rnd.one(['high', 'mid', 'low']) } })));
  } },
  { name: 'команда в архиве', run: async (w) => {
    const id = w.id[`teams.${w.rnd.one(['Команда 4', 'Команда 7'])}`];
    if (went(await A(w, 'POST', `/teams/${id}/archive`))) return () => A(w, 'POST', `/teams/${id}/restore`);
  } },
  { name: 'модуль поставили и удалили', run: async (w) => {
    const file = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../examples/modules/rooms/module.json'), 'utf8')) as Row;
    const look = await A(w, 'POST', '/modules/preview', { file });
    if (!fine(look) || look.body.problems?.length || !fine(await w.raw(w.admin, 'POST', '/modules', { file, stamp: look.body.stamp, consent: true }))) return;
    return async () => {
      const left = await w.get(w.admin, `/modules/${file.id}/removal`);
      await A(w, 'DELETE', `/modules/${file.id}`, { bases: w.rnd.odds(0.5) ? (left.body?.stays ?? []).map((x: Row) => x.path) : [] });
    };
  } },
  { name: 'пробная копия и внедрение', heavy: true, run: inCopy },
];

/** Копия живёт своим процессом. Администратор входит в неё, меняет описание роли, выходит, переносит правку в работу и копию удаляет. */
async function inCopy(w: World): Promise<void> {
  const made = await w.raw(w.admin, 'POST', '/copy', { rows: 'none' });
  if (!fine(made)) return;
  const until = performance.now() + 90_000;
  let state = made.body as Row;
  while (state.status === 'making' && performance.now() < until) {
    await sleep(500);
    state = (await w.get(w.admin, '/copy')).body ?? state;
  }
  // Связь оборвали, пока копия создавалась: она отказывает и предлагает попробовать ещё раз.
  if (state.status === 'broken' && !w.L.calm()) return;
  if (state.status !== 'ready') return w.say(`копия не создалась: ${JSON.stringify(state).slice(0, 300)}`);
  const jar = new Map([w.admin.cookie.split('=') as [string, string]]);
  const tab = async (method: string, url: string, body: unknown, inside: boolean) => {
    const r = await w.L.send(method, url, { body, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), headers: { 'x-copy': inside ? '1' : '0' } });
    for (const line of r.cookies) { const [k, v] = line.split(';')[0].split('='); if (v) jar.set(k, v); else jar.delete(k); }
    return r;
  };
  const about = `Описание из копии ${w.step}`;
  const ticket = await tab('POST', '/copy/enter', { userId: null }, false);
  const came = await tab('POST', '/sandbox/enter', ticket.body, true);
  const edit = await tab('PATCH', `/roles/${w.id['roles.tester']}`, { about }, true);
  await tab('POST', '/copy/leave', {}, true);
  if (![ticket, came, edit].every(fine)) { if (w.L.calm()) w.say(`в копию не войти: ${[ticket, came, edit].map((r) => `${r.status} ${JSON.stringify(r.body).slice(0, 150)}`)}`); }
  else {
    const list = await w.get(w.admin, '/copy/changes');
    const path = (list.body?.changes as Row[] | undefined)?.find((c) => String(c.path).startsWith('roles.'))?.path as string | undefined;
    if (path) {
      const body = { take: { [path]: 'all' }, publish: [] };
      const plan = await w.raw(w.admin, 'POST', '/copy/plan', body);
      const put = fine(plan) ? await w.raw(w.admin, 'POST', '/copy/apply', { ...body, stamp: plan.body.stamp }) : plan;
      const now = await w.get(w.admin, `/roles/${w.id['roles.tester']}`);
      if (fine(put) && fine(now) && now.body.about !== about) w.say(`правку из копии внедрили, а в работе «${now.body.about}»`);
    } else if (fine(list)) w.say(`копия не показала правку роли: ${JSON.stringify(list.body).slice(0, 300)}`);
  }
  await w.raw(w.admin, 'DELETE', '/copy');
}
