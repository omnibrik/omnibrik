// «Входящие», заготовки и обучение в документе настройки.
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import type { AssignRule, InboxSettings } from '@crm/shared/talk';
import { loadInbox } from '../../core/channels.ts';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { collection, describeProps, withFields } from '../config/describe.ts';
import type { Names } from '../config/names.ts';
import { registerConfigPart, type ApplyContext } from '../config/registry.ts';

const key = z.string().max(80).nullable().default(null);
const rule = z.object({
  channels: z.array(z.string().max(40)).default([]).describe('Каналы. Например mail, telegram, whatsapp_bridge (WhatsApp с обычного номера), telegram_bridge, instagram_bridge; пусто: любой'),
  words: z.array(z.string().min(1).max(100)).default([]).describe('Слова. Хватит одного из них в сообщении; пусто: любой текст'),
  to: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('owner') }), z.object({ kind: z.literal('role'), role: z.string() }), z.object({ kind: z.literal('team'), team: z.string() }),
  ]).describe('Кому. owner: ответственному за строку клиента, role: по кругу среди сотрудников роли (адрес roles.sales), team: команде без ответственного (адрес teams.sales)'),
});
const inbox = z.object({
  base: z.string().nullable().default(null).describe('База клиентов. Адрес, например bases.clients; null: диалоги со строками не связаны'),
  phone: key.describe('Поле с телефоном. Ключ поля базы клиентов'),
  email: key.describe('Поле с почтой. Ключ поля базы клиентов'),
  nick: key.describe('Поле с ником. Ключ поля базы клиентов'),
  assign: z.enum(['manual', 'round', 'rules']).default('manual').describe('Кому достаётся новый диалог. manual: берут сами, round: по кругу среди роли role, rules: по первому подходящему правилу'),
  role: z.string().nullable().default(null).describe('Роль для распределения по кругу. Адрес, например roles.sales'),
  rules: z.array(rule).max(50).default([]).describe('Правила. Проверяются сверху вниз'),
});
type Inbox = z.infer<typeof inbox>;

const fieldId = (names: Names, baseId: string | null, k: string | null): string | null => {
  if (!k) return null;
  const f = baseId ? names.byKey(`bases/${baseId}/fields`, k) : null;
  if (!f || f.archived) throw bad(tr('Поля «{n}» в базе клиентов нет', { n: k }));
  return f.id;
};

registerConfigPart<Inbox>({
  tables: ['settings'], key: 'inbox', title: mark('Входящие'), single: true, cap: 'settings', needs: ['bases', 'roles', 'teams'], watch: ['/inbox/settings'], whole: ['rules'],
  about: mark('Переписка с клиентами: где искать клиента по телефону, почте и нику и кому достаются новые диалоги. Сами диалоги и подключённые ящики и боты сюда не входят. Кому открыты «Входящие», описывает раздел rights.'),
  schema: inbox,
  read: async ({ db, names, ref }) => {
    const s = await loadInbox(db);
    const field = (id: string | null) => (s.baseId && id ? names.key(`bases/${s.baseId}/fields`, id) : null);
    const base = ref('bases', s.baseId);
    return {
      base, phone: base && field(s.phoneField), email: base && field(s.emailField), nick: base && field(s.nickField), assign: s.assign.mode, role: ref('roles', s.assign.roleId),
      rules: s.assign.rules.flatMap((r): Inbox['rules'] => {
        if (r.to.kind === 'owner') return [{ ...r, to: r.to }];
        const at = r.to.kind === 'role' ? ref('roles', r.to.roleId) : ref('teams', r.to.teamId);
        return at ? [{ ...r, to: r.to.kind === 'role' ? { kind: 'role', role: at } : { kind: 'team', team: at } }] : [];
      }),
    };
  },
  diff({ before, after, name }) {
    const open = (x: Inbox) => withFields(x, ['phone', 'email', 'nick']);
    const lines = describeProps(inbox.shape, open(before), open(after), name);
    return lines.length ? [{ part: 'inbox', path: 'inbox', kind: 'change', title: tr('Входящие'), lines }] : [];
  },
  async apply(ctx) {
    const s = ctx.after;
    const baseId = ctx.id(s.base);
    const field = (k: string | null) => fieldId(ctx.names, baseId, k);
    await ctx.call('PUT', '/inbox/settings', {
      baseId, phoneField: field(s.phone), emailField: field(s.email), nickField: field(s.nick),
      assign: {
        mode: s.assign, roleId: ctx.id(s.role),
        rules: s.rules.map((r): AssignRule => ({ ...r, to: r.to.kind === 'owner' ? r.to : r.to.kind === 'role' ? { kind: 'role', roleId: ctx.id(r.to.role) } : { kind: 'team', teamId: ctx.id(r.to.team) } })),
      },
    } satisfies InboxSettings);
  },
});

