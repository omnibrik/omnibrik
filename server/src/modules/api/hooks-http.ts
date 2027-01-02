// Настройка веб-хуков и журнал отправок.
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import type { Filter } from '@crm/shared/fields';
import { same } from '@crm/shared/config/doc';
import { HOOK_EVENT_IDS, hookAbout, type DeliveryView, type HookEvent, type HookView } from '@crm/shared/operations';
import { baseGrant, can, inboxScope, isAdmin, processGrant } from '@crm/shared/rights';
import type { ProcessDef } from '@crm/shared/process';
import { requestFields } from '@crm/shared/tree';
import { read } from '../../core/read.ts';
import { need, type SessionUser } from '../../core/access.ts';
import { opensTo, type Door } from '../../core/accounts.ts';
import { config } from '../../config.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { inside } from '../../core/inside.ts';
import { openSecret, readable, sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { filterSchema, openBase, rowsWhere } from '../bases/common.ts';
import { needNoSecretValue } from '../bases/secrets.ts';
import { network } from '../engine/http.ts';
import { shutNumbers } from '../processes/shut.ts';
import { newSecret, oldSecrets, type HookRow } from './hooks.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const body = z.object({
  name: z.string().trim().min(1, 'Напишите название').max(100, 'Слишком длинное название'), url: z.string().trim().min(1, 'Укажите адрес').max(2000), events: z.array(z.enum(HOOK_EVENT_IDS)).min(1, 'Выберите хотя бы одно событие'),
  bases: z.array(uuid).max(500).nullable().default(null), processes: z.array(uuid).max(500).nullable().default(null), filter: filterSchema.nullable().default(null), details: z.boolean().default(false), fields: z.array(z.string().max(60)).max(200).default([]), personal: z.boolean().default(false), active: z.boolean().default(true),
});
type Body = z.output<typeof body>;

