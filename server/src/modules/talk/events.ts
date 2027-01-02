// Что происходит, когда клиент написал или позвонил: ответ двигает заявку, сообщение запускает процесс, диалог достаётся сотруднику.
import type { Json, RowData } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { inboxScope } from '@crm/shared/rights';
import { startBaseId } from '@crm/shared/tree';
import { hasWord, type AssignRule, type Call } from '@crm/shared/talk';
import { loadUser } from '../../core/access.ts';
import { doorPeople } from '../../core/accounts.ts';
import { config } from '../../config.ts';
import { answeredBy, getChannel, isUnsure, loadInbox, stillWaits, type CardsEvent, type ClientEvent } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { emit, notify, on } from '../../core/events.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { published } from '../engine/defs.ts';
import { nextInTurn, People } from '../engine/people.ts';
import { atomic } from '../engine/run.ts';
import { startAuto } from '../engine/start.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { Values } from '../engine/values.ts';
import { addressCover, namesFor } from '../guard/address.ts';
import { letterValues } from '../mail/boxes.ts';
import { mailOf } from '../mail/meta.ts';
import { numberOpenTo } from '../processes/shut.ts';
import { stepFailed, stepSent, takeReply } from './step.ts';
import { ring } from './unread.ts';



interface Row {
  id: string;
  dialog_id: string;
  request_id: string | null;
  kind: 'text' | 'call';
  text: string;
  call: Call | null;
  created_at: Date;
  channel: string;
  account: string;
  address: string;
  phone: string | null;
  contact_name: string;
  meta: Record<string, Json>;
  /** На сообщение какой заявки это ответ. */
  answer_to: string | null;
}

/** Значения client.* для процесса. */
export async function clientValues(tx: Db, m: Pick<Row, 'id' | 'text' | 'channel' | 'address' | 'contact_name'> & Partial<Pick<Row, 'account' | 'meta' | 'phone'>>): Promise<RowData> {
  const files = await tx<{ file_id: string }[]>`select file_id from client_files where message_id = ${m.id} order by position`;
  const channel = getChannel(m.channel);
  const mail = m.channel === 'mail' ? await letterValues(tx, m.account ?? '', m.meta ?? {}) : {};
  return { text: m.text, name: m.contact_name, channel: channel ? tr(channel.name) : m.channel, address: m.address, ...(m.phone || channel?.address === 'phone' ? { phone: m.phone || m.address } : {}), ...(files.length ? { files: files.map((f) => f.file_id) } : {}), ...mail };
}

/** robot: письмо прислала программа. Его берут только те процессы, где автор это разрешил. */
async function startByClient(tx: Db, m: Row, opened: boolean, robot = false): Promise<void> {
  const list = await tx<{ id: string }[]>`select p.id from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and not p.is_block and v.def -> 'start' ->> 'kind' = any(${m.channel === 'mail' ? ['client', 'mail'] : ['client']}) order by p.created_at`;
  if (!list.length) return;
  const [{ recent }] = await tx<{ recent: number }[]>`select count(*) as recent from requests where dialog_id = ${m.dialog_id} and starter_id is null and created_at > now() - interval '1 hour'`;
  // Чужой робот не должен завести тысячу заявок. А письма магазина или банка приходят с одного адреса, и каждое может быть отдельным заказом.
  const most = robot ? config.limits.robotStarts : config.limits.clientStarts;
  if (recent >= most) return console.error(tr('Диалог {dialog_id}: больше {most} заявок за час, новые не создаются', { dialog_id: m.dialog_id, most }));
  const [d] = await tx<{ row_id: string | null; base_id: string | null; team_id: string | null; person_team: string | null }[]>`select d.row_id, r.base_id, d.team_id, u.team_id as person_team
    from dialogs d left join rows r on r.id = d.row_id and r.deleted_at is null left join users u on u.id = d.assignee_id where d.id = ${m.dialog_id}`;
  for (const { id } of list) {
    const p = await published(tx, id, true);
    if (p?.def.start.kind !== 'client' && p?.def.start.kind !== 'mail') continue;
    const { start } = p.def;
    if (robot && !(start.kind === 'mail' && start.robots)) continue;
    if (start.kind === 'client' && ((start.channels.length && !start.channels.includes(m.channel)) || !hasWord(m.text, start.words))) continue;
    if (start.kind === 'mail') {
      // Ответ на письмо заявки относится к ней, даже если она уже закрыта.
      if (m.answer_to || (start.mailboxId && start.mailboxId !== m.account)) continue;
      const values = new Values({ db: tx, def: p.def, no: null, starterId: null, teamId: null, createdAt: new Date(), rowId: null, data: {}, steps: { '@client': await clientValues(tx, m) }, me: { id: null, teamId: null }, workdays: await loadWorkdays(tx) });
      await values.prepare(start.filter);
      if (!values.test(start.filter, (ref) => values.look(ref))) continue;
    }
    if (start.on === 'first' && !opened) continue;
    // Пока заявка этого процесса открыта, новые сообщения относятся к ней.
    if (start.on === 'any' && (await tx`select 1 from requests where dialog_id = ${m.dialog_id} and process_id = ${id} and status in ('active', 'error') limit 1`).length) continue;
    // Номер открыт не всем: его сообщения процесс видит, только если их видит тот, кто опубликовал эту версию.
    const [by] = await tx<{ published_by: string | null }[]>`select published_by from process_versions where process_id = ${id} and version = ${p.version}`;
    if (!(await numberOpenTo(tx, by.published_by, m.channel, m.account))) continue;
    const team = d.team_id ?? d.person_team;
    const teamId = p.def.teams ? (team && p.def.teams.includes(team) ? team : (p.def.teams[0] ?? null)) : team;
    const run = await startAuto(tx, p, {
      starterId: null, teamId, rowId: startBaseId(p.def) && startBaseId(p.def) === d.base_id ? d.row_id : null, dialogId: m.dialog_id, client: await clientValues(tx, m), how: start.kind === 'mail' ? tr('Заявка создана, потому что пришло письмо') : tr('Заявка создана, потому что написал клиент'),
    });
    if (run) await tx`update client_messages set request_id = ${run.id} where id = ${m.id} and request_id is null`;
  }
}

