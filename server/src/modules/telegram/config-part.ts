// Телеграм в документе настройки. Токенов, привязанных сотрудников и самих чатов в нём нет: их в каждой системе добавляют на месте.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { BOT_KINDS, GROUP_EVENTS, MENU_KINDS, type BotKind, type GroupEvent, type MenuKind } from '@crm/shared/telegram';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { collection, describeProps } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../config/registry.ts';
import { loadTelegram, type Bot } from './bots.ts';
import type { Group } from './groups.ts';

const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
const name = (max: number) => z.string().trim().min(1).max(max).describe('Название');

// ——— Боты ———

const item = z.object({
  kind: z.enum(keys<MenuKind>(MENU_KINDS)).describe('Что делает. start запускает процесс, tasks показывает мои задачи, growth мой рост и начисления, report показывает отчёт, text присылает текст. В боте для клиентов только start и text'),
  name: z.string().trim().min(1).max(64).describe('Надпись на кнопке'),
  command: z.string().max(32).default('').describe('Команда. Латиницей и без косой черты, например tasks; пусто: только кнопка'),
  roles: z.array(z.string()).default([]).describe('Кому видна. Адреса ролей, например roles.sales; пусто: всем сотрудникам'),
  process: z.string().nullable().default(null).describe('Процесс для start. Адрес, например processes.zayavka. В боте для клиентов только с запуском по ссылке'),
  report: z.string().nullable().default(null).describe('Отчёт для report. Адрес, например reports.prodazhi. Личные поля в Телеграм не уходят'),
  text: z.string().max(3500).default('').describe('Текст для text'),
  sums: z.boolean().default(false).describe('Суммы в growth. true: бот пишет суммы комиссий и начислений, а сообщения хранятся на серверах Телеграма'),
});
const bot = z.object({
  name: name(80), kind: z.enum(keys<BotKind>(BOT_KINDS)).describe('Для кого. staff: сотрудники, привязавшие свой Телеграм; client: открыт всем. После создания не меняется'),
  team: z.string().nullable().default(null).describe('Только для команды. Адрес, например teams.sales; null: для всех сотрудников'),
  greeting: z.string().max(3500).default('').describe('Приветствие. Его видит клиент, когда открывает бота'),
  menu: z.array(item).max(50).default([]).describe('Меню. Кнопки по порядку'),
});
type BotDoc = z.infer<typeof bot>;
const TOKEN = (b: string) => tr('Бот «{n}»: вставьте его токен из BotFather в «Настройках», «Телеграм»', { n: b });

const bots = collection<BotDoc>({
  // Место чтения в этой же таблице меняется всё время, поэтому под общий замок она не ставится.
  tables: [], key: 'telegramBots', title: mark('Телеграм-боты'), one: mark('Бот'), cap: 'telegram', outside: true, needs: ['teams'], watch: ['/telegram/bots'], whole: ['menu'],
  about: mark('Боты и их меню. Токенов в документе нет: после переноса человек вставляет их в «Настройках», «Телеграм». Привязанные сотрудники тоже не выгружаются.'),
  item: bot,
  objects: async (db) => (await db`select id, name, archived_at from telegram_bots order by created_at, name`).map((b) => ({ id: b.id, name: b.name, archived: !!b.archived_at })),
  async read({ db, ref }) {
    return new Map((await db<Bot[]>`select * from telegram_bots where archived_at is null`).map((b) => [b.id, {
      name: b.name, kind: b.kind, team: ref('teams', b.team_id), greeting: b.greeting,
      // Кнопка процесса или отчёта из архива ничего не открывает: другая система её не приняла бы, а вместе с ней и весь документ.
      menu: b.menu.filter((x) => (x.kind !== 'start' || ref('processes', x.processId)) && (x.kind !== 'report' || ref('reports', x.reportId)))
        .map((x) => ({ kind: x.kind, name: x.name, command: x.command, roles: x.roleIds.flatMap((id) => ref('roles', id) ?? []), process: ref('processes', x.processId), report: ref('reports', x.reportId), text: x.text, sums: x.sums })),
    }]));
  },
  async create(ctx, b) {
    const { id } = await ctx.call('POST', '/telegram/bots', { name: b.name, kind: b.kind, teamId: ctx.id(b.team), greeting: b.greeting });
    ctx.warn('note', TOKEN(b.name));
    return id;
  },
  async update(ctx, id, b) {
    const [old] = await ctx.tx<Bot[]>`select * from telegram_bots where id = ${id}`;
    if (old.kind !== b.kind) throw bad(tr('Бот «{name}»: вид бота после создания не меняется. Заведите нового', { name: b.name }));
    const teamId = ctx.id(b.team);
    await ctx.call('PATCH', `/telegram/bots/${id}`, { name: b.name, greeting: b.greeting, ...(teamId === old.team_id ? {} : { teamId }) });
    if (!old.secret) ctx.warn('note', TOKEN(b.name));
  },
  archive: (ctx, id) => ctx.call('DELETE', `/telegram/bots/${id}`),
  async restore(ctx, id) {
    await ctx.call('POST', `/telegram/bots/${id}/restore`);
  },
});
registerConfigPart<Record<string, BotDoc>>({
  ...bots,
  /** Кнопки ведут в процессы и отчёты, поэтому ставятся последними. */
  async finish(ctx) {
    for (const key of ctx.changed) {
      const b = ctx.after[key];
      if (!b || same(ctx.before[key]?.menu, b.menu)) continue;
      const menu = b.menu.map(({ roles, process, report, ...x }) => ({ ...x, roleIds: roles.map((r) => ctx.id(r)), processId: ctx.id(process), reportId: ctx.id(report) }));
      await ctx.call('PATCH', `/telegram/bots/${ctx.id(`telegramBots.${key}`)}`, { menu });
    }
  },
});

