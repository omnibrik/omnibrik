// Страница «Каналы»: подключения компании, кому они открыты и как через них пишут. Почта и бот Телеграма настраиваются на своих страницах.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import { MESSENGERS } from '@crm/shared/messengers';
import type { AccountAsk, AccountView, ChannelsPage, MessengerView } from '@crm/shared/talk';
import { config } from '../../config.ts';
import { need } from '../../core/access.ts';
import { accountsChanged, findAccount, freeName, inboxReaders, loadAccount, lostKeys, pauseAccount, pausedText, resumeAccount, secretsOf, wakeQueue, type Account } from '../../core/accounts.ts';
import { allChannels, channelView, ChannelError, getChannel, offLimits, type Channel } from '../../core/channels.ts';
import { hiddenWay, showsOfficial } from '../../core/channel-rules.ts';
import { bad, conflict, faultOf, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import { sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { isFilled } from './dialogs.ts';
import './accounts-config.ts';
import './accounts-ops.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const body = z.object({
  name: z.string().trim().min(1, 'Напишите название').max(80),
  data: z.record(z.string().max(60), z.string().trim().max(2000)).default({}),
  /** Пустая строка стирает ключ. Чего здесь нет, остаётся как было. */
  secrets: z.record(z.string().max(60), z.string().trim().max(10_000)).default({}),
  roleIds: z.array(uuid).max(100).default([]), teamIds: z.array(uuid).max(100).default([]),
  first: z.boolean().default(false), firstDaily: z.number().int().min(1).max(1000).default(20), robots: z.boolean().default(false), perMinute: z.number().int().min(1).max(1000).default(20), reads: z.enum(['answer', 'open']).default('answer'),
});
type Body = z.infer<typeof body>;
const COLUMNS = { name: 'name', roleIds: 'role_ids', teamIds: 'team_ids', first: 'first', firstDaily: 'first_daily', robots: 'robots', perMinute: 'per_minute', reads: 'reads' } as const;

const needOfficial = (channel: Channel | undefined): void => {
  const shut = offLimits(channel);
  if (shut !== null) throw bad(shut);
};

/** Новое подключение способом, который компания решила не показывать: через страницу его не начать, а программа и ИИ-агент узнают, что и где поменять. */
async function needShown(db: Db, channel: string): Promise<void> {
  const no = await hiddenWay(db, channel);
  if (no !== null) throw bad(no);
}

async function checkOwners(db: Db, roleIds: string[], teamIds: string[]): Promise<void> {
  const [{ roles, teams }] = await db<{ roles: number; teams: number }[]>`select (select count(*) from roles where id = any(${roleIds}::uuid[])) as roles, (select count(*) from teams where id = any(${teamIds}::uuid[]) and archived_at is null) as teams`;
  if (roles < new Set(roleIds).size) throw bad('Одной из ролей больше нет', { roleIds: 'Выберите роли заново' });
  if (teams < new Set(teamIds).size) throw bad('Одной из команд больше нет', { teamIds: 'Выберите команды заново' });
}
/** Канал модуля («автор.модуль:канал») может появиться позже своих правил: так бывает при переносе настройки и в пробной копии. */
const awaited = (channel: string): boolean => /^[^:]+\.[^:]+:[^:]+$/.test(channel);
/** Только те сведения, которые просит канал. Пустое обязательное поле подскажет, что вписать. */
function fieldsOf(channel: Channel | undefined, given: Record<string, string>, secret: boolean): Record<string, string> {
  const fields = (channel?.connect?.fields ?? []).filter((f) => !!f.secret === secret);
  const extra = Object.keys(given).find((k) => !fields.some((f) => f.id === k));
  if (extra !== undefined) throw bad(tr('Поля «{n}» у этого канала нет', { n: extra }));
  const empty = secret ? undefined : fields.find((f) => f.required && !given[f.id]);
  if (empty) throw bad(tr('Заполните поле «{name}»', { name: tr(empty.name) }), { [empty.id]: tr('Заполните поле') });
  const odd = fields.find((f) => f.pattern && given[f.id] && !new RegExp(`^(?:${f.pattern})$`).test(given[f.id]));
  if (odd) throw bad(`${tr(odd.name)}: ${tr(odd.wrong ?? 'Это значение не подходит')}`, { [odd.id]: tr(odd.wrong ?? 'Это значение не подходит') });
  return Object.fromEntries(fields.filter((f) => given[f.id]).map((f) => [f.id, given[f.id]]));
}
const seal = (secrets: Record<string, string>) => (Object.keys(secrets).length ? sealSecret(JSON.stringify(secrets)) : null);
const taken = async (tx: Db, name: string, except: string | null) => {
  if ((await tx`select 1 from channel_accounts where archived_at is null and lower(name) = lower(${name}) and id is distinct from ${except}`).length) throw bad('Подключение с таким названием уже есть', { name: 'Напишите другое' });
};

