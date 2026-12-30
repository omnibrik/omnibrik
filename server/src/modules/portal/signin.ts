// Вход клиента: код на почту, телефон или в Телеграм. Пароля нет. По ответу нельзя понять, знаком ли системе этот адрес.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { FieldDef, RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { oneAddress } from '@crm/shared/mail';
import { currencyList, mainCurrency } from '@crm/shared/money';
import { PORTAL_WAYS, WAY_IDS, type PortalLook, type PortalSettings, type PortalWay, type SigninReply } from '@crm/shared/portal';
import { phoneKey } from '@crm/shared/phones';
import { emptyInbox } from '@crm/shared/talk';
import { loadFields } from '../../core/base-fields.ts';
import { findRows, getChannel, sendVia } from '../../core/channels.ts';
import { getSender, issueCode, sendLater, takeCode } from '../../core/codes.ts';
import { AppError, bad } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import { cleanData, createRow, loadBase, loadRow, rowTitle } from '../../core/rows.ts';
import type { Db, Sql } from '../../db.ts';
import { phoneSchema } from '../auth/sms.ts';
import { loadBrand } from '../brand.ts';
import { outer } from '../engine/public.ts';
import { endClient, endFlow, readFlow, startClient, startFlow, type Flow } from './session.ts';
import { canEdit, loadPortal, seenAs, wayReady } from './settings.ts';

const HOUR_ADDRESS = 5;
const HOUR_IP = 30;
const scope = (flowId: string) => `portal:${flowId}`;
const wrong = () => bad('Код не подошёл или устарел', { code: 'Код не подошёл' });
const lost = () => new AppError(400, 'flow', 'Начните вход сначала: прошло слишком много времени');

export async function openWays(db: Db, s: PortalSettings): Promise<PortalWay[]> {
  const out: PortalWay[] = [];
  for (const w of s.ways) if (await wayReady(db, w)) out.push(w);
  return out;
}
const isMail = (address: string) => address.includes('@');

/** Клиенты с таким адресом, которым кабинет открыт. */
async function owners(db: Db, s: PortalSettings, f: Pick<Flow, 'address' | 'way' | 'contactId'>): Promise<string[]> {
  let ids = await findRows(db, { ...emptyInbox(), baseId: s.baseId, phoneField: s.phoneField, emailField: s.emailField }, isMail(f.address) ? { email: f.address } : { phone: phoneKey(f.address, null) });
  if (f.way === 'telegram') {
    // Код доказал только то, что человек владеет этой перепиской.
    const [d] = f.contactId ? await db<{ row_id: string | null }[]>`select d.row_id from contacts c join dialogs d on d.id = c.dialog_id where c.id = ${f.contactId}` : [];
    ids = ids.filter((id) => id === d?.row_id);
  }
  if (!ids.length) return [];
  const access = await db<{ row_id: string; closed: boolean }[]>`select row_id, closed_at is not null as closed from portal_clients where row_id = any(${ids}::uuid[])`;
  return ids.filter((id) => {
    const a = access.find((x) => x.row_id === id);
    return a ? !a.closed : s.signup === 'open';
  });
}
/** Переписка в Телеграме с одним из этих клиентов. */
async function chatOf(db: Db, ids: string[]): Promise<{ id: string; account: string; address: string; name: string } | null> {
  const [c] = await db<{ id: string; account: string; address: string; name: string }[]>`select c.id, c.account, c.address, c.name from contacts c join dialogs d on d.id = c.dialog_id where c.channel = 'telegram' and d.row_id = any(${ids}::uuid[]) order by c.last_in_at desc nulls last limit 1`;
  return c ?? null;
}

async function enter(tx: Db, rowId: string, f: Flow): Promise<void> {
  const [email, phone] = isMail(f.address) ? [f.address, null] : [null, f.address];
  // Адрес запоминается, только если код пришёл именно на него: сюда потом приходят письма о новых ответах.
  const proved = f.way !== 'telegram';
  await tx`insert into portal_clients (row_id, first_at, seen_at, email, phone) values (${rowId}, now(), now(), ${proved ? email : null}, ${proved ? phone : null})
    on conflict (row_id) do update set first_at = coalesce(portal_clients.first_at, now()), seen_at = now(), email = coalesce(excluded.email, portal_clients.email), phone = coalesce(excluded.phone, portal_clients.phone)`;
}