/** Работает, не в отпуске и имеет право на «Входящие». */
async function answers(tx: Db, people: People, id: string): Promise<boolean> {
  if (!people.here(id)) return false;
  const u = await loadUser(tx, id);
  return !!u && inboxScope(u.access) !== 'none';
}
/** По кругу: тому, кто дольше всех не получал новых диалогов. only: подключение открыто не всем, и отдать диалог можно только этим людям. */
async function nextOf(tx: Db, people: People, roleId: string | null, only: Set<string> | null): Promise<string | null> {
  if (!roleId) return null;
  await tx`select pg_advisory_xact_lock(715351)`;
  const ids: string[] = [];
  for (const p of people.holders(roleId, null)) if ((!only || only.has(p.id)) && (await answers(tx, people, p.id))) ids.push(p.id);
  return nextInTurn(tx, ids, tx`select max(assigned_at) from dialogs where assignee_id = x.id` as unknown as Fragment);
}

/** Заместитель того, кто не ответит: первый по цепочке, кто на месте и видит эту переписку. */
async function standIn(tx: Db, people: People, id: string, only: Set<string> | null): Promise<string | null> {
  const seen = new Set([id]);
  for (let next = people.list.get(id)?.substituteId; next && !seen.has(next); next = people.list.get(next)?.substituteId) {
    if ((!only || only.has(next)) && (await answers(tx, people, next))) return next;
    seen.add(next);
  }
  return null;
}
const loadPeople = async (tx: Db) => People.load(tx, zoned(new Date(), (await loadWorkdays(tx)).timezone).date);

async function assign(tx: Db, m: Pick<Row, 'channel' | 'text'>, dialog: { id: string; assignee_id: string | null; team_id: string | null; row_id: string | null }, only: Set<string> | null, known?: People): Promise<string | null> {
  const people = known ?? (await loadPeople(tx));
  if (dialog.assignee_id && (await answers(tx, people, dialog.assignee_id))) return dialog.assignee_id;
  const { assign: how } = await loadInbox(tx);
  let userId = dialog.assignee_id ? await standIn(tx, people, dialog.assignee_id, only) : null;
  let teamId = dialog.team_id;
  if (!userId && how.mode === 'round') userId = await nextOf(tx, people, how.roleId, only);
  if (!userId && how.mode === 'rules') {
    const fits = (r: AssignRule) => (!r.channels.length || r.channels.includes(m.channel)) && hasWord(m.text, r.words);
    for (const { to } of how.rules.filter(fits)) {
      if (to.kind === 'team') teamId = to.teamId;
      if (to.kind === 'role') userId = await nextOf(tx, people, to.roleId, only);
      if (to.kind === 'owner') {
        const [r] = dialog.row_id ? await tx<{ owner_id: string | null }[]>`select owner_id from rows where id = ${dialog.row_id}` : [];
        if (r?.owner_id && (!only || only.has(r.owner_id)) && (await answers(tx, people, r.owner_id))) userId = r.owner_id;
      }
      // Правило подошло, но отдать некому (у клиента нет ответственного): смотрим следующее.
      if (userId || to.kind === 'team') break;
    }
  }
  await tx`update dialogs set assignee_id = ${userId}, team_id = ${teamId}, assigned_at = ${userId ? tx`clock_timestamp()` : null} where id = ${dialog.id}`;
  return userId;
}

