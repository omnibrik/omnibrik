// Настройка Телеграма: боты, меню, группы, что и как подробно отправлять. Плюс адрес, куда Телеграм приносит сообщения сам.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { processGrant, type Access } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import {
  BOT_KINDS, CLIENT_MENU, COMMAND, GROUP_EVENTS, MENU_KINDS, OWN_COMMANDS, STEP_EVENTS, type BotCheck, type BotKind, type BotMenuItem, type GroupEvent, type GroupRule, type MenuKind, type TelegramChoices, type TelegramPage,
} from '@crm/shared/telegram';
import { config } from '../../config.ts';
import { need } from '../../core/access.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { inside } from '../../core/inside.ts';
import { byAlphabet, inLang } from '../../core/lang.ts';
import { needOutside } from '../../core/outside.ts';
import { read } from '../../core/read.ts';
import { newToken, sameHash, sealSecret, shortId, tokenHash } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { published } from '../engine/defs.ts';
import { atomic } from '../engine/run.ts';
import { botWorks, listBots, loadBot, loadTelegram, tokenOf, type Bot } from './bots.ts';
import { closedHere, plainStep } from './gist.ts';
import { freeName, listGroups, usedBy, type Group } from './groups.ts';
import { commonCommands } from './menu.ts';
import { callApi, TelegramError, UPDATES, type TgUpdate } from './net.ts';
import { listPeople } from './people.ts';
import { later } from './queue.ts';
import { dropReader, takeUpdate } from './updates.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const fresh = { config: { fresh: true } };
const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
const item = z.object({
  id: z.string().max(40).default(''), kind: z.enum(keys<MenuKind>(MENU_KINDS)), name: z.string().trim().min(1, 'Напишите название кнопки').max(64), command: z.string().trim().toLowerCase().transform((x) => x.replace(/^\//, '')).default(''),
  roleIds: z.array(uuid).max(100).default([]), processId: uuid.nullable().default(null), reportId: uuid.nullable().default(null), text: z.string().trim().max(3500).default(''), sums: z.boolean().default(false),
});
const rule = z.object({ processId: uuid.nullable().default(null), stepIds: z.array(z.string().max(80)).max(200).default([]), events: z.array(z.enum(keys<GroupEvent>(GROUP_EVENTS))).min(1, 'Выберите, о чём писать').max(10) });
const name = z.string().trim().min(1, 'Напишите название').max(80);
const token = z.string().trim().regex(/^\d{3,20}:[\w-]{20,100}$/, 'Это не похоже на токен. BotFather присылает его после создания бота: цифры, двоеточие и длинный набор букв');
const newBot = z.object({ name: z.string().trim().max(80).default(''), kind: z.enum(keys<BotKind>(BOT_KINDS)), teamId: uuid.nullable().default(null), token: token.nullish(), take: z.boolean().default(false), greeting: z.string().trim().max(3500).default('') });
const patch = z.object({ name, teamId: uuid.nullable(), token, take: z.boolean(), mode: z.enum(['poll', 'hook']), menu: z.array(item).max(50), greeting: z.string().trim().max(3500) }).partial();
const group = z.object({ botId: uuid, name: z.string().trim().min(1, 'Напишите название').max(100), rules: z.array(rule).max(50).default([]) });

/** Веб-хук возможен, только если система открыта наружу по https. */
const hooks = (): boolean => config.secureCookies && !config.sandbox;
const tell = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'telegram' });

// ——— Проверки ———

