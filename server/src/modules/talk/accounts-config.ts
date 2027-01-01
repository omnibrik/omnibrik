// Подключения каналов в документе настройки. Ключей в нём нет: их вписывает человек в каждой системе сам.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { netOf } from '@crm/shared/upgrade/bridges';
import type { Account } from '../../core/accounts.ts';
import { getChannel } from '../../core/channels.ts';
import { bad } from '../../core/errors.ts';
import { collection } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';

const account = z.object({
  channel: z.string().min(1).max(200).describe('Канал. Его id из channels.list. У готового подключения не меняется'),
  account: z.string().max(200).default('').describe('Номер внутри модуля. Нужен только каналу, который принёс модуль; у остальных пусто'),
  name: z.string().trim().min(1).max(80).describe('Название. Например «Отдел продаж»'),
  data: z.record(z.string().max(60), z.string().max(2000)).default({}).describe('Сведения канала. Что вписать, говорит messengers.list, поле fields. Ключей и паролей здесь нет'),
  roles: z.array(z.string()).default([]).describe('Роли. Кому открыта переписка, например roles.sales. Если роли и команды пустые, она открыта всем, у кого есть «Входящие»'),
  teams: z.array(z.string()).default([]).describe('Команды. Кому открыта переписка, например teams.sales'),
  first: z.boolean().default(false).describe('Можно писать первыми. Только для каналов «по одному»: за письма незнакомым сервис блокирует номер. Процессы и программы первыми не пишут никогда'),
  firstDaily: z.number().int().min(1).max(1000).default(20).describe('Новых людей за сутки. Скольким можно написать первыми'),
  robots: z.boolean().default(false).describe('Отвечают процессы и программы. Только для каналов «по одному» и только тем, кто писал за последние сутки'),
  perMinute: z.number().int().min(1).max(1000).default(20).describe('Сообщений в минуту. Больше: отправка останавливается, и администратор получает уведомление'),
  reads: z.enum(['answer', 'open']).default('answer').describe('Когда клиент видит «прочитано». answer: когда ему ответили, open: когда диалог открыли'),
});
type Item = z.infer<typeof account>;
const early = (b: Item): string | null => (getChannel(b.channel) ? null : tr('Подключение «{name}»: модуля с каналом «{channel}» здесь ещё нет. Правила подействуют, когда он появится', { name: b.name, channel: b.channel }));

registerConfigPart(
  collection<Item>({
    // Состояние связи в этой же таблице меняется само, поэтому под общий замок она не ставится.
    tables: [], key: 'channels', title: mark('Каналы'), one: mark('Подключение'), cap: 'settings', outside: true, needs: ['roles', 'teams', 'modules', 'choices'], watch: ['/channels'], whole: ['data'],
    about: mark('Номера и аккаунты компании в мессенджерах: кому открыты и как через них пишут. Ключей в документе нет: после переноса человек вписывает их в «Настройках», «Каналы» и нажимает «Проверить». Номер WhatsApp и аккаунт Телеграма через мост (каналы whatsapp_bridge и telegram_bridge) после переноса входят заново: человек показывает телефону код там же. Официальные способы (whatsapp, instagram, telegram_business) подключают, только когда их показывает правило officialWays из раздела choices. Почтовые ящики лежат в разделе mailboxes, боты Телеграма в разделе telegramBots.'),
    item: account,
    objects: async (db) => (await db`select id, name, archived_at from channel_accounts order by created_at, name`).map((a) => ({ id: a.id, name: a.name, archived: !!a.archived_at })),
    async read({ db, ref }) {
      const out = new Map<string, Item>();
      for (const a of await db<Account[]>`select * from channel_accounts where archived_at is null`) {
        out.set(a.id, {
          channel: a.channel, account: a.account === a.id ? '' : a.account, name: a.name, data: a.data, roles: a.role_ids.flatMap((id) => ref('roles', id) ?? []), teams: a.team_ids.flatMap((id) => ref('teams', id) ?? []),
          first: a.first, firstDaily: a.first_daily, robots: a.robots, perMinute: a.per_minute, reads: a.reads,
        });
      }
      return out;
    },
    async create(ctx, { roles, teams, ...b }) {
      const { id } = await ctx.call('POST', '/channels/accounts', { ...b, roleIds: roles.map((r) => ctx.id(r)), teamIds: teams.map((t) => ctx.id(t)) });
      const wait = early({ ...b, roles, teams });
      if (wait) ctx.warn('note', wait);
      if (getChannel(b.channel)?.connect?.fields.some((f) => f.secret)) ctx.warn('note', tr('Подключение «{name}»: впишите ключи и нажмите «Проверить» в «Настройках», «Каналы»', { name: b.name }));
      const net = netOf(b.channel);
      if (net) ctx.warn('note', net === 'wa' ? tr('Подключение «{name}»: номер ещё не вошёл. Покажите телефону код в «Настройках», «Каналы»', { name: b.name }) : tr('Подключение «{name}»: аккаунт ещё не вошёл. Войдите в него в «Настройках», «Каналы»', { name: b.name }));
      return id;
    },
    async update(ctx, id, { roles, teams, channel, account: _own, data, ...b }) {
      const [old] = await ctx.tx<Account[]>`select * from channel_accounts where id = ${id}`;
      if (old.channel !== channel) throw bad(tr('Подключение «{name}»: канал сменить нельзя, заведите новое подключение', { name: b.name }));
      const fields = getChannel(channel)?.connect?.fields ?? [];
      // Ключ от одного сервера нельзя отправить на другой, поэтому он стирается.
      const wipe = !!old.secret && fields.some((f) => f.server && (data[f.id] ?? '') !== (old.data[f.id] ?? ''));
      await ctx.call('PATCH', `/channels/accounts/${id}`, { ...b, data, roleIds: roles.map((r) => ctx.id(r)), teamIds: teams.map((t) => ctx.id(t)), ...(wipe ? { secrets: Object.fromEntries(fields.filter((f) => f.secret).map((f) => [f.id, ''])) } : {}) });
      if ((wipe || !old.secret) && fields.some((f) => f.secret)) ctx.warn('note', tr('Подключение «{name}»: впишите ключи и нажмите «Проверить» в «Настройках», «Каналы»', { name: b.name }));
    },
    archive: (ctx, id) => ctx.call('DELETE', `/channels/accounts/${id}`),
    async restore(ctx, id) {
      await ctx.call('POST', `/channels/accounts/${id}/restore`);
    },
  }),
);