/** Один и тот же номер в двух подключениях: сообщения достались бы только одному. */
async function sole(tx: Db, channel: Channel | undefined, data: Record<string, string>, except: string | null): Promise<void> {
  const field = channel?.connect?.unique;
  if (!field || !data[field]) return;
  const [other] = await tx<{ name: string }[]>`select name from channel_accounts where archived_at is null and channel = ${channel.id} and data ->> ${field} = ${data[field]} and id is distinct from ${except}`;
  if (other) throw bad(tr('Это уже подключено: «{name}»', { name: other.name }), { [field]: tr('Уже подключено') });
}
/** Этот номер или аккаунт уже подключали, а потом отключили: вернётся прежняя запись, и клиенты останутся в своих диалогах. */
async function before(tx: Db, channel: Channel | undefined, data: Record<string, string>): Promise<Account | null> {
  const { unique, same } = channel?.connect ?? {};
  const id = same ? await same(tx, data) : unique && data[unique] ? (await tx<{ id: string }[]>`select id from channel_accounts where archived_at is not null and channel = ${channel!.id} and data ->> ${unique} = ${data[unique]} order by archived_at desc limit 1`)[0]?.id : null;
  return id ? ((await tx<Account[]>`select * from channel_accounts where id = ${id} and archived_at is not null for update`)[0] ?? null) : null;
}
/** Все способы всех мессенджеров. То, что настраивают на другой странице, сразу говорит, работает ли. */
async function messengers(db: Db): Promise<MessengerView[]> {
  const out: MessengerView[] = [];
  for (const m of MESSENGERS) {
    const ways: MessengerView['ways'] = [];
    for (const w of m.ways) {
      const c = w.channel ? getChannel(w.channel) : undefined;
      ways.push({
        id: w.id, name: tr(w.name), official: w.official, channel: c ? c.id : null, page: c?.page ?? null, status: c?.state ? await c.state(db) : null, obstacle: c?.connect?.obstacle?.() ?? null,
        state: (config.messengers === 'off' && !c?.page) || (config.messengers === 'official' && !w.official) ? 'off' : c ? 'ready' : 'soon', lines: w.lines.map((x) => tr(x)), ...(c && (await hiddenWay(db, c.id)) !== null ? { hidden: true } : {}),
      });
    }
    out.push({ id: m.id, name: tr(m.name), icon: m.icon, ways });
  }
  return out;
}
async function page(db: Db): Promise<ChannelsPage> {
  const waiting = new Map((await db<{ channel: string; account: string; n: number }[]>`select c.channel, c.account, count(*) as n from client_messages m join contacts c on c.id = m.contact_id where m.status = 'queued' group by 1, 2`).map((x) => [JSON.stringify([x.channel, x.account]), x.n]));
  const rows = await db<Account[]>`select * from channel_accounts order by created_at`;
  const show = (a: Account): AccountView => ({
    id: a.id, channel: a.channel, account: a.account, name: a.name, data: a.data, secrets: Object.keys(secretsOf(a)), roleIds: a.role_ids, teamIds: a.team_ids, first: a.first, firstDaily: a.first_daily, robots: a.robots, perMinute: a.per_minute, reads: a.reads,
    ...(lostKeys(a) ? { status: 'error', error: tr('Сохранённые ключи не прочитать: на сервере другой файл secret.key. Впишите ключи заново'), errorAt: null } : { status: a.status, error: a.error === null ? null : told(a.why ?? { text: a.error }), errorAt: a.error === null ? null : a.error_at }), checkedAt: a.checked_at?.toISOString() ?? null, paused: pausedText(a), waiting: waiting.get(JSON.stringify([a.channel, a.account])) ?? 0, facts: [],
  });
  const accounts: AccountView[] = [];
  for (const a of rows) {
    const c = a.archived_at ? undefined : getChannel(a.channel);
    if (c) accounts.push({ ...show(a), facts: (await c.connect?.facts?.(db, a)) ?? [] });
  }
  // Канал «по одному» принёс модуль, и подключает номера он сам. Чтобы через него писать первыми, администратор задаёт правила здесь.
  for (const c of allChannels().filter((x) => x.oneByOne && !x.connect)) {
    const known = (await db<{ account: string }[]>`select distinct account from contacts where channel = ${c.id} order by account`).map((x) => x.account);
    for (const account of known.length ? known : ['']) if (!rows.some((a) => a.channel === c.id && a.account === account)) accounts.push({ ...EMPTY, channel: c.id, account, name: [tr(c.name), account].filter(Boolean).join(', '), waiting: waiting.get(JSON.stringify([c.id, account])) ?? 0 });
  }
  const channels: ChannelsPage['channels'] = [];
  const asks: AccountAsk[] = [];
  for (const c of allChannels()) {
    const options = (await c.connect?.options?.(db)) ?? {};
    const fields = (c.connect?.fields ?? []).map(({ wrong: _wrong, pattern: _pattern, ...f }) => ({ ...f, name: tr(f.name), ...(f.hint ? { hint: tr(f.hint) } : {}), ...(options[f.id] ? { options: options[f.id] } : {}) }));
    channels.push({ ...channelView(c), fields, guide: c.connect?.guide?.() ?? [], connects: !!c.connect, checks: !!c.connect?.check, obstacle: c.connect?.obstacle?.() ?? null, page: c.page ?? null });
    // Подтвердить такую просьбу всё равно нельзя. Покажут способ, покажутся и просьбы: сами они никуда не деваются.
    if (c.connect?.asks && (await hiddenWay(db, c.id)) === null) asks.push(...(await c.connect.asks(db)));
  }
  const gone: Account[] = [];
  for (const a of rows) if (a.archived_at && getChannel(a.channel) && !(await getChannel(a.channel)!.connect?.blank?.(db, a))) gone.push(a);
  gone.sort((a, b) => b.archived_at!.getTime() - a.archived_at!.getTime());
  return { messengers: await messengers(db), official: await showsOfficial(db), channels, accounts, readers: await inboxReaders(db), gone: gone.map((a) => ({ id: a.id, channel: a.channel, name: a.name, at: a.archived_at!.toISOString() })), asks };
}
const EMPTY: AccountView = { id: null, channel: '', account: '', name: '', data: {}, secrets: [], roleIds: [], teamIds: [], first: false, firstDaily: 20, robots: false, perMinute: 20, reads: 'answer', status: 'ok', error: null, errorAt: null, checkedAt: null, paused: null, waiting: 0, facts: [] };