/** Внутренний адрес отклоняется сразу, а не при первой отправке. Перед каждой отправкой он проверяется ещё раз. */
async function checkUrl(raw: string): Promise<void> {
  const wrong = (text: string) => bad(text, { url: text });
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw wrong(tr('Это не похоже на адрес. Пример: https://example.com/hooks'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw wrong(tr('Адрес должен начинаться с https://'));
  if (url.username || url.password) throw wrong(tr('Логин и пароль в адресе не поддерживаются'));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Документ настройки применяется в общей транзакции: ждать в ней ответа сети нельзя. Имя проверит сама отправка. А в пробной копии сети нет совсем.
  if (config.sandbox || (inside()?.tx && !isIP(host))) return;
  const found = isIP(host) ? [{ address: host }] : await network.resolve(host).catch(() => []);
  if (!found.length) throw wrong(tr('Такого адреса нет в интернете. Проверьте имя сайта'));
  if (found.some((x) => network.isInternal(x.address))) throw wrong(tr('Адрес ведёт во внутреннюю сеть, отправлять туда нельзя'));
}
const about = (events: HookEvent[], what: ReturnType<typeof hookAbout>) => events.some((e) => hookAbout(e) === what);

/** Ящики, закрытые от этого человека. */
const shutBoxes = async (db: Db, u: SessionUser): Promise<{ name: string }[]> => (await db<(Door & { name: string })[]>`select name, role_ids, team_ids from mailboxes where archived_at is null order by name`).filter((x) => !opensTo(x, u.access));
/**
 * Получатель видит все события выбранных баз и процессов, поэтому настроить их может тот, кому они и так открыты целиком.
 * going: сообщения и раньше уходили туда же. Тогда о закрытых ящиках не спрашиваем: при старом веб-хуке этой проверки не было, и он должен работать дальше.
 */
async function checkSight(db: Db, u: SessionUser, b: Pick<Body, 'events' | 'bases' | 'processes' | 'filter' | 'fields' | 'personal' | 'details'>, going = false): Promise<void> {
  if (about(b.events, 'base')) {
    const list = await db<{ id: string; name: string }[]>`select id, name from bases where archived_at is null ${b.bases ? db`and id = any(${b.bases}::uuid[])` : db``}`;
    if (b.bases && list.length < new Set(b.bases).size) throw missing(tr('Одной из выбранных баз больше нет'));
    if (!b.bases && !isAdmin(u.access)) throw forbidden(tr('События всех баз может выбрать только администратор. Выберите отдельные базы'));
    const closed = list.find((x) => baseGrant(u.access, x.id).view !== 'all');
    if (closed) throw forbidden(tr('В базе «{name}» вам открыты не все строки, поэтому её события отправлять нельзя', { name: closed.name }));
  }
  if (about(b.events, 'process')) {
    const list = await db<{ id: string; name: string; kind_id: string }[]>`select id, name, kind_id from processes where archived_at is null ${b.processes ? db`and id = any(${b.processes}::uuid[])` : db``}`;
    if (b.processes && list.length < new Set(b.processes).size) throw missing(tr('Одного из выбранных процессов больше нет'));
    if (!b.processes && !isAdmin(u.access)) throw forbidden(tr('События всех процессов может выбрать только администратор. Выберите отдельные процессы'));
    const closed = list.find((x) => processGrant(u.access, x.id, x.kind_id).watch !== 'all');
    if (closed) throw forbidden(tr('В процессе «{name}» вам открыты не все заявки, поэтому его события отправлять нельзя', { name: closed.name }));
  }
  if (about(b.events, 'inbox')) {
    if (inboxScope(u.access) !== 'all') throw forbidden(tr('Чтобы отправлять события о сообщениях, вам нужен доступ ко всей переписке'));
    const [number] = await shutNumbers(db, u.access);
    if (number) throw forbidden(tr('Подключение «{name}» вам не открыто, поэтому события о сообщениях отправлять нельзя. Попросите администратора настроить этот веб-хук', { name: number.name }));
    const [box] = going ? [] : await shutBoxes(db, u);
    if (box) throw forbidden(tr('Ящик «{name}» вам не открыт, поэтому события о сообщениях отправлять нельзя. Попросите администратора настроить этот веб-хук', { name: box.name }));
  }
  if (about(b.events, 'people') && !can(u.access, 'users')) throw forbidden(tr('Чтобы отправлять события о людях, вам нужно право управлять сотрудниками'));
  if (b.personal && !can(u.access, 'personal')) throw forbidden(tr('Личные поля вам не открыты, поэтому отправлять их нельзя'));
  if (!b.filter && !b.fields.length) return;
  const base = about(b.events, 'base') && b.bases?.length === 1 ? await openBase(db, u, b.bases[0], 'view') : null;
  if (b.filter) {
    if (!base) throw bad(tr('Условие работает, когда выбрана одна база'), { filter: tr('Выберите одну базу') });
    rowsWhere(db, u, base, { filter: b.filter as Filter });
    needNoSecretValue(base.base.fields, b.filter as Filter);
  }
  if (!b.fields.length) return;
  // Процесс из документа настройки сначала черновик: поля берём из него.
  const [process] = about(b.events, 'process') && b.processes?.length === 1 ? await db<{ def: ProcessDef }[]>`select coalesce(v.def, p.draft) as def from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.id = ${b.processes[0]}` : [];
  if (!base && !process) throw bad(tr('Поля можно выбрать, когда выбрана одна база или один процесс'), { fields: tr('Выберите одну базу или один процесс') });
  const open = [...(base?.fields ?? []), ...(process ? requestFields(process.def) : [])];
  const strange = b.fields.filter((id) => !open.some((f) => f.id === id));
  if (strange.length) throw bad(tr('Одного из выбранных полей больше нет, либо оно вам не открыто'), { fields: tr('Выберите поля заново') });
  if (!b.personal && open.some((f) => f.personal && b.fields.includes(f.id))) throw bad(tr('Среди выбранных полей есть личные. Отметьте отдельно, что их можно отправлять'), { personal: tr('Нужна отдельная отметка') });
}

interface Sent { event: HookEvent; base?: string | null; process?: string | null }
/** Что есть в теле, когда подробностей и полей нет: id, ссылка и вид события. */
const BARE = ['id', 'base', 'process', 'request', 'dialog', 'task', 'status', 'url', 'by'];
/** Открыто ли человеку то, что уже ушло. Базу и процесс берём из самой отправки: у веб-хука их с тех пор могли поменять. */
async function sentSight(db: Db, u: SessionUser): Promise<(x: Sent) => boolean> {
  if (isAdmin(u.access)) return () => true;
  const kinds = new Map((await db<{ id: string; kind_id: string }[]>`select id, kind_id from processes`).map((p) => [p.id, p.kind_id]));
  const talk = inboxScope(u.access) === 'all' && !(await shutNumbers(db, u.access)).length && !(await shutBoxes(db, u)).length;
  const sees = { base: (x: Sent) => !!x.base && baseGrant(u.access, x.base).view === 'all', process: (x: Sent) => !!x.process && kinds.has(x.process) && processGrant(u.access, x.process, kinds.get(x.process)!).watch === 'all', inbox: () => talk, people: () => can(u.access, 'users') };
  return (x) => sees[hookAbout(x.event)](x);
}
const settingsOf = (h: HookRow): Body => ({ name: h.name, url: h.url, events: h.events, bases: h.base_ids, processes: h.process_ids, filter: h.filter as Body['filter'], details: h.details, fields: h.fields, personal: h.personal, active: h.active });

export default async function hooks(app: FastifyInstance) {
  const { sql } = app;
  const load = async (db: Db, id: string, lock = false): Promise<HookRow> => {
    const [h] = await db<HookRow[]>`select * from webhooks where id = ${id} and archived_at is null ${lock ? db`for update` : db``}`;
    if (!h) throw missing(tr('Такого веб-хука нет'));
    return h;
  };
  const columns = (tx: Db, b: Body) => ({
    name: b.name, url: b.url, events: [...new Set(b.events)], base_ids: about(b.events, 'base') ? b.bases : null, process_ids: about(b.events, 'process') ? b.processes : null, filter: b.filter?.items.length ? tx.json(b.filter as never) : null, details: b.details, fields: b.fields, personal: b.personal, active: b.active,
  });
  const clean = (b: Body): Body => ({ ...b, filter: b.filter?.items.length ? b.filter : null });

  app.get('/webhooks', async (req): Promise<HookView[]> => {
    need(req, 'settings');
    const list = await sql<(HookRow & { waiting: number; failed: number })[]>`select h.*, (select count(*) from webhook_deliveries where hook_id = h.id and state in ('waiting', 'sending')) as waiting,
        (select count(*) from webhook_deliveries where hook_id = h.id and state = 'failed' and created_at > now() - interval '7 days') as failed from webhooks h where archived_at is null order by lower(name), created_at`;
    return list.map((h) => ({
      ...settingsOf(h), filter: h.filter, id: h.id, stopped: h.stopped, oldSecretUntil: h.old_secret && h.old_until && h.old_until > new Date() ? h.old_until.toISOString() : null, createdBy: h.created_by, createdAt: h.created_at.toISOString(), lastOkAt: h.last_ok_at?.toISOString() ?? null, waiting: h.waiting, failed: h.failed,
    }));
  });
  /** Секрет для проверки подписи показывается один раз. */
  app.post('/webhooks', async (req) => {
    const u = need(req, 'settings');
    const b = clean(read(body, req.body));
    await checkUrl(b.url);
    const secret = newSecret();
    return sql.begin(async (tx) => {
      await checkSight(tx, u, b);
      const [h] = await tx<{ id: string }[]>`insert into webhooks ${tx({ ...columns(tx, b), secret: sealSecret(secret), created_by: u.id })} returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'webhook', entityId: h.id, title: b.name, data: { events: b.events, details: b.details, fields: b.fields, personal: b.personal } });
      return { id: h.id, secret };
    });
  });
  app.patch('/webhooks/:id', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const old = settingsOf(await load(sql, id));
    const sent = req.body && typeof req.body === 'object' ? (req.body as object) : {};
    const b = clean(read(body, { ...old, ...sent }));
    if (b.url !== old.url) await checkUrl(b.url);
    await sql.begin(async (tx) => {
      const h = await load(tx, id, true);
      const was = settingsOf(h);
      const going = b.url === was.url && b.details === was.details && same([...new Set(b.events)].toSorted(), was.events.toSorted());
      // Выключить чужой веб-хук может любой, у кого открыты настройки. Всё остальное требует доступа к данным, которые он отправляет.
      if (b.active || !same({ ...b, active: was.active }, was)) await checkSight(tx, u, b, going);
      // Всё, что лежит в очереди и в журнале, можно отправить ещё раз, и уйдёт оно уже на новый адрес.
      if (b.url !== was.url) {
        const gone = await tx<Sent[]>`select distinct event, body::jsonb #>> '{data,base}' as base, body::jsonb #>> '{data,process}' as process from webhook_deliveries where hook_id = ${id} and event <> 'test' and (body::jsonb -> 'data') - ${BARE}::text[] <> '{}'`;
        if (gone.length && !gone.every(await sentSight(tx, u))) throw forbidden(tr('Через этот веб-хук уже уходили данные, которые вам не открыты, поэтому сменить ему адрес нельзя. Попросите администратора или добавьте свой веб-хук'));
      }
      const on = b.active && !h.active;
      await tx`update webhooks set ${tx(columns(tx, b))}, stopped = ${b.active ? null : h.stopped}, fails = ${on ? 0 : h.fails}, failing_since = ${on ? null : h.failing_since}, rest_until = ${on || b.url !== h.url ? null : h.rest_until},
        created_by = ${going ? h.created_by : u.id} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'webhook', entityId: id, title: b.name, data: { events: b.events, details: b.details, fields: b.fields, personal: b.personal, active: b.active } });
    });
    return { ok: true };
  });
  const archive = (gone: boolean) => async (req: Parameters<typeof need>[0]) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      const [h] = await tx<{ name: string }[]>`update webhooks set archived_at = ${gone ? new Date() : null} where id = ${id} and (archived_at is null) = ${gone} returning name`;
      if (!h) throw missing(tr('Такого веб-хука нет'));
      await audit(tx, { userId: u.id, action: gone ? 'delete' : 'restore', entity: 'webhook', entityId: id, title: h.name });
    });
    return { ok: true };
  };
  app.delete('/webhooks/:id', archive(true));
  app.post('/webhooks/:id/restore', archive(false));

  /** Старый секрет ещё сутки подходит вместе с новым: получатель успеет поменять его без потерь. Секрет сменили дважды подряд: подходят оба прежних, а не только последний. */
  app.post('/webhooks/:id/secret', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const secret = newSecret();
    return sql.begin(async (tx) => {
      const h = await load(tx, id, true);
      await checkSight(tx, u, settingsOf(h), true);
      // Прежний прочитать нечем: файл secret.key на сервере сменился. Тогда новый секрет действует сразу.
      const old = (readable(h.secret) ? [openSecret(h.secret), ...oldSecrets(h)].slice(0, 3) : [secret]).join(' ');
      const [x] = await tx<{ old_until: Date }[]>`update webhooks set old_secret = ${sealSecret(old)}, old_until = now() + interval '1 day', secret = ${sealSecret(secret)} where id = ${id} returning old_until`;
      await audit(tx, { userId: u.id, action: 'rotate', entity: 'webhook', entityId: id, title: h.name });
      return { secret, oldUntil: x.old_until.toISOString() };
    });
  });
  app.post('/webhooks/:id/test', async (req) => {
    need(req, 'settings');
    const h = await load(sql, read(one, req.params).id);
    if (!h.active) throw conflict(tr('Веб-хук выключен. Сначала включите его'));
    await sql`update webhooks set rest_until = null where id = ${h.id}`;
    const [d] = await sql<{ id: string }[]>`insert into webhook_deliveries (hook_id, event, body) values (${h.id}, 'test', ${JSON.stringify({ type: 'test', timestamp: new Date().toISOString(), data: { id: h.id, text: tr('Проверка связи') } })}) returning id`;
    return { id: d.id };
  });

  /** Получатель долго не отвечал: всё, что к нему не дошло, уходит ещё раз в том порядке, в каком случилось. */
  app.post('/webhooks/:id/retry', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      const h = await load(tx, id, true);
      if (!h.active) throw conflict(tr('Веб-хук выключен. Сначала включите его'));
      const { count } = await tx`update webhook_deliveries set state = 'waiting', attempts = 0, next_at = created_at, error = null where hook_id = ${id} and state = 'failed'`;
      if (!count) return { count };
      await tx`update webhooks set rest_until = null where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'retry', entity: 'webhook', entityId: id, title: h.name, data: { count } });
      return { count };
    });
  });

  // ——— Журнал ———

  app.get('/webhooks/deliveries', async (req): Promise<{ items: DeliveryView[]; more: boolean }> => {
    const u = need(req, 'settings');
    const q = read(z.object({ hook: uuid.optional(), state: z.enum(['waiting', 'ok', 'failed']).optional(), before: uuid.optional() }), req.query);
    const list = await sql`select d.*, h.active from webhook_deliveries d join webhooks h on h.id = d.hook_id where h.archived_at is null ${q.hook ? sql`and d.hook_id = ${q.hook}` : sql``}
      ${q.state === 'waiting' ? sql`and d.state in ('waiting', 'sending')` : q.state ? sql`and d.state = ${q.state}` : sql``} ${q.before ? sql`and d.id < ${q.before}` : sql``} order by d.id desc limit 51`;
    // В теле могут быть значения из баз и слова клиентов: их видит только тот, кому открыто и то, что веб-хук отправляет сейчас, и то, что в этой отправке.
    const open = new Map<string, boolean>();
    for (const id of new Set(list.map((d) => d.hook_id as string))) {
      const [h] = await sql<HookRow[]>`select * from webhooks where id = ${id}`;
      open.set(id, await checkSight(sql, u, settingsOf(h)).then(() => true, (e) => { if (e instanceof AppError) return false; throw e; }));
    }
    const sees = await sentSight(sql, u);
    const shown = (d: (typeof list)[number]): boolean => {
      const { data } = JSON.parse(d.body) as { data: Record<string, string> };
      return d.event === 'test' || Object.keys(data).every((k) => BARE.includes(k)) || (open.get(d.hook_id)! && sees({ event: d.event, base: data.base, process: data.process }));
    };
    return {
      more: list.length > 50,
      items: list.slice(0, 50).map((d) => ({
        id: d.id, hookId: d.hook_id, event: d.event, state: d.state === 'sending' ? 'waiting' : d.state, attempts: d.attempts, createdAt: d.created_at.toISOString(), nextAt: d.state === 'waiting' && d.active ? d.next_at.toISOString() : null, sentAt: d.sent_at?.toISOString() ?? null, status: d.status, error: d.error, body: shown(d) ? d.body : '',
      })),
    };
  });
  /** Повтор уходит с тем же webhook-id: получатель, который уже обработал событие, его пропустит. */
  app.post('/webhooks/deliveries/:id/retry', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [d] = await tx`select d.hook_id, h.active, h.name from webhook_deliveries d join webhooks h on h.id = d.hook_id and h.archived_at is null where d.id = ${id} for update of d`;
      if (!d) throw missing(tr('Такой отправки нет'));
      if (!d.active) throw conflict(tr('Веб-хук выключен. Сначала включите его'));
      const again = await tx`update webhook_deliveries set state = 'waiting', attempts = 0, next_at = now(), error = null where id = ${id} and state <> 'sending' returning 1`;
      if (!again.length) throw conflict(tr('Отправка уже идёт'));
      await tx`update webhooks set rest_until = null where id = ${d.hook_id}`;
      await audit(tx, { userId: u.id, action: 'retry', entity: 'webhook', entityId: d.hook_id, title: d.name, data: { delivery: id } });
      return { ok: true };
    });
  });
}
