// Сотрудникам: кому открыт кабинет, приглашение, закрытие доступа и просмотр глазами клиента.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isEmpty } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { oneAddress } from '@crm/shared/mail';
import type { PortalAccess, PortalClient, PortalClients, StaffMay } from '@crm/shared/portal';
import { can, inScope } from '@crm/shared/rights';
import { me, need, scopeSql, type SessionUser } from '../../core/access.ts';
import { AppError, bad, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { mailReady, queueSystemMail } from '../../core/mailer.ts';
import { read } from '../../core/read.ts';
import { auditPersonal, openBase, openRow, titleField, titleOf } from '../bases/common.ts';
import { loadBrand } from '../brand.ts';
import { takeViews } from '../guard/views.ts';
import { startClient } from './session.ts';
import { loadPortal, portalUrl } from './settings.ts';

const one = z.object({ rowId: z.guid('Не найдено') });
interface AccessRow {
  invited_at: Date | null;
  closed_at: Date | null;
  first_at: Date | null;
  seen_at: Date | null;
}
/** Кому из сотрудников администратор это доверил. */
const trusted = (u: SessionUser, by: StaffMay) => by === 'edit' || can(u.access, 'settings');
const stateOf = (a: AccessRow | undefined): PortalAccess['state'] => (!a ? 'none' : a.closed_at ? 'closed' : a.first_at ? 'active' : a.invited_at ? 'invited' : 'none');

export default async function clients(app: FastifyInstance) {
  const { sql } = app;

  /** Клиенты, у которых есть доступ. Видны только те строки, которые сотруднику открыты в базе. */
  app.get('/portal-clients', async (req): Promise<PortalClients> => {
    const u = me(req);
    const q = read(z.object({ state: z.enum(['invited', 'active', 'closed']).optional(), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    const s = await loadPortal(sql);
    if (!s.baseId) return { items: [], more: false };
    const sight = await openBase(sql, u, s.baseId, 'view');
    const list = await sql<(AccessRow & { id: string; no: number; data: never })[]>`select r.id, r.no, r.data, c.invited_at, c.closed_at, c.first_at, c.seen_at from portal_clients c join rows r on r.id = c.row_id and r.deleted_at is null and r.base_id = ${s.baseId}
      where ${scopeSql(sql, u.access, sight.grant.view)} ${q.state === 'closed' ? sql`and c.closed_at is not null` : q.state === 'active' ? sql`and c.closed_at is null and c.first_at is not null` : q.state === 'invited' ? sql`and c.closed_at is null and c.first_at is null and c.invited_at is not null` : sql``}
      order by coalesce(c.seen_at, c.invited_at, c.created_at) desc, r.id limit 51 offset ${q.offset}`;
    const page = list.slice(0, 50);
    const seen = await takeViews(sql, u, sight.base, sight.grant, 'list', page.map((r) => r.id));
    if (seen.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
    const name = titleField(sight.base.titleField, sight.fields);
    if (seen.ids.size && name) await auditPersonal(sql, u, { ...sight, fields: [name] }, 'base', sight.base.id, sight.base.name);
    return {
      items: page.filter((r) => seen.ids.has(r.id)).map((r) => ({ rowId: r.id, name: titleOf(sight, r), state: stateOf(r) as PortalClient['state'], invitedAt: r.invited_at?.toISOString() ?? null, seenAt: r.seen_at?.toISOString() ?? null })),
      more: list.length > 50, ...(seen.limit ? { limit: seen.limit } : {}),
    };
  });

  app.get('/portal-clients/:rowId', async (req): Promise<PortalAccess> => {
    const u = me(req);
    const { rowId } = read(one, req.params);
    const { row, grant } = await openRow(sql, u, rowId, 'view');
    const s = await loadPortal(sql);
    const [a] = await sql<AccessRow[]>`select invited_at, closed_at, first_at, seen_at from portal_clients where row_id = ${rowId}`;
    return {
      shown: s.on && row.baseId === s.baseId, state: stateOf(a), email: !!s.emailField && !isEmpty(row.data[s.emailField]) && (await mailReady(sql)), edit: trusted(u, s.openBy) && inScope(u.access, grant.edit, row.ownerId, row.teamId), look: can(u.access, 'settings') || (s.lookBy === 'edit' && inScope(u.access, grant.edit, row.ownerId, row.teamId)), link: portalUrl(), seenAt: a?.seen_at?.toISOString() ?? null,
    };
  });

  /** Приглашение открывает вход и снимает прежний запрет. mail: сразу отправить письмо. */
  app.post('/portal-clients/:rowId/invite', async (req) => {
    const u = me(req);
    const { rowId } = read(one, req.params);
    const { mail } = read(z.object({ mail: z.boolean().default(false) }), req.body);
    const s = await loadPortal(sql);
    const { row, ...sight } = await openRow(sql, u, rowId, 'edit');
    if (!trusted(u, s.openBy)) throw forbidden(tr('Доступ клиентам открывает тот, кто меняет настройки системы'));
    if (!s.on || row.baseId !== s.baseId) throw bad('Кабинет клиента выключен, или эта строка не из базы клиентов');
    const [email, phone] = [s.emailField, s.phoneField].map((f) => (f && !isEmpty(row.data[f]) ? String(row.data[f]) : null));
    if (!email && !phone) throw bad('У клиента нет ни почты, ни телефона: войти ему будет нечем. Заполните их в строке');
    const address = email && oneAddress(email);
    if (mail && (!address || !(await mailReady(sql)))) throw bad(address ? 'Почта системы не настроена. Скопируйте ссылку и отправьте её сами' : 'У клиента нет почты. Скопируйте ссылку и отправьте её сами');
    const [recent] = mail ? await sql`select 1 from portal_clients where row_id = ${rowId} and told_at > now() - interval '1 minute'` : [];
    if (recent) throw new AppError(429, 'wait', 'Приглашение только что отправлено. Повторить можно через минуту');
    await sql.begin(async (tx) => {
      await tx`insert into portal_clients (row_id, invited_at, invited_by, told_at) values (${rowId}, now(), ${u.id}, ${mail ? tx`now()` : null})
        on conflict (row_id) do update set invited_at = now(), invited_by = excluded.invited_by, closed_at = null, told_at = coalesce(excluded.told_at, portal_clients.told_at)`;
      const title = s.title || (await loadBrand(tx)).name;
      if (mail) await queueSystemMail(tx, { address: address! }, { subject: phrase('Вам открыт кабинет «{title}»', { title }), text: [phrase('Здесь видны ваши заявки, документы и переписка с нами. Пароль не нужен: введите эту почту, и на неё придёт код.')], link: { name: phrase('Открыть кабинет'), url: '/portal' } });
      await audit(tx, { userId: u.id, action: 'invite', entity: 'row', entityId: rowId, title: tr('Кабинет клиента: {name}', { name: titleOf(sight, row) }) });
      await emit(tx, 'push', { userIds: 'all', topic: 'portal' });
    });
    return { ok: true, link: portalUrl() };
  });
  app.post('/portal-clients/:rowId/close', async (req) => {
    const u = me(req);
    const { rowId } = read(one, req.params);
    const { row, ...sight } = await openRow(sql, u, rowId, 'edit');
    const s = await loadPortal(sql);
    if (row.baseId !== s.baseId) throw missing('Эта строка не из базы клиентов');
    if (!trusted(u, s.openBy)) throw forbidden(tr('Доступ клиентам закрывает тот, кто меняет настройки системы'));
    await sql.begin(async (tx) => {
      await tx`insert into portal_clients (row_id, closed_at) values (${rowId}, now()) on conflict (row_id) do update set closed_at = now()`;
      await tx`delete from portal_sessions where row_id = ${rowId}`;
      await audit(tx, { userId: u.id, action: 'close', entity: 'row', entityId: rowId, title: tr('Кабинет клиента: {name}', { name: titleOf(sight, row) }) });
      await emit(tx, 'push', { userIds: 'all', topic: 'portal' });
    });
    return { ok: true };
  });

  /** Кабинет глазами этого клиента: те же страницы и та же стена, но менять ничего нельзя. */
  app.post('/settings/portal/preview', async (req, reply) => {
    const u = me(req);
    const { rowId } = read(one, req.body);
    const s = await loadPortal(sql);
    if (s.lookBy !== 'edit') need(req, 'settings');
    const { row, ...sight } = await openRow(sql, u, rowId, can(u.access, 'settings') ? 'view' : 'edit');
    if (row.baseId !== s.baseId) throw bad('Выберите строку из базы клиентов', { rowId: 'Это строка другой базы' });
    await sql.begin(async (tx) => {
      await startClient(tx, req, reply, s, rowId, u.id);
      await audit(tx, { userId: u.id, action: 'view', entity: 'row', entityId: rowId, title: tr('Просмотр кабинета глазами клиента: {name}', { name: titleOf(sight, row) }) });
    });
    return { ok: true, url: '/portal' };
  });
}