// ——— Группы ———

const rule = z.object({
  process: z.string().nullable().default(null).describe('Процесс. Адрес, например processes.zayavka; null: любой'),
  steps: z.array(z.string().max(80)).default([]).describe('Шаги. id шагов этого процесса; пусто: любой'),
  events: z.array(z.enum(keys<GroupEvent>(GROUP_EVENTS))).min(1).describe('О чём писать. started новая заявка, step пришла на шаг, step_done шаг выполнен, late срок прошёл, stuck остановилась, finished закрыта'),
});
const group = z.object({
  name: name(100), bot: z.string().describe('Бот. Адрес, например telegramBots.main; только бот для сотрудников'),
  rules: z.array(rule).max(50).default([]).describe('Правила. О каких событиях бот пишет в эту группу'),
});
type GroupDoc = z.infer<typeof group>;
/** Чат, который добавил посторонний и который никому не понадобился, частью настройки не считается. */
const known = (db: Db) => db<Group[]>`select g.* from telegram_groups g join telegram_bots b on b.id = g.bot_id and b.archived_at is null where g.archived_at is null
  and (g.rules <> '[]' or g.chat_id is null or g.added_by is not null or exists (select 1 from processes p where p.archived_at is null and p.draft::text like '%' || g.id || '%'))`;
const groups = collection<GroupDoc>({
  tables: [], key: 'telegramGroups', title: mark('Группы в Телеграме'), one: mark('Группа'), cap: 'telegram', outside: true, needs: ['telegramBots'], watch: ['/telegram/groups'], whole: ['rules'],
  about: mark('Групповые чаты, в которые пишет бот, и о чём туда писать. Сам чат в документе не хранится: бота добавляют в чат в Телеграме, и человек выбирает этот чат в «Настройках», «Телеграм».'),
  item: group,
  objects: async (db) => (await db`select id, name, archived_at from telegram_groups order by created_at, name`).map((g) => ({ id: g.id, name: g.name, archived: !!g.archived_at })),
  async read({ db, ref }: ReadContext) {
    return new Map((await known(db)).flatMap((g): [string, GroupDoc][] => {
      const at = ref('telegramBots', g.bot_id);
      // Правило об удалённом процессе уже ничего не значит, а без процесса оно относилось бы ко всем.
      const rules = g.rules.flatMap((r) => (r.processId && !ref('processes', r.processId) ? [] : [{ process: ref('processes', r.processId), steps: r.stepIds, events: r.events }]));
      return at ? [[g.id, { name: g.name, bot: at, rules }]] : [];
    }));
  },
  async create(ctx, g) {
    const { id } = await ctx.call('POST', '/telegram/groups', { name: g.name, botId: ctx.id(g.bot) });
    ctx.warn('note', tr('Группа «{name}»: добавьте бота в чат и выберите этот чат в «Настройках», «Телеграм»', { name: g.name }));
    return id;
  },
  async update(ctx, id, g) {
    await ctx.call('PATCH', `/telegram/groups/${id}`, { name: g.name, botId: ctx.id(g.bot) });
  },
  archive: (ctx, id) => ctx.call('DELETE', `/telegram/groups/${id}`),
  async restore(ctx, id) {
    await ctx.call('POST', `/telegram/groups/${id}/restore`);
  },
});
registerConfigPart<Record<string, GroupDoc>>({
  ...groups,
  async finish(ctx: ApplyContext<Record<string, GroupDoc>>) {
    for (const key of ctx.changed) {
      const g = ctx.after[key];
      if (!g || same(ctx.before[key]?.rules ?? [], g.rules)) continue;
      await ctx.call('PATCH', `/telegram/groups/${ctx.id(`telegramGroups.${key}`)}`, { rules: g.rules.map((r) => ({ processId: ctx.id(r.process), stepIds: r.steps, events: r.events })) });
    }
  },
});

// ——— Общее ———

const telegram = z.object({
  must: z.array(z.enum(keys<NoticeKind>(NOTICES))).default([]).describe('Обязательные уведомления. От этих видов сотрудник отказаться не может ни в CRM, ни в Телеграме: task, approval, late и другие'),
  details: z.array(z.string()).default([]).describe('Подробно о процессах. Адреса процессов, о которых бот пишет поля и суммы, а не только номер заявки. Сообщения хранятся на серверах Телеграма; личные и скрытые поля не уходят и тогда'),
});
registerConfigPart<z.infer<typeof telegram>>({
  tables: ['settings'], key: 'telegram', title: mark('Что бот пишет'), single: true, cap: 'telegram', outside: true, needs: ['processes'], watch: ['/telegram/settings'],
  about: mark('Какие уведомления обязательны и о каких процессах бот пишет подробно. По умолчанию в Телеграм уходят только суть и номер заявки.'),
  schema: telegram,
  async read({ db, ref }) {
    const s = await loadTelegram(db);
    return { must: s.must, details: s.details.flatMap((id) => ref('processes', id) ?? []) };
  },
  diff({ before, after, name: of }) {
    const lines = describeProps(telegram.shape, before, after, of);
    return lines.length ? [{ part: 'telegram', path: 'telegram', kind: 'change', title: tr('Что бот пишет'), lines }] : [];
  },
  async apply(ctx) {
    await ctx.call('PUT', '/telegram/settings', { must: ctx.after.must, details: ctx.after.details.map((r) => ctx.id(r)) });
  },
});
