// Телеграм для внешнего API и ИИ-агента. Меню, группы и правила агент меняет через документ настройки, а здесь то, чего в документе нет.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import type { BotCheck, TelegramPage } from '@crm/shared/telegram';
import { coverRoutes } from '../../core/coverage.ts';
import { registerOperation, registerScope } from '../../core/operations.ts';

coverRoutes(
  [{ part: 'telegramBots' }, 'PATCH /telegram/bots/:id', 'DELETE /telegram/bots/:id', 'POST /telegram/bots/:id/restore'], [{ op: 'telegram.connect' }, 'POST /telegram/bots'], [{ op: 'telegram.check' }, 'POST /telegram/bots/:id/check'],
  [{ part: 'telegramGroups' }, 'POST /telegram/groups', 'PATCH /telegram/groups/:id', 'DELETE /telegram/groups/:id', 'POST /telegram/groups/:id/restore'], [{ part: 'telegram' }, 'PUT /telegram/settings'], [{ op: 'telegram.unlink' }, 'DELETE /telegram/people/:id'],
  [{ human: mark('Свой Телеграм каждый сотрудник привязывает, настраивает и отвязывает сам.') }, 'POST /telegram/link', 'PUT /telegram/mine', 'DELETE /telegram/mine'],
  [{ none: 'Сюда приносит сообщения сам Телеграм' }, 'POST /telegram/hook/:id'],
);
registerScope({ id: 'telegram', name: mark('Телеграм'), about: mark('Боты, группы и кто привязан. Токены ботов через API не читаются'), levels: ['none', 'read', 'write'], caps: { read: ['telegram'], write: ['telegram'] } });

const ok = z.object({ ok: z.boolean().describe('Готово') });
const ID = '0199f1c0-0000-7000-8000-000000000000';

registerOperation({
  id: 'telegram.list', title: mark('Боты и группы Телеграма'), about: mark('Какие боты подключены и работают ли они, в какие группы они пишут и какие чаты ждут настройки, кто из сотрудников привязал Телеграм.'), scope: 'telegram', kind: 'read', words: mark('бот телеграм группа чат привязан telegram bot'),
  input: z.object({}), example: {},
  output: z.object({
    bots: z.array(z.object({
      id: z.string().describe('id бота'), name: z.string().describe('Название'), kind: z.string().describe('staff для сотрудников, client для клиентов'), username: z.string().describe('Имя в Телеграме'), connected: z.boolean().describe('Токен вписан'),
      status: z.string().describe('new ещё не работал, ok работает, error сломался'), error: z.string().nullable().describe('Что случилось'), people: z.number().describe('Сколько сотрудников получают уведомления через него'),
    })).describe('Боты'),
    groups: z.array(z.object({ id: z.string().describe('id группы'), name: z.string().describe('Название в CRM'), bot: z.string().describe('id бота'), chat: z.string().nullable().describe('Чат в Телеграме. null: ещё не выбран'), gone: z.boolean().describe('Бота из чата убрали'), rules: z.number().describe('Сколько правил, о чём писать. 0: бот туда не пишет') })).describe('Группы'),
    people: z.array(z.object({ id: z.string().describe('id сотрудника'), name: z.string().describe('Имя'), stopped: z.boolean().describe('Остановил бота, сообщения не доходят') })).describe('Кто привязал Телеграм'),
  }),
  run: async (_q, ctx) => {
    const p = await ctx.call<TelegramPage>('GET', '/telegram');
    // Название чата придумывают его участники, а бота в свой чат может позвать кто угодно.
    if (p.groups.some((g) => g.chat)) ctx.foreign();
    return {
      bots: p.bots.map((b) => ({ id: b.id, name: b.name, kind: b.kind, username: b.username, connected: b.hasToken, status: b.status, error: b.error, people: b.people })),
      groups: p.groups.map((g) => ({ id: g.id, name: g.name, bot: g.botId, chat: g.chat, gone: g.gone, rules: g.rules.length })), people: p.people.map((x) => ({ id: x.userId, name: x.name, stopped: x.stopped })),
    };
  },
});
registerOperation({
  id: 'telegram.connect', title: mark('Подключить бота'), about: mark('Проверяет токен из BotFather и подключает бота. С полем bot вписывает токен боту, который уже есть в настройке. Меню потом собирают через apply_config, раздел telegramBots.'),
  scope: 'telegram', kind: 'write', extra: 'secrets', effect: 'send', own: true, words: mark('токен бот телеграм подключить telegram token'),
  input: z.object({
    value: z.string().max(200).describe('Токен из BotFather. Лучше просьба «впишите секрет»: тогда токен не попадёт в переписку с ИИ'), kind: z.enum(['staff', 'client']).default('staff').describe('Для кого новый бот: staff для сотрудников, client для клиентов'),
    name: z.string().max(80).default('').describe('Название нового бота. Пусто: как в Телеграме'), bot: z.guid().optional().describe('id бота из telegram.list, которому вписать токен'), take: z.boolean().default(false).describe('Забрать бота, даже если он сейчас отвечает через другой сервис: там он работать перестанет'),
  }),
  example: { value: '123456789:AAExampleExampleExampleExample', kind: 'staff', name: 'Бот команды' }, output: z.object({ id: z.string().describe('id бота') }), trace: (out) => ({ bot: out.id }), back: () => tr('Удалить: apply_config, раздел telegramBots'),
  run: async (q, ctx) => {
    if (!q.bot) return ctx.call<{ id: string }>('POST', '/telegram/bots', { token: q.value, kind: q.kind, name: q.name, take: q.take });
    await ctx.call('PATCH', `/telegram/bots/${q.bot}`, { token: q.value, take: q.take });
    return { id: q.bot };
  },
});
registerOperation({
  id: 'telegram.check', title: mark('Проверить бота'), about: mark('Отвечает ли бот и сюда ли приходят его сообщения.'), scope: 'telegram', kind: 'write', own: true, words: mark('бот не отвечает телеграм'),
  input: z.object({ bot: z.guid().describe('id бота из telegram.list') }), example: { bot: ID }, output: z.object({ ok: z.boolean().describe('Работает'), error: z.string().nullable().describe('Что не так') }),
  run: async (q, ctx) => {
    const { ok: works, error } = await ctx.call<BotCheck>('POST', `/telegram/bots/${q.bot}/check`);
    return { ok: works, error };
  },
});
registerOperation({
  id: 'telegram.unlink', title: mark('Отвязать Телеграм сотрудника'), about: mark('Бот перестаёт писать сотруднику и принимать его нажатия. Привязать снова он сможет сам.'), scope: 'people', kind: 'write', effect: 'access', words: mark('отвязать телеграм потерял телефон'),
  input: z.object({ person: z.guid().describe('id сотрудника') }), example: { person: ID }, output: ok, trace: (_out, q) => ({ person: q.person }),
  run: async (q, ctx) => {
    await ctx.call('DELETE', `/telegram/people/${q.person}`);
    return { ok: true };
  },
});