/** Что Телеграм знает о токене. Вызывать вне транзакции. */
async function look(value: string, take: boolean, ours: string | null = null): Promise<{ tg_id: number; username: string; title: string; joins: boolean }> {
  needOutside();
  try {
    const bot = await callApi<{ id: number; username?: string; first_name?: string; can_join_groups?: boolean }>(value, 'getMe', {}, { seconds: 15 });
    const hook = await callApi<{ url?: string }>(value, 'getWebhookInfo', {}, { seconds: 15 });
    if (hook.url && hook.url !== ours) {
      const host = URL.canParse(hook.url) ? new URL(hook.url).host : '';
      if (!take) throw new AppError(409, 'taken', tr('Этот бот уже отвечает через другой сервис: {host}. Если подключить его сюда, там он работать перестанет', { host }));
      await callApi(value, 'deleteWebhook', {}, { seconds: 15 });
    }
    return { tg_id: bot.id, username: bot.username ?? '', title: bot.first_name ?? '', joins: bot.can_join_groups !== false };
  } catch (e) {
    if (e instanceof TelegramError) throw bad(e.message, e.badToken ? { token: e.message } : undefined);
    throw e;
  }
}
async function needTeam(db: Db, id: string | null | undefined): Promise<void> {
  if (id && !(await db`select 1 from teams where id = ${id} and archived_at is null`).length) throw bad('Такой команды нет', { teamId: 'Выберите команду заново' });
}
async function needFree(db: Db, b: { id?: string; name?: string; tg_id?: number | null }): Promise<void> {
  const except = b.id ?? null;
  if (b.tg_id && (await db`select 1 from telegram_bots where tg_id = ${b.tg_id} and archived_at is null and id is distinct from ${except}`).length) throw conflict('Этот бот уже подключён');
  if (b.name && (await db`select 1 from telegram_bots where lower(name) = lower(${b.name}) and archived_at is null and id is distinct from ${except}`).length) throw conflict('Бот с таким названием уже есть');
}
async function cleanMenu(db: Db, kind: BotKind, list: z.output<typeof item>[]): Promise<BotMenuItem[]> {
  const names = new Set<string>();
  const commands = new Set<string>(OWN_COMMANDS);
  const out: BotMenuItem[] = [];
  for (const x of list) {
    const at = (text: string) => bad(tr('Кнопка «{name}»: {text}', { name: x.name, text }));
    if (kind === 'client' && !CLIENT_MENU.includes(x.kind)) throw at(tr('в боте для клиентов такой быть не может'));
    if (x.name.startsWith('/')) throw at(tr('название не может начинаться с косой черты'));
    if (names.has(x.name.toLowerCase())) throw at(tr('такая уже есть'));
    names.add(x.name.toLowerCase());
    if (x.command && !COMMAND.test(x.command)) throw at(tr('команда пишется латинскими буквами, например tasks'));
    if (x.command && commands.has(x.command)) throw at(tr('команда /{command} уже занята', { command: x.command }));
    commands.add(x.command);
    if (x.kind === 'text' && !x.text) throw at(tr('напишите текст, который пришлёт бот'));
    if (x.kind === 'start') {
      const [p] = x.processId ? await db<{ is_block: boolean }[]>`select is_block from processes where id = ${x.processId} and archived_at is null` : [];
      if (!p || p.is_block) throw at(tr('выберите процесс'));
      const now = await published(db, x.processId!);
      if (kind === 'client' && now && now.def.start.kind !== 'link') throw at(tr('клиент может запустить только процесс, который начинается по ссылке'));
    }
    if (x.kind === 'report' && !(x.reportId && (await db`select 1 from reports where id = ${x.reportId} and archived_at is null`).length)) throw at(tr('выберите отчёт'));
    out.push({
      id: x.id || shortId(), kind: x.kind, name: x.name, command: x.command, roleIds: kind === 'client' ? [] : [...new Set(x.roleIds)], processId: x.kind === 'start' ? x.processId : null, reportId: x.kind === 'report' ? x.reportId : null,
      text: x.kind === 'text' ? x.text : '', sums: x.kind === 'growth' && x.sums,
    });
  }
  const roles = [...new Set(out.flatMap((x) => x.roleIds))];
  if (roles.length && (await db`select 1 from roles where id = any(${roles}::uuid[])`).length < roles.length) throw bad('Одной из ролей больше нет. Выберите роли заново');
  return out;
}
type Brief = { id: string; name: string; kind_id: string };
/** О чём бот пишет в чат, то читают все, кто там есть. Поэтому настроить это может лишь тот, кому видны все заявки процесса. */
async function needWatch(db: Db, a: Access, ids: (string | null)[]): Promise<void> {
  if (!ids.length) return;
  const all = ids.includes(null);
  const list = await db<Brief[]>`select id, name, kind_id from processes where archived_at is null and not is_block and (${all}::boolean or id = any(${ids.filter((x) => x !== null)}::uuid[]))`;
  if (!all && list.length < new Set(ids).size) throw bad('Одного из процессов больше нет. Выберите процессы заново');
  const closed = list.find((p) => processGrant(a, p.id, p.kind_id).watch !== 'all');
  if (closed) throw new AppError(403, 'forbidden', all ? tr('Вам открыты заявки не всех процессов. Выберите процессы по одному') : tr('Вам открыты не все заявки процесса «{name}», поэтому настроить отправку о нём нельзя', { name: closed.name }));
}
const cleanRules = (list: GroupRule[]): GroupRule[] => list.map((r) => ({ ...r, stepIds: r.processId && r.events.some((e) => STEP_EVENTS.includes(e)) ? [...new Set(r.stepIds)] : [], events: [...new Set(r.events)] }));
const added = (before: GroupRule[], after: GroupRule[]) => [...new Set(after.map((r) => r.processId))].filter((id) => !before.some((r) => r.processId === id));

