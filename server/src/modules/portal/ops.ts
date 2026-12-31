// Кабинет клиента для API и ИИ-агента. Сама настройка лежит в документе, раздел portal; здесь только люди: кого пригласить и кому закрыть.
import { z } from 'zod';
import { mark } from '@crm/shared/i18n';
import type { PortalClients } from '@crm/shared/portal';
import { coverRoutes } from '../../core/coverage.ts';
import { registerOperation } from '../../core/operations.ts';
import { fromStrangers } from '../api/ops/strangers.ts';
import { limitOutput } from '../api/names.ts';

coverRoutes(
  [{ part: 'portal' }, 'PUT /settings/portal'], [{ op: 'portal.invite' }, 'POST /portal-clients/:rowId/invite'], [{ op: 'portal.close' }, 'POST /portal-clients/:rowId/close'],
  [{ none: 'Открывает кабинет в браузере сотрудника, чтобы он увидел его глазами клиента. Агент видит то же в разделе настройки portal.' }, 'POST /settings/portal/preview'],
  [{ none: 'Кабинет клиента: по этим адресам ходит сам клиент со своим входом. Агент ведёт те же заявки и переписку операциями для сотрудников.' }, 'POST /portal/code', 'POST /portal/enter', 'POST /portal/choose', 'POST /portal/register', 'POST /portal/logout',
    'PATCH /portal/profile', 'POST /portal/profile/files', 'POST /portal/requests/:id/cancel', 'POST /portal/processes/:id', 'POST /portal/processes/:id/files', 'POST /portal/processes/:id/pick', 'POST /portal/tasks/:id/pick', 'POST /portal/tasks/:id', 'POST /portal/tasks/:id/files', 'POST /portal/tasks/:id/reveal',
    'POST /portal/bookings/:id/cancel', 'POST /portal/messages', 'POST /portal/messages/files'],
  [{ none: 'Форма и чат на сайте: сюда пишет посетитель сайта. Агент отвечает ему во «Входящих».' }, 'POST /site/messages', 'POST /site/contact', 'POST /site/files', 'POST /site/forms/:token', 'POST /site/forms/:token/files', 'POST /site/forms/:token/pick'],
);

const ID = '0199f1c0-0000-7000-8000-000000000000';
const row = z.guid().describe('id строки базы клиентов');
registerOperation({
  id: 'portal.clients', title: mark('У кого есть кабинет клиента'), about: mark('Клиенты, которых пригласили в кабинет или которые уже входили. Базу клиентов и всё остальное задаёт раздел portal документа настройки.'), scope: 'bases', kind: 'read', words: mark('личный кабинет клиента портал приглашение вход доступ'),
  input: z.object({ state: z.enum(['invited', 'active', 'closed']).optional().describe('Только такие: invited приглашён и ещё не входил, active входил, closed доступ закрыт'), offset: z.number().int().min(0).default(0).describe('Сколько пропустить') }), example: {},
  output: z.object({
    items: z.array(z.object({ row: z.string().describe('id строки клиента'), name: z.string().describe('Название строки'), state: z.enum(['invited', 'active', 'closed']).describe('Состояние доступа'), invitedAt: z.string().nullable().describe('Когда пригласили'), seenAt: z.string().nullable().describe('Когда заходил последний раз') })).describe('Клиенты, недавние сверху'),
    more: z.boolean().describe('Есть ещё: повторите с большим offset'), limit: limitOutput,
  }),
  run: async (q, ctx) => {
    const r = await ctx.call<PortalClients>('GET', `/portal-clients?offset=${q.offset}${q.state ? `&state=${q.state}` : ''}`);
    if (await fromStrangers(ctx.sql, { rows: r.items.map((x) => x.rowId) })) ctx.foreign();
    return { items: r.items.map((x) => ({ row: x.rowId, name: x.name, state: x.state, invitedAt: x.invitedAt, seenAt: x.seenAt })), more: r.more, limit: r.limit?.text ?? null };
  },
});
registerOperation({
  id: 'portal.invite', title: mark('Пригласить клиента в кабинет'), about: mark('Открывает строке базы клиентов вход в кабинет и, если просили, отправляет письмо со ссылкой. Закрытый доступ открывает снова.'), scope: 'bases', kind: 'write', effect: 'clients', words: mark('личный кабинет клиента доступ письмо'),
  input: z.object({ row, mail: z.boolean().default(false).describe('Отправить письмо со ссылкой. Без него ссылку передаёте сами') }), example: { row: ID, mail: true },
  output: z.object({ link: z.string().describe('Адрес кабинета. Он один для всех: войти можно только по коду на почту или телефон клиента') }),
  back: (_o, q) => `portal.close { row: ${q.row} }`,
  run: async (q, ctx) => ({ link: (await ctx.call<{ link: string }>('POST', `/portal-clients/${q.row}/invite`, { mail: q.mail })).link }),
});
registerOperation({
  id: 'portal.close', title: mark('Закрыть клиенту кабинет'), about: mark('Все входы этого клиента сразу прекращаются, и войти снова он не сможет. Его заявки и документы остаются.'), scope: 'bases', kind: 'write', words: mark('личный кабинет клиента запретить доступ'),
  input: z.object({ row }), example: { row: ID }, output: z.object({ ok: z.literal(true).describe('Закрыто') }),
  back: (_o, q) => `portal.invite { row: ${q.row} }`,
  run: async (q, ctx) => {
    await ctx.call('POST', `/portal-clients/${q.row}/close`);
    return { ok: true as const };
  },
});