// ——— Заготовки ———

const reply = z.object({
  name: z.string().trim().min(1).max(100).describe('Название'),
  text: z.string().trim().min(1).max(10_000).describe('Текст. Подстановки: {{name}} имя клиента, {{me}} имя сотрудника, {{client.<ключ поля>}} поле строки клиента'),
});
type Reply = z.infer<typeof reply>;
/** id полей ↔ ключи внутри подстановок. */
const turn = (text: string, fn: (id: string) => string | null) => text.replace(/\{\{\s*client\.([^{}\s]+)\s*\}\}/g, (_, x: string) => `{{client.${fn(x) ?? x}}}`);
async function inSystem(ctx: ApplyContext<Record<string, Reply>>, r: Reply): Promise<Reply> {
  const { baseId } = await loadInbox(ctx.tx);
  return { ...r, text: turn(r.text, (k) => fieldId(ctx.names, baseId, k)) };
}
registerConfigPart(
  collection<Reply>({
    tables: ['reply_templates'], key: 'replies', title: mark('Заготовки ответов'), one: mark('Заготовка'), cap: 'settings', needs: ['inbox', 'bases'], watch: ['/inbox/replies'], keyTable: 'reply_templates',
    about: mark('Готовые ответы клиентам. Если в заготовке есть поле, скрытое от сотрудника, отправить её он не сможет.'),
    item: reply,
    objects: async (db) => (await db`select id, key, name, archived_at from reply_templates order by position, created_at`).map((r) => ({ id: r.id, key: r.key, name: r.name, archived: !!r.archived_at })),
    read: async ({ db, names }) => {
      const { baseId } = await loadInbox(db);
      return new Map((await db<{ id: string; name: string; text: string }[]>`select id, name, text from reply_templates where archived_at is null`)
        .map((r) => [r.id, { name: r.name, text: turn(r.text, (id) => (baseId ? names.key(`bases/${baseId}/fields`, id) : null)) }]));
    },
    create: async (ctx, r) => (await ctx.call('POST', '/inbox/replies', await inSystem(ctx, r))).id,
    update: async (ctx, id, r) => {
      await ctx.call('PATCH', `/inbox/replies/${id}`, await inSystem(ctx, r));
    },
    archive: (ctx, id) => ctx.call('PATCH', `/inbox/replies/${id}`, { archived: true }),
    restore: async (ctx, id) => {
      await ctx.call('PATCH', `/inbox/replies/${id}`, { archived: false });
    },
    order: async (ctx, ids) => {
      await ctx.call('PUT', '/inbox/replies/order', { ids });
    },
  }),
);

// ——— Обучение ———

const learning = z.object({
  off: z.array(z.string()).default([]).describe('Роли без обучения. Адреса ролей, у которых инструкции сначала скрыты; сотрудник включает их сам в профиле. Обязательные инструкции показываются всегда'),
});
const offRoles = async (db: Db): Promise<string[]> => (await db<{ value: { off?: Json } }[]>`select value from settings where key = 'learning'`)[0]?.value.off as string[] ?? [];
registerConfigPart<z.infer<typeof learning>>({
  tables: ['settings'], key: 'learning', title: mark('Обучение'), single: true, cap: 'roles', needs: ['roles'], watch: ['/learning/settings'],
  about: mark('Кому показывать инструкции к шагам. Сами инструкции лежат в процессе, свойство guide.'),
  schema: learning,
  read: async ({ db, ref }) => ({ off: (await offRoles(db)).map((id) => ref('roles', id)).filter((x) => x !== null).sort() }),
  diff({ before, after, name }) {
    const lines = describeProps(learning.shape, before, after, name);
    return lines.length ? [{ part: 'learning', path: 'learning', kind: 'change', title: tr('Обучение'), lines }] : [];
  },
  apply: (ctx) => ctx.call('PUT', '/learning/settings', { off: ctx.after.off.map((r) => ctx.id(r)) }),
});