/** Поля, которые заполняет новый клиент. Почты и телефона среди них нет: их подтверждает только код. */
async function signupFields(db: Db, s: PortalSettings): Promise<{ all: FieldDef[]; form: FieldDef[] }> {
  const all = await loadFields(db, s.baseId!);
  const form = s.profile.flatMap((p) => {
    const own = p.edit ? all.find((x) => x.id === p.id) : undefined;
    const f = own && seenAs(own, p.show);
    return f && canEdit(f) && f.type !== 'file' ? [{ ...f, name: p.name || f.name }] : [];
  });
  return { all, form };
}

export default async function signin(app: FastifyInstance) {
  const { sql } = app;

  app.get('/portal/look', { config: { public: true } }, async (): Promise<PortalLook> => {
    const s = await loadPortal(sql);
    return { title: s.title || (await loadBrand(sql)).name, hello: s.hello, ways: (await openWays(sql, s)).map((id) => ({ id, name: tr(PORTAL_WAYS[id]) })), signup: s.signup, currencies: currencyList(), currency: mainCurrency() };
  });

  app.post('/portal/code', { config: { public: true } }, async (req, reply) => {
    const b = read(z.object({ way: z.enum(WAY_IDS), address: z.string().trim().min(3, 'Напишите почту или телефон').max(200) }), req.body);
    const s = await loadPortal(sql);
    if (!(await openWays(sql, s)).includes(b.way)) throw bad('Этим способом сейчас войти нельзя. Выберите другой');
    // В Телеграм код приходит по переписке, а человек называет себя почтой или телефоном.
    const mail = b.way === 'email' || (b.way === 'telegram' && (b.address.includes('@') || !s.phoneField));
    const address = mail ? oneAddress(b.address) : read(z.object({ address: phoneSchema }), { address: b.address }).address;
    if (!address) throw bad('Проверьте почту: в ней ошибка', { address: 'Например, name@example.com' });

    const chat = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`portal:${address}`}, 942))`;
      const [n] = await tx<{ last: number | null; hour: number; ip: number }[]>`select extract(epoch from now() - max(created_at) filter (where address = ${address}))::int as last, count(*) filter (where address = ${address})::int as hour, count(*) filter (where ip = ${req.ip})::int as ip
        from portal_flows where created_at > now() - interval '1 hour' and (address = ${address} or ip = ${req.ip})`;
      if (n.last !== null && n.last < 60) throw new AppError(429, 'wait', 'Код уже отправлен. Новый можно попросить через минуту');
      if (n.hour >= HOUR_ADDRESS || n.ip >= HOUR_IP) throw new AppError(429, 'wait', 'Кодов просили слишком много. Попробуйте через час');
      const flow = { way: b.way, address, contactId: null as string | null };
      const talk = b.way === 'telegram' ? await chatOf(tx, await owners(tx, { ...s }, { ...flow, way: 'email' })) : null;
      const known = b.way === 'telegram' ? !!talk : s.signup === 'open' || (await owners(tx, s, flow)).length > 0;
      const id = await startFlow(tx, req, reply, { way: b.way, address, contactId: talk?.id ?? null, sent: known });
      return { id, talk, known };
    });
    const code = await issueCode(sql, scope(chat.id));
    // Незнакомому отвечаем так же и так же быстро, но ничего не отправляем.
    if (chat.known) {
      const text = tr('Код для входа в кабинет «{title}»: {code}. Никому его не сообщайте.', { title: s.title || (await loadBrand(sql)).name, code });
      sendLater(() => sendCode(sql, b.way, address, code, text, chat.talk));
    }
    return { ok: true };
  });

  app.post('/portal/enter', { config: { public: true } }, async (req, reply): Promise<SigninReply> => {
    const { code } = read(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Введите шесть цифр кода') }), req.body);
    const f = await readFlow(sql, req);
    const [sent] = await sql<{ sent: boolean }[]>`select sent from portal_flows where id = ${f.id}`;
    // Код проверяется вне транзакции: её отмена вернула бы потраченную попытку.
    if (!(await takeCode(sql, scope(f.id), code)) || !sent?.sent) throw wrong();
    const s = await loadPortal(sql);
    return sql.begin(async (tx) => {
      const ids = await owners(tx, s, f);
      if (ids.length === 1) {
        await enter(tx, ids[0], f);
        await startClient(tx, req, reply, s, ids[0]);
        await endFlow(tx, reply, f.id);
        return { next: 'in' };
      }
      if (!ids.length && (s.signup !== 'open' || f.way === 'telegram' || (await isClosed(tx, s, f)))) throw new AppError(403, 'closed', 'Кабинет для этого адреса закрыт. Напишите в компанию');
      await tx`update portal_flows set passed_at = now() where id = ${f.id}`;
      if (ids.length) {
        const base = await loadBase(tx, s.baseId!);
        return { next: 'choose', clients: await Promise.all(ids.map(async (id) => ({ id, name: rowTitle(base, await loadRow(tx, id)) }))) };
      }
      const { form } = await signupFields(tx, s);
      return { next: 'register', form: outer(form), values: {} };
    });
  });

  app.post('/portal/choose', { config: { public: true } }, async (req, reply): Promise<SigninReply> => {
    const { id } = read(z.object({ id: z.guid() }), req.body);
    const f = await readFlow(sql, req);
    const s = await loadPortal(sql);
    return sql.begin(async (tx) => {
      if (!f.passed || !(await owners(tx, s, f)).includes(id)) throw lost();
      await enter(tx, id, f);
      await startClient(tx, req, reply, s, id);
      await endFlow(tx, reply, f.id);
      return { next: 'in' };
    });
  });

  app.post('/portal/register', { config: { public: true } }, async (req, reply): Promise<SigninReply> => {
    const { data } = read(z.object({ data: z.record(z.string(), z.json()).default({}) }), req.body);
    const f = await readFlow(sql, req);
    const s = await loadPortal(sql);
    if (!f.passed || s.signup !== 'open') throw lost();
    return sql.begin(async (tx) => {
      // Два нажатия подряд не создают двух клиентов.
      const [mine] = await tx`select 1 from portal_flows where id = ${f.id} and passed_at is not null for update`;
      if (!mine || (await owners(tx, s, f)).length) throw lost();
      const { all, form } = await signupFields(tx, s);
      const own = cleanData(form, Object.fromEntries(Object.entries(data as RowData).filter(([id]) => form.some((x) => x.id === id))));
      const key = isMail(f.address) ? s.emailField : s.phoneField;
      const title = all.find((x) => x.id === key);
      if (!title) throw lost();
      const row = await createRow(tx, s.baseId!, { ...own, [title.id]: f.address }, { userId: null }, { teamId: s.signupTeam });
      await enter(tx, row.id, f);
      await startClient(tx, req, reply, s, row.id);
      await endFlow(tx, reply, f.id);
      return { next: 'in' };
    });
  });

  app.post('/portal/logout', { config: { public: true } }, async (req, reply) => {
    await endClient(sql, req, reply);
    return { ok: true };
  });
}

/** Сотрудник закрыл этому человеку доступ: заново он не регистрируется. */
async function isClosed(db: Db, s: PortalSettings, f: Flow): Promise<boolean> {
  const ids = await findRows(db, { ...emptyInbox(), baseId: s.baseId, phoneField: s.phoneField, emailField: s.emailField }, isMail(f.address) ? { email: f.address } : { phone: phoneKey(f.address, null) });
  return ids.length > 0;
}

async function sendCode(sql: Sql, way: PortalWay, address: string, code: string, text: string, talk: { id: string; account: string; address: string; name: string } | null): Promise<void> {
  if (way !== 'telegram') return getSender(way)!.send(sql, { address, code, text });
  const channel = getChannel('telegram');
  if (!channel?.send || !talk) return;
  // Мимо очереди сообщений: код не должен лежать в переписке, где его прочитает сотрудник.
  await sendVia(sql, channel, { id: randomUUID(), address: talk.address, account: talk.account, name: talk.name, text, files: [], replyTo: null, last: null, meta: {}, requestId: null, userId: null }, talk.id);
}