const publishCommands = (db: Db, b: Pick<Bot, 'id' | 'kind' | 'menu'>) => later(db, b.id, null, 'setMyCommands', inLang(null, () => commonCommands(b)));

export default async function routes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/telegram', async (req): Promise<TelegramPage> => {
    need(req, 'telegram');
    return { bots: await listBots(sql), groups: await listGroups(sql), settings: await loadTelegram(sql), people: await listPeople(sql), hooks: hooks() };
  });
  app.get('/telegram/choices', async (req): Promise<TelegramChoices> => {
    const u = need(req, 'telegram');
    const processes: TelegramChoices['processes'] = [];
    for (const { id, kind_id } of await sql<Brief[]>`select id, kind_id from processes where archived_at is null and not is_block and published is not null order by name ${byAlphabet(sql)}`) {
      const p = await published(sql, id);
      if (!p) continue;
      const steps = allSteps(p.def.steps).filter((s) => s.kind === 'task' || s.kind === 'approval').map((s) => ({ id: s.id, name: plainStep(s) }));
      processes.push({ id, name: p.name, open: p.def.start.kind === 'link', closed: await closedHere(sql, p.def), watch: processGrant(u.access, id, kind_id).watch === 'all', steps });
    }
    return { processes, reports: await sql<{ id: string; name: string }[]>`select id, name from reports where archived_at is null order by name ${byAlphabet(sql)}` };
  });
  app.put('/telegram/settings', fresh, async (req) => {
    const u = need(req, 'telegram');
    const b = read(z.object({ must: z.array(z.enum(keys<NoticeKind>(NOTICES))).max(100), details: z.array(uuid).max(500) }), req.body);
    const must = [...new Set(b.must)];
    const details = [...new Set(b.details)];
    await atomic(sql, async (tx) => {
      const old = await loadTelegram(tx);
      await needWatch(tx, u.access, details.filter((id) => !old.details.includes(id)));
      await tx`insert into settings (key, value) values ('telegram', ${tx.json({ details })}) on conflict (key) do update set value = excluded.value`;
      await tx`insert into settings (key, value) values ('notices', ${tx.json({ must })}) on conflict (key) do update set value = settings.value || excluded.value`;
      const names = await tx<{ name: string }[]>`select name from processes where id = any(${details}::uuid[]) order by name`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'telegram', title: tr('Что бот пишет подробно и что обязательно'), data: { must, detailed: names.map((p) => p.name) } });
      await tell(tx);
    });
    return { ok: true };
  });

  // ——— Боты ———

  app.post('/telegram/bots', fresh, async (req) => {
    const u = need(req, 'telegram');
    const b = read(newBot, req.body);
    if (!b.token && !b.name) throw bad('Вставьте токен от BotFather', { token: 'Вставьте токен от BotFather' });
    // Занятость проверяем и до обращения к Телеграму: у чужой системы бота забирать незачем, если он всё равно не подключится.
    if (b.token) await needFree(sql, { tg_id: Number(b.token.split(':')[0]) });
    const x = b.token ? await look(b.token, b.take) : null;
    return atomic(sql, async (tx) => {
      const title = b.name || x?.title.slice(0, 80) || `@${x?.username}`;
      await needTeam(tx, b.teamId);
      await needFree(tx, { name: title, tg_id: x?.tg_id });
      const menu: BotMenuItem[] = b.kind === 'staff' ? [{ id: shortId(), kind: 'tasks', name: tr('Мои задачи'), command: 'tasks', roleIds: [], processId: null, reportId: null, text: '', sums: false }] : [];
      const [{ id }] = await tx<{ id: string }[]>`insert into telegram_bots ${tx({
        name: title, kind: b.kind, team_id: b.kind === 'staff' ? b.teamId : null, tg_id: x?.tg_id ?? null, username: x?.username ?? '', secret: b.token ? sealSecret(b.token) : null, menu: tx.json(menu as never), greeting: b.greeting, status: x ? 'ok' : 'new', seen_at: x ? new Date() : null, created_by: u.id,
      })} returning id`;
      if (x) await publishCommands(tx, { id, kind: b.kind, menu });
      await audit(tx, { userId: u.id, action: 'create', entity: 'telegram_bot', entityId: id, title, data: { kind: b.kind, username: x?.username ?? '' } });
      await tell(tx);
      return { id };
    });
  });

  app.patch('/telegram/bots/:id', async (req) => {
    const u = need(req, 'telegram');
    const { id } = read(one, req.params);
    const b = read(patch, req.body);
    // Остальные правки меняют только слова и кнопки, а эти решают, кто читает переписку.
    if (b.token !== undefined || b.teamId !== undefined || b.mode !== undefined) needFresh(req);
    const old = await loadBot(sql, id);
    // До записи: иначе человек увидит отказ, а половина правки уже сохранена.
    if (b.mode && b.mode !== old.mode) needMode(b.mode);
    const x = b.token ? await look(b.token, b.take ?? false, old.mode === 'hook' ? hookUrl(id) : null) : null;
    if (x && old.tg_id && x.tg_id !== old.tg_id) throw bad(tr('Это токен другого бота, @{name}. Подключите его как нового', { name: x.username }), { token: 'Нужен токен этого же бота' });
    await atomic(sql, async (tx) => {
      const now = await loadBot(tx, id, true);
      if (b.teamId) await needTeam(tx, b.teamId);
      await needFree(tx, { id, name: b.name, tg_id: x?.tg_id });
      const menu = b.menu ? await cleanMenu(tx, now.kind, b.menu) : now.menu;
      await tx`update telegram_bots set ${tx({
        name: b.name ?? now.name, team_id: now.kind === 'staff' && b.teamId !== undefined ? b.teamId : now.team_id, menu: tx.json(menu as never), greeting: b.greeting ?? now.greeting,
        ...(x ? { secret: sealSecret(b.token!), tg_id: x.tg_id, username: x.username, status: 'ok', error: null, fails: 0, next_poll_at: new Date(), seen_at: new Date() } : {}),
      })} where id = ${id}`;
      if (x) await tx`update telegram_jobs set next_at = now() where bot_id = ${id} and next_at > now() and notification_id is null`;
      if (x || b.menu) await publishCommands(tx, { id, kind: now.kind, menu });
      const fields = (['name', 'teamId', 'token', 'mode', 'menu', 'greeting'] as const).filter((k) => b[k] !== undefined);
      await audit(tx, { userId: u.id, action: 'change', entity: 'telegram_bot', entityId: id, title: b.name ?? now.name, data: { fields } });
      await tell(tx);
    });
    if (x) dropReader(id);
    if (b.mode && b.mode !== old.mode) await setMode(id, b.mode);
    return { ok: true };
  });

  const needMode = (mode: Bot['mode']): void => {
    needOutside();
    if (mode === 'hook' && !hooks()) throw bad('Веб-хук работает, только если CRM открыта по https. Пока бот сам спрашивает новые сообщения, ничего настраивать не нужно');
  };
  const hookUrl = (id: string) => new URL(`/api/telegram/hook/${id}`, config.publicUrl).href;
  /** Сначала запоминаем, потом говорим Телеграму: первое сообщение может прийти раньше, чем он нам ответит. */
  async function setMode(id: string, mode: Bot['mode']): Promise<void> {
    needMode(mode);
    const bot = await loadBot(sql, id);
    const value = tokenOf(bot);
    const secret = newToken();
    const set = (m: Bot['mode'], hash: Buffer | null) => sql`update telegram_bots set mode = ${m}, hook_hash = ${hash}, lease = null, lease_until = null, next_poll_at = now() where id = ${id}`;
    try {
      if (mode === 'hook') {
        await set('hook', tokenHash(secret));
        dropReader(id);
        await callApi(value, 'setWebhook', { url: hookUrl(id), secret_token: secret, allowed_updates: UPDATES, max_connections: 10 });
      } else {
        await callApi(value, 'deleteWebhook');
        await set('poll', null);
      }
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      await set(bot.mode, bot.hook_hash);
      throw bad(e.message);
    }
  }

  app.post('/telegram/bots/:id/check', async (req): Promise<BotCheck> => {
    need(req, 'telegram');
    needOutside();
    const bot = await loadBot(sql, read(one, req.params).id);
    try {
      const x = await callApi<{ username?: string; can_join_groups?: boolean }>(tokenOf(bot), 'getMe', {}, { seconds: 15 });
      const hook = await callApi<{ url?: string; last_error_message?: string; last_error_date?: number }>(tokenOf(bot), 'getWebhookInfo', {}, { seconds: 15 });
      const joins = x.can_join_groups !== false;
      if (x.username && x.username !== bot.username) await sql`update telegram_bots set username = ${x.username} where id = ${bot.id}`;
      const ours = bot.mode === 'hook' ? hookUrl(bot.id) : '';
      if ((hook.url ?? '') !== ours) return { ok: false, joins, error: bot.mode === 'hook' ? tr('Телеграм присылает сообщения не сюда. Выключите веб-хук и включите снова') : tr('Сообщения этого бота забирает другой сервис. Вставьте токен ещё раз, чтобы вернуть бота сюда') };
      const late = bot.mode === 'hook' && !!hook.last_error_date && hook.last_error_date > Date.now() / 1000 - 600;
      if (late) return { ok: false, joins, error: tr('Телеграм не может достучаться до CRM: {text}', { text: (hook.last_error_message ?? '').slice(0, 200) }) };
      await botWorks(sql, bot.id);
      await sql`update telegram_bots set next_poll_at = now() where id = ${bot.id} and next_poll_at > now()`;
      return { ok: true, joins, error: null };
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      return { ok: false, joins: true, error: e.message };
    }
  });

  app.delete('/telegram/bots/:id', fresh, async (req) => {
    const u = need(req, 'telegram');
    const { id } = read(one, req.params);
    const bot = await loadBot(sql, id);
    await atomic(sql, async (tx) => {
      const now = await loadBot(tx, id, true);
      const used = await usedBy(tx, (await tx<{ id: string }[]>`select id from telegram_groups where bot_id = ${id} and archived_at is null`).map((g) => g.id));
      if (used.length) throw conflict(tr('В группы этого бота пишут процессы: {names}. Сначала выберите там другую группу', { names: used.join(', ') }));
      // Токен отключённого бота не храним, и чужая переписка в очереди не остаётся.
      await tx`update telegram_bots set archived_at = now(), secret = null, hook_hash = null, mode = 'poll', lease = null, lease_until = null, next_update = 0, status = 'new', error = null where id = ${id}`;
      await tx`update telegram_people set bot_id = null where bot_id = ${id}`;
      for (const table of ['telegram_updates', 'telegram_jobs', 'telegram_links', 'telegram_talks']) await tx`delete from ${tx(table)} where bot_id = ${id}`;
      await audit(tx, { userId: u.id, action: 'archive', entity: 'telegram_bot', entityId: id, title: now.name });
      await tell(tx);
    });
    dropReader(id);
    if (bot.secret && bot.mode === 'hook' && !config.sandbox && !inside()?.tx) await callApi(tokenOf(bot), 'deleteWebhook', {}, { seconds: 10 }).catch(() => {});
    return { ok: true };
  });
  app.post('/telegram/bots/:id/restore', fresh, async (req) => {
    const u = need(req, 'telegram');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const [b] = await tx<Bot[]>`select * from telegram_bots where id = ${id} and archived_at is not null for update`;
      if (!b) throw missing('Такого отключённого бота нет');
      await needFree(tx, b);
      await tx`update telegram_bots set archived_at = null, next_poll_at = now(), fails = 0 where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'telegram_bot', entityId: id, title: b.name });
      await tell(tx);
    });
    return { ok: true };
  });

  // ——— Группы ———

  const needGroup = async (db: Db, id: string): Promise<Group> => {
    const [g] = await db<Group[]>`select * from telegram_groups where id = ${id} and archived_at is null for update`;
    if (!g) throw missing('Такой группы нет');
    return g;
  };
  const needStaffBot = async (db: Db, id: string): Promise<void> => {
    if ((await loadBot(db, id)).kind !== 'staff') throw bad('В группы пишут только боты для сотрудников');
  };
  const sameName = async (db: Db, title: string, except: string | null): Promise<void> => {
    if ((await freeName(db, title, except)) !== title.trim()) throw conflict('Группа с таким названием уже есть');
  };
  /** Описание группы без чата. Чат к нему выбирают потом, когда бота добавят. */
  app.post('/telegram/groups', async (req) => {
    const u = need(req, 'telegram');
    const b = read(group, req.body);
    return atomic(sql, async (tx) => {
      await needStaffBot(tx, b.botId);
      await sameName(tx, b.name, null);
      const rules = cleanRules(b.rules);
      await needWatch(tx, u.access, added([], rules));
      const [{ id }] = await tx<{ id: string }[]>`insert into telegram_groups ${tx({ bot_id: b.botId, name: b.name, rules: tx.json(rules as never), added_by: u.id })} returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'telegram_group', entityId: id, title: b.name });
      await tell(tx);
      return { id };
    });
  });
  app.patch('/telegram/groups/:id', async (req) => {
    const u = need(req, 'telegram');
    const { id } = read(one, req.params);
    const b = read(group.partial().extend({ rules: z.array(rule).max(50).optional(), /** Взять чат у другой записи: бота добавили, и чат появился отдельно. */ chatFrom: uuid.optional() }), req.body);
    await atomic(sql, async (tx) => {
      const g = await needGroup(tx, id);
      if (b.name) await sameName(tx, b.name, id);
      if (b.botId && b.botId !== g.bot_id) await needStaffBot(tx, b.botId);
      const rules = b.rules ? cleanRules(b.rules) : g.rules;
      await needWatch(tx, u.access, added(g.rules, rules));
      let chat: Partial<Group> = b.botId && b.botId !== g.bot_id ? { bot_id: b.botId, chat_id: null, title: '', gone_at: null } : {};
      if (b.chatFrom) {
        const from = await needGroup(tx, b.chatFrom);
        if (from.id === id || !from.chat_id || g.chat_id || from.rules.length || (await usedBy(tx, [from.id])).length) throw bad('Этот чат уже занят другой группой');
        await tx`delete from telegram_groups where id = ${from.id}`;
        // В чат попал тот бот, которого добавили, поэтому и писать туда будет он.
        chat = { bot_id: from.bot_id, chat_id: from.chat_id, title: from.title, gone_at: from.gone_at, added_by: from.added_by, added_name: from.added_name };
      }
      await tx`update telegram_groups set ${tx({ name: b.name ?? g.name, rules: tx.json(rules as never), ...chat })} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'telegram_group', entityId: id, title: b.name ?? g.name, data: { fields: Object.keys(b) } });
      await tell(tx);
    });
    return { ok: true };
  });
  app.delete('/telegram/groups/:id', async (req) => {
    const u = need(req, 'telegram');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const g = await needGroup(tx, id);
      const used = await usedBy(tx, [id]);
      if (used.length) throw conflict(tr('В эту группу пишут процессы: {names}. Сначала выберите там другую', { names: used.join(', ') }));
      await tx`update telegram_groups set archived_at = now() where id = ${id}`;
      await tx`delete from telegram_jobs where group_id = ${id}`;
      if (g.chat_id && !g.gone_at) await later(tx, g.bot_id, g.chat_id, 'leaveChat', { chat_id: g.chat_id });
      await audit(tx, { userId: u.id, action: 'archive', entity: 'telegram_group', entityId: id, title: g.name });
      await tell(tx);
    });
    return { ok: true };
  });
  /** Бот из чата уже вышел: чат к группе выбирают заново. */
  app.post('/telegram/groups/:id/restore', async (req) => {
    const u = need(req, 'telegram');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const [g] = await tx<Group[]>`select * from telegram_groups where id = ${id} and archived_at is not null for update`;
      if (!g) throw missing('Такой удалённой группы нет');
      await sameName(tx, g.name, id);
      await tx`update telegram_groups set archived_at = null, chat_id = null, title = '', gone_at = null where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'telegram_group', entityId: id, title: g.name });
      await tell(tx);
    });
    return { ok: true };
  });

  // ——— Веб-хук ———

  /** Адрес открыт всем, поэтому верим только секретному заголовку, который знает Телеграм. Всё остальное получает один и тот же ответ. */
  app.post('/telegram/hook/:id', { config: { public: true }, bodyLimit: 1024 * 1024 }, async (req) => {
    const id = one.safeParse(req.params);
    const [bot] = id.success && !config.sandbox ? await sql<Bot[]>`select * from telegram_bots where id = ${id.data.id} and archived_at is null and mode = 'hook'` : [];
    const given = req.headers['x-telegram-bot-api-secret-token'];
    if (!bot?.hook_hash || typeof given !== 'string' || !sameHash(tokenHash(given), bot.hook_hash)) throw new AppError(404, 'missing', 'Такого адреса нет');
    const u = req.body as TgUpdate | null;
    if (typeof u !== 'object' || u === null || !Number.isSafeInteger(u.update_id)) throw bad('Неверный запрос');
    await takeUpdate(sql, bot, u);
    return { ok: true };
  });
}