/** Кому открыт диалог, который никто не взял. Администраторов тревожим, только когда больше некому: иначе о клиенте не узнал бы никто. */
async function pool(tx: Db, teamId: string | null, only: Set<string> | null = null): Promise<string[]> {
  const { date } = zoned(new Date(), (await loadWorkdays(tx)).timezone);
  const list = await tx<{ id: string }[]>`with recursive inside as (select id from teams where id = ${teamId} union select t.id from teams t join inside i on t.parent_id = i.id)
    select distinct u.id from users u join user_roles ur on ur.user_id = u.id join grants g on g.role_id = ur.role_id and g.object = 'inbox'
    where u.status = 'active' and not coalesce(u.away_from <= ${date} and coalesce(u.away_until, 'infinity') >= ${date}, false) and (${teamId}::uuid is null or u.team_id in (select id from inside))`;
  const ids = list.map((u) => u.id).filter((id) => !only || only.has(id));
  if (ids.length) return ids;
  return (await tx<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person'`).map((u) => u.id);
}
const doorOf = (tx: Db, m: Pick<Row, 'channel' | 'account'>) => doorPeople(tx, m.channel, m.account);
/** Кому сказать о диалоге, который никто не ведёт. Если людей много, они и так смотрят в список. */
async function crowd(tx: Db, teamId: string | null, only: Set<string> | null): Promise<string[]> {
  const ids = await pool(tx, teamId, only);
  const few = await choiceOf(tx, 'freeTaskTell');
  return few === null || ids.length <= few ? ids : [];
}
/** Последнее, что написал клиент: по нему выбирают, кому отдать диалог. */
async function lastOf(tx: Db, dialogId: string): Promise<Pick<Row, 'channel' | 'account' | 'text'>> {
  const [m] = await tx<Pick<Row, 'channel' | 'account' | 'text'>[]>`select c.channel, c.account, coalesce(m.text, '') as text from contacts c left join client_messages m on m.contact_id = c.id and m.incoming where c.dialog_id = ${dialogId} order by m.at desc nulls last limit 1`;
  return m ?? { channel: '', account: '', text: '' };
}
/** Диалог отдали команде: кому в ней о нём сказать. */
export const teamCrowd = async (tx: Db, dialogId: string, teamId: string): Promise<string[]> => crowd(tx, teamId, await doorOf(tx, await lastOf(tx, dialogId)));

interface Left {
  id: string;
  no: number;
  name: string;
  assignee_id: string;
  team_id: string | null;
  row_id: string | null;
  waiting_since: Date | null;
}
/** Диалоги того, кто на них больше не ответит. Каждый достаётся тому же, кому достался бы новый, и люди узнают о клиентах, которые ждут. waiting: только о них и речь. */
export async function releaseDialogs(tx: Db, userId: string, waiting = false): Promise<void> {
  const list = await tx<Left[]>`select id, no, name, assignee_id, team_id, row_id, waiting_since from dialogs
    where assignee_id = ${userId} and status = 'open' ${waiting ? tx`and waiting_since is not null` : tx``} order by waiting_since nulls last, id for update`;
  if (!list.length) return;
  const people = await loadPeople(tx);
  const nameFor = async (id: string, d: Left) => (await addressCover(tx, (await loadUser(tx, id)) ?? undefined)).dialog(d);
  const [taken, free] = [new Map<string, Left[]>(), new Map<string, Left[]>()];
  const put = (to: typeof taken, id: string, d: Left) => void to.set(id, [...(to.get(id) ?? []), d]);
  for (const d of list) {
    const last = await lastOf(tx, d.id);
    const only = await doorOf(tx, last);
    const next = await assign(tx, last, d, only, people);
    await emit(tx, 'push', { userIds: 'all', topic: `inbox:${d.id}` });
    if (next) put(taken, next, d);
    if (next || !d.waiting_since) continue;
    const [{ team_id }] = await tx<{ team_id: string | null }[]>`select team_id from dialogs where id = ${d.id}`;
    for (const id of await crowd(tx, team_id, only)) put(free, id, d);
  }
  const link = (own: Left[]) => (own.length === 1 ? `/inbox/${own[0].id}` : '/inbox');
  for (const [id, own] of taken) await notify(tx, [id], own.length === 1 ? phrase('Диалог с клиентом теперь ведёте вы: {name}', { name: await nameFor(id, own[0]) }) : phrase('Диалоги с клиентами теперь ведёте вы: {n}. Ждут ответа: {waiting}', { n: own.length, waiting: own.filter((d) => d.waiting_since).length }), link(own), 'client');
  for (const [id, own] of free) await notify(tx, [id], own.length === 1 ? phrase('Клиент ждёт ответа, а диалог никто не ведёт: {name}', { name: await nameFor(id, own[0]) }) : phrase('Клиенты ждут ответа, а их диалоги никто не ведёт: {n}', { n: own.length }), link(own), 'client');
}

const plans = new WeakMap<Sql, number>();
/** Клиент ждёт, а тот, кто ведёт диалог, ушёл в отпуск или лишился «Входящих»: раз в минуту такие диалоги получают другого человека. */
export async function dialogTick(sql: Sql): Promise<void> {
  if ((plans.get(sql) ?? 0) > Date.now()) return;
  plans.set(sql, Date.now() + 60_000);
  const { date } = zoned(new Date(), (await loadWorkdays(sql)).timezone);
  const gone = await sql<{ id: string }[]>`select distinct u.id from dialogs d join users u on u.id = d.assignee_id where d.status = 'open' and d.waiting_since is not null
    and (u.status <> 'active' or coalesce(u.away_from <= ${date} and coalesce(u.away_until, 'infinity') >= ${date}, false)
      or not exists (select 1 from user_roles ur join roles r on r.id = ur.role_id left join grants g on g.role_id = r.id and g.object = 'inbox' where ur.user_id = u.id and (r.is_admin or coalesce(g.rights ->> 'scope', 'none') <> 'none')))`;
  for (const { id } of gone) await atomic(sql, (tx) => releaseDialogs(tx, id, true));
}

/** Заявка сообщения ведёт переписку с другим человеком: это ответ на письмо, которое она написала кому-то ещё. */
const isAside = async (tx: Db, m: Row): Promise<boolean> =>
  !!m.answer_to && (await tx`select 1 from requests where id = ${m.answer_to} and dialog_id is distinct from ${m.dialog_id}
    and not exists (select 1 from timers where request_id = ${m.answer_to} and kind = 'reply' and done_at is null and payload ->> 'dialogId' = ${m.dialog_id})`).length > 0;

on('client_message', async (tx, e: ClientEvent) => {
  const load = async () => (await tx<Row[]>`select m.id, m.dialog_id, m.request_id, m.kind, m.text, m.call, m.created_at, m.meta, c.channel, c.account, c.address, c.phone, c.name as contact_name, (select q.request_id from client_messages q where q.id = m.reply_to and not q.incoming) as answer_to
    from client_messages m join contacts c on c.id = m.contact_id where m.id = ${e.messageId}`)[0];
  const m = await load();
  if (!m) return;
  // Сначала заявка, потом диалог: в таком же порядке их блокирует шаг «Сообщение клиенту».
  if (m.kind === 'text' && !e.auto) {
    const files = await tx<{ file_id: string }[]>`select file_id from client_files where message_id = ${m.id} order by position`;
    if (!(await isAside(tx, m)) && !(await takeReply(tx, m, files.map((f) => f.file_id)))) await startByClient(tx, m, e.opened);
  } else if (m.kind === 'text' && mailOf(m.meta).writer === 'robot') await startByClient(tx, m, e.opened, true);
  const [dialog] = await tx`select * from dialogs where id = ${m.dialog_id} for update`;
  const only = await doorOf(tx, m);
  const assignee = e.opened || dialog.assignee_id ? await assign(tx, m, dialog as never, only) : null;
  const ringing = m.kind === 'call' && m.call?.state === 'ringing';
  if (ringing) {
    // Карточка клиента всплывает у того, кому звонят, а если телефония этого не знает, у ответственного.
    const ids = m.call!.userIds.length ? m.call!.userIds : assignee ? [assignee] : await pool(tx, dialog.team_id);
    await emit(tx, 'push', { userIds: ids, topic: `call:${m.id}` });
  } else if (!e.auto && (m.kind === 'text' || m.call?.missed)) {
    const link = `/inbox/${m.dialog_id}`;
    const ids = assignee ? [assignee] : await crowd(tx, dialog.team_id, only);
    const told = await tx<{ user_id: string }[]>`select distinct user_id from notifications where user_id = any(${ids}::uuid[]) and link = ${link} and kind = 'client' and read_at is null`;
    await ring(tx, ids, m.id);
    const fresh = ids.filter((id) => !told.some((t) => t.user_id === id));
    for (const [name, to] of await namesFor(tx, fresh, dialog as unknown as { name: string; no: number })) await notify(tx, to, phrase(m.call?.unsure ? 'Звонок, который мог остаться без ответа: {name}' : m.kind === 'call' ? 'Пропущенный звонок: {name}' : 'Написал клиент: {name}', { name }), link, 'client');
  }
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
});

/** Сервис сказал, что два адреса принадлежат одному человеку, а карточки у них разные. Какая верная, решает тот, кто с клиентом работает. */
on('client_cards', async (tx, e: CardsEvent) => {
  const [d] = await tx`select id, no, name, assignee_id, team_id from dialogs where id = ${e.dialogId}`;
  const cards = await tx<{ no: number }[]>`select no from rows where id = any(${e.rowIds}::uuid[]) and deleted_at is null order by id = ${e.rowIds[0]} desc`;
  if (!d || cards.length < 2) return;
  const people = await loadPeople(tx);
  const to = people.here(d.assignee_id) ? [d.assignee_id] : await pool(tx, d.team_id, await doorOf(tx, await lastOf(tx, d.id)));
  for (const [name, ids] of await namesFor(tx, to.filter((id): id is string => !!id), d as unknown as { name: string; no: number })) {
    await notify(tx, ids, phrase('{name}: это один клиент, а карточек у него две, № {a} и № {b}. В диалоге осталась первая. Проверьте и, если обе об одном человеке, объедините их в базе клиентов', { name, a: cards[0].no, b: cards[1].no }), `/inbox/${d.id}`, 'client');
  }
});

/** Сообщение ушло, а заявка ждала, чем это закончится. */
on('client_sent', async (tx, e: { messageId: string }) => {
  const [m] = await tx<{ id: string; request_id: string | null; step_id: string | null }[]>`select id, request_id, step_id from client_messages where id = ${e.messageId}`;
  if (m?.request_id && m.step_id) await stepSent(tx, m as { id: string; request_id: string; step_id: string });
});

/** Сообщение считали неотправленным, а оно дошло: клиент ответ получил. */
on('client_revived', async (tx, e: { messageId: string }) => {
  await answeredBy(tx, e.messageId);
  const [m] = await tx<{ dialog_id: string }[]>`select dialog_id from client_messages where id = ${e.messageId} and status <> 'failed'`;
  if (m) await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
});

on('client_failed', async (tx, e: { messageId: string }) => {
  const [m] = await tx`select m.*, d.no, d.name, d.assignee_id, d.team_id, c.channel, c.account from client_messages m join dialogs d on d.id = m.dialog_id join contacts c on c.id = m.contact_id where m.id = ${e.messageId}`;
  if (m?.status !== 'failed') return;
  if (m.step_id && m.request_id && !m.user_id) await stepFailed(tx, m as never, m.id);
  // Клиент ответа не получил: диалог снова в «Без ответа».
  if (await stillWaits(tx, m.dialog_id)) await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
  // Рассылку без автора никто не ждёт. А если автора ответа уже нет, узнаёт тот, кто ведёт диалог, или все, кому он открыт.
  if (!m.user_id && !m.assignee_id) return;
  const people = await loadPeople(tx);
  const to = [m.user_id, m.assignee_id].find((id) => people.here(id));
  for (const id of to ? [to] : await pool(tx, m.team_id, await doorOf(tx, m as never))) {
    const user = await loadUser(tx, id);
    // Ответ мог уйти из заявки, а «Входящие» сотруднику закрыты: ведём туда, где он сможет повторить.
    if (user) await notify(tx, [user.id], phrase(isUnsure(m as never) ? 'Неизвестно, дошло ли сообщение: {name}. {error}' : 'Сообщение клиенту не дошло: {name}. {error}', { name: (await addressCover(tx, user)).dialog(m as unknown as { name: string; no: number }), error: m.why ?? m.error }), inboxScope(user.access) !== 'none' || !m.request_id ? `/inbox/${m.dialog_id}` : `/requests/${m.request_id}?tab=client`, 'error');
  }
});
