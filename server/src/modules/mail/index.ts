// Почта: ящики, приём и отправка писем, рассылки и отписка, письма системы. Файлы миграций: 92x.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { isLang, phrase, tr } from '@crm/shared/i18n';
import { MAIL_TLS, oneAddress, oneLine, type LetterView, type MailCheck, type MailPage, type MailSender, type MailSettings, type MailTls, type MyMail, type OptOut } from '@crm/shared/mail';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { can } from '@crm/shared/rights';
import { me, need } from '../../core/access.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit, everySecond } from '../../core/events.ts';
import { sendSystemMail } from '../../core/mailer.ts';
import { read } from '../../core/read.ts';
import { sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { loadBrand } from '../brand.ts';
import { atomic } from '../engine/run.ts';
import { listBoxes, loadBox, loadMail, sendersFor, type Mailbox } from './boxes.ts';
import { checkBox } from './check.ts';
import './config-part.ts';
import { letterPage, letterView, policy } from './letters.ts';
import { needServer } from './net.ts';
import './operations.ts';
import { byToken, offByBox, optIn, optOut, pageUrl, personOf } from './optout.ts';
import { closeRead, dropLink, mailTick } from './read.ts';
import { openChannel } from './send.ts';
import { myMail, systemIdle, systemMailTick } from './system.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const server = z.object({ host: z.string().trim().min(1, 'Напишите адрес сервера').max(253), port: z.number('Напишите порт').int().min(1).max(65_535), tls: z.enum(Object.keys(MAIL_TLS) as [MailTls, ...MailTls[]]) });
const address = z.string().max(320).transform((x, ctx) => oneAddress(x) ?? (ctx.addIssue({ code: 'custom', message: 'Напишите один адрес, например info@example.com' }), z.NEVER));
const box = z.object({
  name: z.string().trim().min(1, 'Напишите название').max(80), address, sender: z.string().max(100).transform((x) => oneLine(x, 100)).default(''),
  /** Пустой: такой же, как адрес. */
  login: z.string().trim().max(320).default(''), password: z.string().max(500).nullish(), smtp: server, imap: server.nullable(),
  checker: z.string().trim().toLowerCase().max(200).regex(/^([a-z0-9.-]*)$/, 'Нужно имя сервера, например mx.example.com').default(''),
  roleIds: z.array(uuid).max(100).default([]), teamIds: z.array(uuid).max(100).default([]), hourly: z.number().int().min(1).max(10_000).default(50),
});
const token = z.object({ token: z.string().regex(/^[\w-]{43}$/, 'Ссылка неверная') });
/** Google показывает пароль приложения с пробелами, а принимает без них. */
const password = (raw: string, host: string) => (host.endsWith('gmail.com') ? raw.replace(/\s+/g, '') : raw.trim());

async function saveSettings(db: Db, next: MailSettings): Promise<void> {
  await db`insert into settings (key, value) values ('mail', ${db.json(next as never)}) on conflict (key) do update set value = excluded.value`;
}
async function checkOwners(db: Db, b: { roleIds: string[]; teamIds: string[] }): Promise<void> {
  const [{ roles, teams }] = await db<{ roles: number; teams: number }[]>`select (select count(*) from roles where id = any(${b.roleIds}::uuid[])) as roles, (select count(*) from teams where id = any(${b.teamIds}::uuid[]) and archived_at is null) as teams`;
  if (roles < new Set(b.roleIds).size) throw bad('Одной из ролей больше нет', { roleIds: 'Выберите роли заново' });
  if (teams < new Set(b.teamIds).size) throw bad('Одной из команд больше нет', { teamIds: 'Выберите команды заново' });
}

export default async function mail(app: FastifyInstance) {
  const { sql } = app;
  openChannel(sql);
  everySecond(mailTick);
  everySecond(systemMailTick);
  app.addHook('onClose', async () => {
    await closeRead();
    await systemIdle();
  });

  // ——— Ящики ———

  app.get('/mail/boxes', async (req): Promise<MailPage> => {
    need(req, 'settings');
    const [{ off }] = await sql<{ off: number }[]>`select count(*) as off from mail_people p where off_at is not null or exists (select 1 from mail_box_offs o where o.address = p.address)`;
    return { boxes: await listBoxes(sql), settings: await loadMail(sql), optedOut: off };
  });
  app.get('/mail/senders', async (req): Promise<MailSender[]> => {
    const u = me(req);
    const all = can(u.access, 'settings');
    return (await sendersFor(sql, u.access)).filter((b) => all || b.mine).map(({ mine: _mine, ...b }) => b);
  });
  app.post('/mail/boxes', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const b = read(box, req.body);
    const smtp = needServer(b.smtp, 'smtp');
    const imap = b.imap && needServer(b.imap, 'imap');
    return atomic(sql, async (tx) => {
      await checkOwners(tx, b);
      if ((await tx`select 1 from mailboxes where address = ${b.address} and archived_at is null`).length) throw conflict('Ящик с таким адресом уже подключён');
      const [{ id }] = await tx<{ id: string }[]>`insert into mailboxes ${tx({
        name: b.name, address: b.address, sender: b.sender, login: b.login || b.address, secret: b.password ? sealSecret(password(b.password, smtp.host)) : null, smtp: tx.json(smtp as never), imap: imap && tx.json(imap as never), checker: b.checker,
        role_ids: b.roleIds, team_ids: b.teamIds, hourly: b.hourly, created_by: u.id,
      })} returning id`;
      const settings = await loadMail(tx);
      // Первый ящик пишет и от имени системы: иначе коды входа и уведомления не работали бы, а причину пришлось бы искать.
      if (!settings.systemBoxId || !(await tx`select 1 from mailboxes where id = ${settings.systemBoxId} and archived_at is null`).length) await saveSettings(tx, { ...settings, systemBoxId: id });
      await audit(tx, { userId: u.id, action: 'create', entity: 'mailbox', entityId: id, title: b.address });
      return { id };
    });
  });
  app.patch('/mail/boxes/:id', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const b = read(box.partial(), req.body);
    // Значения по умолчанию относятся только к новому ящику.
    const given = <K extends keyof typeof b>(key: K) => (Object.hasOwn((req.body ?? {}) as object, key) ? b[key] : undefined);
    await atomic(sql, async (tx) => {
      const old = await loadBox(tx, id, true);
      const smtp = b.smtp ? needServer(b.smtp, 'smtp') : old.smtp;
      const imap = b.imap === undefined ? old.imap : b.imap && needServer(b.imap, 'imap');
      const fresh = given('password');
      const known = [old.smtp.host, old.imap?.host];
      // Сохранённый пароль нельзя отправить на чужой сервер, просто сменив адрес.
      if (old.secret && fresh == null && (!known.includes(smtp.host) || (imap && !known.includes(imap.host)))) throw bad('Почтовый сервер другой. Впишите пароль заново', { password: 'Нужен пароль для нового сервера' });
      const roleIds = given('roleIds') ?? old.role_ids;
      const teamIds = given('teamIds') ?? old.team_ids;
      if (given('roleIds') || given('teamIds')) await checkOwners(tx, { roleIds: given('roleIds') ?? [], teamIds: given('teamIds') ?? [] });
      const at = b.address ?? old.address;
      if (at !== old.address && (await tx`select 1 from mailboxes where address = ${at} and archived_at is null and id <> ${id}`).length) throw conflict('Ящик с таким адресом уже подключён');
      const login = given('login') === undefined ? old.login : b.login || at;
      const moved = login !== old.login || JSON.stringify(imap) !== JSON.stringify(old.imap);
      await tx`update mailboxes set ${tx({
        name: b.name ?? old.name, address: at, sender: given('sender') ?? old.sender, login, secret: fresh == null ? old.secret : fresh ? sealSecret(password(fresh, smtp.host)) : null, smtp: tx.json(smtp as never), imap: imap && tx.json(imap as never),
        checker: given('checker') ?? old.checker, role_ids: roleIds, team_ids: teamIds, hourly: given('hourly') ?? old.hourly, fails: 0, next_read_at: new Date(), ...(fresh != null || moved ? { status: 'new', error: null } : {}),
        // Другой ящик на сервере: номера писем прежнего ничего не значат, и старая почта в работу не идёт.
        ...(login !== old.login || imap?.host !== old.imap?.host ? { last_uid: null, uid_validity: null } : {}),
      })} where id = ${id}`;
      const changed = (['name', 'address', 'sender', 'login', 'smtp', 'imap', 'checker', 'roleIds', 'teamIds', 'hourly'] as const).filter((k) => given(k) !== undefined);
      await audit(tx, { userId: u.id, action: 'change', entity: 'mailbox', entityId: id, title: at, data: { fields: fresh == null ? changed : [...changed, 'password'] } });
    });
    dropLink(id);
    return { ok: true };
  });
  app.delete('/mail/boxes/:id', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const b = await loadBox(tx, id, true);
      const used = await tx<{ name: string }[]>`select p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and v.def::text like ${`%${id}%`} order by p.name limit 5`;
      if (used.length) throw conflict(tr('Ящик занят в процессах: {names}. Сначала выберите там другой', { names: used.map((p) => p.name).join(', ') }));
      // Пароль отключённого ящика не храним.
      await tx`update mailboxes set archived_at = now(), secret = null, lease = null, lease_until = null, status = 'new', error = null where id = ${id}`;
      const settings = await loadMail(tx);
      if (settings.systemBoxId === id) await saveSettings(tx, { ...settings, systemBoxId: null });
      await audit(tx, { userId: u.id, action: 'archive', entity: 'mailbox', entityId: id, title: b.address });
    });
    dropLink(id);
    return { ok: true };
  });
  app.post('/mail/boxes/:id/restore', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const [b] = await tx<Mailbox[]>`select * from mailboxes where id = ${id} and archived_at is not null for update`;
      if (!b) throw missing('Такого отключённого ящика нет');
      if ((await tx`select 1 from mailboxes where archived_at is null and (address = ${b.address} or lower(name) = lower(${b.name}))`).length) throw conflict('Ящик с таким адресом или названием уже подключён');
      await tx`update mailboxes set archived_at = null, last_uid = null, uid_validity = null, fails = 0, next_read_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'mailbox', entityId: id, title: b.address });
    });
    return { ok: true };
  });
  app.post('/mail/boxes/:id/check', async (req): Promise<MailCheck> => {
    need(req, 'settings');
    return checkBox(sql, await loadBox(sql, read(one, req.params).id));
  });
  app.put('/mail/settings', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ systemBoxId: uuid.nullable(), details: z.boolean() }), req.body);
    await atomic(sql, async (tx) => {
      const title = b.systemBoxId ? (await loadBox(tx, b.systemBoxId)).address : '';
      await saveSettings(tx, b);
      await audit(tx, { userId: u.id, action: 'change', entity: 'mail_settings', title, data: b });
    });
    return { ok: true };
  });

  // ——— Мои уведомления ———

  app.get('/mail/mine', async (req): Promise<MyMail> => myMail(sql, me(req).id));
  app.put('/mail/mine', async (req) => {
    const u = me(req);
    const { kinds } = read(z.object({ kinds: z.array(z.enum(Object.keys(NOTICES) as [NoticeKind, ...NoticeKind[]])).max(100) }), req.body);
    const now = await myMail(sql, u.id);
    if (kinds.length && !now.address) throw bad('Сначала подтвердите свою почту');
    await sql`insert into mail_notices (user_id, kinds) values (${u.id}, ${[...new Set(kinds)]}) on conflict (user_id) do update set kinds = excluded.kinds`;
    return { ok: true };
  });

  /** Приглашение новому сотруднику. Временного пароля в письме нет: почта хранит его годами, а адрес могли записать с ошибкой. */
  app.post('/mail/invite', async (req) => {
    const u = need(req, 'users');
    const b = read(z.object({ login: z.string().trim().min(1).max(100), address }), req.body);
    const [who] = await sql<{ id: string; name: string; lang: string | null }[]>`select id, name, lang from users where login = ${b.login} and status = 'active' and must_change_password`;
    if (!who) throw bad('Этот сотрудник уже вошёл, приглашение не нужно');
    const { name } = await loadBrand(sql);
    await sendSystemMail(sql, { address: b.address, lang: isLang(who.lang) ? who.lang : null }, {
      subject: phrase('Вас пригласили в «{name}»', { name }), text: [phrase('Здравствуйте! Для вас открыли вход в «{name}».', { name }), phrase('Ваш логин: {login}', { login: b.login }), phrase('Временный пароль вам передадут отдельно. При первом входе система попросит придумать свой.')],
      link: { name: phrase('Открыть'), url: '/' },
    });
    await audit(sql, { userId: u.id, action: 'invite', entity: 'user', entityId: who.id, title: who.name });
    return { ok: true };
  });

  // ——— Письмо целиком ———

  app.get('/mail/letters/:id', async (req): Promise<LetterView> => letterView(sql, me(req), read(one, req.params).id));
  app.get('/mail/letters/:id/body', async (req, reply) => {
    const u = me(req);
    const images = read(z.object({ images: z.literal('1').optional() }), req.query).images === '1';
    const html = await letterPage(sql, u, read(one, req.params).id, images);
    return reply.header('content-type', 'text/html; charset=utf-8').header('content-security-policy', policy(images)).header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer')
      .header('x-dns-prefetch-control', 'off').header('cross-origin-resource-policy', 'same-origin').header('cache-control', 'private, no-store').send(html);
  });

  // ——— Отписавшиеся ———

  app.get('/mail/optouts', async (req): Promise<{ items: OptOut[]; more: boolean }> => {
    need(req, 'settings');
    const q = read(z.object({ search: z.string().trim().max(200).default(''), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    // Пока отписка действует для всех ящиков, называть отдельные незачем.
    const own = await offByBox(sql);
    const list = await sql<{ address: string; at: Date; how: OptOut['how']; boxes: string[] | null }[]>`
      select p.address, coalesce(p.off_at, o.at) as at, coalesce(p.how, o.how) as how, case when p.off_at is null and ${own} then o.boxes end as boxes
      from mail_people p left join lateral (select max(x.off_at) as at, (array_agg(x.how order by x.off_at desc))[1] as how, array_agg(b.address order by b.address) as boxes
        from mail_box_offs x join mailboxes b on b.id = x.mailbox_id where x.address = p.address) o on true
      where (p.off_at is not null or o.at is not null) and p.address ilike ${`%${q.search.replace(/[\\%_]/g, '\\$&')}%`} order by at desc, p.address limit 51 offset ${q.offset}`;
    return { items: list.slice(0, 50).map((x) => ({ address: x.address, at: x.at.toISOString(), how: x.how, boxes: x.boxes })), more: list.length > 50 };
  });
  app.post('/mail/optouts', async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ address }), req.body);
    await atomic(sql, async (tx) => {
      const p = await personOf(tx, b.address);
      await optOut(tx, p.token, 'hand');
      await audit(tx, { userId: u.id, action: 'create', entity: 'mail_optout', title: b.address });
    });
    return { ok: true };
  });
  /** Вернуть можно, только если человек сам об этом попросил. Кто вернул, остаётся в журнале. */
  app.post('/mail/optouts/back', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ address }), req.body);
    await atomic(sql, async (tx) => {
      if (!(await optIn(tx, { address: b.address }))) throw missing('Этого адреса нет среди отписавшихся');
      await audit(tx, { userId: u.id, action: 'delete', entity: 'mail_optout', title: b.address });
    });
    return { ok: true };
  });

  // ——— Ссылка «Отписаться»: без входа, ключом служит случайный номер из письма ———

  const open = { config: { public: true } };
  const quiet = (reply: FastifyReply) => reply.header('referrer-policy', 'no-referrer').header('cache-control', 'no-store');
  /** Простой переход никого не отписывает: ссылки в письмах заранее открывают антивирусы. */
  /** Какой ящик назван в ссылке. Непонятное не мешает: отписка тогда от всех. */
  const boxIn = (query: unknown): string | undefined => z.object({ b: z.guid() }).safeParse(query).data?.b;
  app.get('/mail/unsubscribe/:token', open, async (req, reply) => quiet(reply).redirect(pageUrl(read(token, req.params).token, boxIn(req.query))));
  app.get('/mail/unsubscribe/:token/about', open, async (req, reply) => {
    const p = await byToken(sql, read(token, req.params).token, boxIn(req.query));
    if (!p) throw missing('Ссылка неверная или устарела');
    quiet(reply);
    return { address: p.address.replace(/^(.).*(@.*)$/, '$1•••$2'), off: p.off, ...(p.box ? { box: p.box } : {}) };
  });
  app.post('/mail/unsubscribe/:token/back', open, async (req) => {
    const t = read(token, req.params).token;
    if (!(await byToken(sql, t))) throw missing('Ссылка неверная или устарела');
    await optIn(sql, { token: t });
    return { ok: true };
  });
  await app.register(async (own) => {
    // Почтовый сервис присылает тело формой, а страница ничего не присылает. Содержимое не читаем вовсе.
    own.removeAllContentTypeParsers();
    own.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 16 * 1024 }, (_req, body, done) => done(null, body));
    own.post('/mail/unsubscribe/:token', open, async (req) => {
      const client = Buffer.isBuffer(req.body) && req.body.includes('List-Unsubscribe=One-Click');
      if (!(await optOut(sql, read(token, req.params).token, client ? 'client' : 'link', boxIn(req.query)))) throw missing('Ссылка неверная или устарела');
      return { ok: true };
    });
  });
}