export default async function accounts(app: FastifyInstance) {
  const { sql } = app;
  const fresh = { config: { fresh: true } };

  app.get('/channels', async (req): Promise<ChannelsPage> => {
    need(req, 'settings');
    return page(sql);
  });
  /** account: только у канала модуля, где номера ведёт он сам. */
  app.post('/channels/accounts', fresh, async (req) => {
    const u = need(req, 'settings');
    const b = read(body.extend({ channel: z.string().min(1).max(200), account: z.string().trim().max(200).default('') }), req.body);
    const channel = getChannel(b.channel);
    if (!channel && !awaited(b.channel)) throw missing(tr('Канала «{name}» нет. Сначала его нужно подключить', { name: b.channel }));
    if (channel && !channel.connect && !channel.oneByOne) throw bad(tr('Канал «{name}» подключают на другой странице', { name: tr(channel.name) }));
    if (channel?.connect && b.account) throw bad('Номер подключения система выдаёт сама');
    needOfficial(channel);
    await needShown(sql, b.channel);
    const data = fieldsOf(channel, b.data, false);
    const secret = seal(fieldsOf(channel, b.secrets, true));
    return atomic(sql, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('channel_accounts', 1010))`;
      await checkOwners(tx, b.roleIds, b.teamIds);
      await taken(tx, b.name, null);
      await sole(tx, channel, data, null);
      const old = channel?.connect ? await before(tx, channel, data) : await findAccount(tx, b.channel, b.account);
      if (old && !old.archived_at) throw conflict('Правила для этого подключения уже есть. Обновите страницу');
      if (old) {
        // Прежняя переписка могла быть открыта не всем. Пустой выбор её сам не открывает: это делают отдельно, глядя на подключение.
        const door = b.roleIds.length + b.teamIds.length ? { role_ids: b.roleIds, team_ids: b.teamIds } : {};
        await tx`update channel_accounts set ${tx({ name: b.name, data: tx.json(data), secret, ...door, first: b.first, first_daily: b.firstDaily, robots: b.robots, per_minute: b.perMinute, reads: b.reads, status: channel?.connect ? 'new' : 'ok', error: null, checked_at: null, archived_at: null })} where id = ${old.id}`;
        if (channel) await channel.connect?.changed?.(tx, { ...old, data }, old.data, true);
        await audit(tx, { userId: u.id, action: 'restore', entity: 'channel', entityId: old.id, title: b.name });
        await accountsChanged(tx);
        return { id: old.id };
      }
      const [{ id }] = await tx<{ id: string }[]>`insert into channel_accounts ${tx({ channel: b.channel, account: channel?.connect ? randomUUID() : b.account, name: b.name, data: tx.json(data), secret, role_ids: b.roleIds, team_ids: b.teamIds, first: b.first, first_daily: b.firstDaily, robots: b.robots, per_minute: b.perMinute, reads: b.reads, status: channel?.connect ? 'new' : 'ok', created_by: u.id })} returning id`;
      // Своё подключение называется своим же номером: по нему его находят и письма, и права.
      if (channel?.connect) await tx`update channel_accounts set account = id::text where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'channel', entityId: id, title: b.name });
      await accountsChanged(tx);
      return { id };
    });
  });
  app.patch('/channels/accounts/:id', fresh, async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const b = read(body.partial(), req.body);
    // Значения по умолчанию относятся только к новому подключению.
    const given = <K extends keyof Body>(key: K) => (Object.hasOwn((req.body ?? {}) as object, key) ? b[key] : undefined);
    await atomic(sql, async (tx) => {
      const old = await loadAccount(tx, id, true);
      const channel = getChannel(old.channel);
      if (!channel && !awaited(old.channel)) throw missing(tr('Канала «{name}» нет. Сначала его нужно подключить', { name: old.channel }));
      if (given('roleIds') || given('teamIds')) await checkOwners(tx, given('roleIds') ?? [], given('teamIds') ?? []);
      if (b.name && b.name !== old.name) await taken(tx, b.name, id);
      // Канал обновился и часть полей больше не просит: прежние значения таких полей пропускаем, а не ругаем за них человека.
      const asks = (k: string, secret: boolean) => !!channel?.connect?.fields.some((f) => !!f.secret === secret && f.id === k);
      const data = given('data') ? fieldsOf(channel, Object.fromEntries(Object.entries(b.data!).filter(([k, v]) => asks(k, false) || old.data[k] !== v)), false) : old.data;
      if (given('data')) await sole(tx, channel, data, id);
      const keys = given('secrets') ?? {};
      // Сохранённый ключ нельзя отправить на чужой сервер, просто сменив адрес.
      const moved = (channel?.connect?.fields ?? []).some((f) => f.server && (data[f.id] ?? '') !== (old.data[f.id] ?? ''));
      const known = Object.fromEntries(Object.entries(secretsOf(old)).filter(([k]) => asks(k, true)));
      const kept = Object.keys(known).filter((k) => !Object.hasOwn(keys, k));
      if (moved && kept.length) throw bad('Адрес сервера другой. Впишите ключи заново', Object.fromEntries(kept.map((k) => [k, tr('Нужен ключ для нового сервера')])));
      const secrets = Object.keys(keys).length ? fieldsOf(channel, { ...known, ...keys }, true) : null;
      const other = !!secrets || JSON.stringify(data) !== JSON.stringify(old.data);
      const changed = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter((k) => given(k) !== undefined);
      await tx`update channel_accounts set ${tx({ ...Object.fromEntries(changed.map((k) => [COLUMNS[k], b[k]])), data: tx.json(data), ...(secrets ? { secret: seal(secrets) } : {}), ...(other ? { status: 'new', error: null, checked_at: null } : {}) } as unknown as Record<string, never>)} where id = ${id}`;
      if (other) await channel?.connect?.changed?.(tx, { ...old, data }, old.data, !!secrets);
      if (other) await wakeQueue(tx, old);
      await audit(tx, { userId: u.id, action: 'change', entity: 'channel', entityId: id, title: b.name ?? old.name, data: { fields: [...changed, ...(given('data') ? ['data'] : []), ...(secrets ? ['newKey'] : [])] } });
      await accountsChanged(tx);
    });
    return { ok: true };
  });
  /** Переписка остаётся, а писать и принимать через это подключение больше нельзя. */
  app.delete('/channels/accounts/:id', fresh, async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const old = await loadAccount(sql, id);
    // Сервис забывает нас, если успеет: сбой на его стороне отключению не мешает.
    if (!config.sandbox) await getChannel(old.channel)?.connect?.off?.(sql, old).catch((e: unknown) => console.error(tr('Канал {channel}:', { channel: old.channel }), faultOf(e)));
    await atomic(sql, async (tx) => {
      const a = await loadAccount(tx, id, true);
      // Ключи отключённого подключения не храним.
      await tx`update channel_accounts set archived_at = now(), secret = null, status = 'new', error = null, checked_at = null, paused_at = null, paused_why = null where id = ${id}`;
      await wakeQueue(tx, a);
      await audit(tx, { userId: u.id, action: 'archive', entity: 'channel', entityId: id, title: a.name });
      await accountsChanged(tx);
    });
    return { ok: true };
  });
  app.post('/channels/accounts/:id/restore', fresh, async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('channel_accounts', 1010))`;
      const [a] = await tx<Account[]>`select * from channel_accounts where id = ${id} and archived_at is not null for update`;
      if (!a) throw missing('Такого отключённого подключения нет');
      needOfficial(getChannel(a.channel));
      const name = await freeName(tx, a.name);
      await sole(tx, getChannel(a.channel), a.data, id);
      await tx`update channel_accounts set archived_at = null, name = ${name}, status = ${getChannel(a.channel)?.connect ? 'new' : 'ok'} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'channel', entityId: id, title: name });
      await accountsChanged(tx);
    });
    return { ok: true };
  });
  /** Связь с сервисом: ответ сразу показывает человеку, что не так. at: поле или шаг инструкции, где это исправить, если оно известно. */
  app.post('/channels/accounts/:id/check', async (req): Promise<{ ok: boolean; text: string; at?: string }> => {
    need(req, 'settings');
    const a = await loadAccount(sql, read(one, req.params).id);
    const channel = getChannel(a.channel);
    if (!channel?.connect?.check) throw bad('У этого канала проверять нечего');
    if (config.sandbox) return { ok: true, text: tr('В пробной копии связь не проверяется: наружу она ничего не отправляет') };
    if (!isFilled(channel, a)) return { ok: false, text: tr('Сначала впишите ключи') };
    let error: string | null = null;
    let at: string | null = null;
    let why: Phrase | null = null;
    try {
      await channel.connect.check(sql, a);
    } catch (e) {
      if (!(e instanceof ChannelError)) console.error(tr('Канал {channel}:', { channel: a.channel }), faultOf(e));
      error = e instanceof ChannelError ? e.message : tr('Нет связи с каналом');
      [at, why] = e instanceof ChannelError ? [e.at, e.phrase] : [null, null];
    }
    await sql.begin(async (tx) => {
      await tx`update channel_accounts set status = ${error === null ? 'ok' : 'error'}, error = ${error}, why = ${why && tx.json(why as never)}, error_at = ${at}, checked_at = now() where id = ${a.id} and archived_at is null`;
      if (error === null) await wakeQueue(tx, a);
      await accountsChanged(tx);
    });
    return { ok: error === null, text: error ?? tr('Работает'), ...(at ? { at } : {}) };
  });
  /** Аккаунт просится сам: его владелец начал подключение у сервиса. Свой он или чужой, знает только человек. */
  const ask = z.object({ channel: z.string().min(1).max(200), id: z.string().min(1).max(200) });
  app.post('/channels/asks/:channel/:id/accept', fresh, async (req): Promise<{ id: string }> => {
    const u = need(req, 'settings');
    const q = read(ask, req.params);
    const { accept } = getChannel(q.channel)?.connect ?? {};
    if (!accept) throw missing('Эта просьба о подключении больше не ждёт ответа');
    await needShown(sql, q.channel);
    return atomic(sql, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('channel_accounts', 1010))`;
      const id = await accept(tx, q.id, { userId: u.id });
      const a = await loadAccount(tx, id);
      await audit(tx, { userId: u.id, action: 'create', entity: 'channel', entityId: id, title: a.name });
      await accountsChanged(tx);
      return { id };
    });
  });
  app.post('/channels/asks/:channel/:id/refuse', async (req) => {
    const u = need(req, 'settings');
    const q = read(ask, req.params);
    const { refuse, asks } = getChannel(q.channel)?.connect ?? {};
    if (!refuse) throw missing('Эта просьба о подключении больше не ждёт ответа');
    await atomic(sql, async (tx) => {
      const was = (await asks?.(tx))?.find((x) => x.id === q.id);
      await refuse(tx, q.id);
      await audit(tx, { userId: u.id, action: 'decline', entity: 'channel', title: was?.name ?? '' });
      await accountsChanged(tx);
    });
    return { ok: true };
  });
  app.post('/channels/accounts/:id/pause', async (req) => {
    const u = need(req, 'settings');
    await atomic(sql, async (tx) => {
      const a = await loadAccount(tx, read(one, req.params).id, true);
      if (a.paused_at) return;
      await pauseAccount(tx, a, phrase('Отправку остановил администратор'), false);
      await audit(tx, { userId: u.id, action: 'disable', entity: 'channel', entityId: a.id, title: a.name });
    });
    return { ok: true };
  });
  app.post('/channels/accounts/:id/resume', async (req) => {
    const u = need(req, 'settings');
    await atomic(sql, async (tx) => {
      const a = await loadAccount(tx, read(one, req.params).id, true);
      if (!a.paused_at) return;
      await resumeAccount(tx, a);
      await audit(tx, { userId: u.id, action: 'enable', entity: 'channel', entityId: a.id, title: a.name });
    });
    return { ok: true };
  });
}
