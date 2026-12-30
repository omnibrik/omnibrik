// Почтовые ящики в документе настройки. Паролей в нём нет: их вписывает человек в каждой системе сам.
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import { MAIL_PRESETS, type MailServer } from '@crm/shared/mail';
import { collection, describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { loadMail, type Mailbox } from './boxes.ts';

/** Адреса известных почт: агенту не нужно искать их самому. */
const known = (kind: 'smtp' | 'imap') => MAIL_PRESETS.map((p) => `${tr(p.name)}: ${p[kind].host}, ${p[kind].port}, ${p[kind].tls}`).join('; ');
const server = z.object({ host: z.string().min(1).max(253), port: z.number().int().min(1).max(65_535), tls: z.enum(['ssl', 'start', 'none']) });
const box = z.object({
  name: z.string().trim().min(1).max(80).describe('Название'),
  address: z.string().max(320).describe('Адрес. Например info@example.com'),
  sender: z.string().max(100).default('').describe('Имя отправителя. Его видит получатель рядом с адресом'),
  login: z.string().max(320).default('').describe('Логин. Обычно совпадает с адресом, тогда пусто'),
  smtp: server.describe(later(() => tr('Сервер отправки. tls: ssl шифрование сразу, start STARTTLS, none без шифрования, только для сервера внутри своей сети. {list}. Почта Microsoft не поддержана', { list: known('smtp') }))),
  imap: server.nullable().default(null).describe(later(() => tr('Сервер приёма IMAP. null: ящик только отправляет. {list}', { list: known('imap') }))),
  checker: z.string().max(200).default('').describe(later(() => tr('Кто проверяет отправителя. Имя сервера, чьей отметке о подлинности письма верить. {list}. У своего сервера его имя. Пусто: письма никогда не считаются подтверждёнными', { list: MAIL_PRESETS.map((p) => `${tr(p.name)}: ${p.checker}`).join('; ') }))),
  roles: z.array(z.string()).default([]).describe('Роли. Кому открыт ящик, например roles.sales. Если роли и команды пустые, он открыт всем, у кого есть «Входящие»'),
  teams: z.array(z.string()).default([]).describe('Команды. Кому открыт ящик, например teams.sales'),
  hourly: z.number().int().min(1).max(10_000).default(50).describe('Писем в час. Сколько писем система отправляет сама, остальные ждут. Ответы сотрудников уходят всегда'),
});
type Box = z.infer<typeof box>;
const inSystem = (ctx: { id: (ref: string | null) => string | null }, b: Box) => {
  const { roles, teams, ...rest } = b;
  return { ...rest, roleIds: roles.map((r) => ctx.id(r)), teamIds: teams.map((t) => ctx.id(t)) };
};
const moved = (a: MailServer | null, b: MailServer | null) => !!b && a?.host !== b.host;

registerConfigPart(
  collection<Box>({
    // Место чтения в этой же таблице меняется всё время, поэтому под общий замок она не ставится.
    tables: [], key: 'mailboxes', title: mark('Почтовые ящики'), one: mark('Ящик'), cap: 'settings', outside: true, needs: ['roles', 'teams'], watch: ['/mail/boxes'], whole: ['smtp', 'imap'],
    about: mark('Ящики, через которые система отправляет и принимает письма. Паролей в документе нет: после переноса человек вписывает их в «Настройках», «Почта» и нажимает «Проверить». Список отписавшихся тоже не выгружается, это личные данные.'),
    item: box,
    objects: async (db) => (await db`select id, name, archived_at from mailboxes order by created_at, name`).map((b) => ({ id: b.id, name: b.name, archived: !!b.archived_at })),
    async read({ db, ref }) {
      const out = new Map<string, Box>();
      for (const b of await db<Mailbox[]>`select * from mailboxes where archived_at is null`) {
        out.set(b.id, {
          name: b.name, address: b.address, sender: b.sender, login: b.login === b.address ? '' : b.login, smtp: b.smtp, imap: b.imap, checker: b.checker,
          roles: b.role_ids.flatMap((id) => ref('roles', id) ?? []), teams: b.team_ids.flatMap((id) => ref('teams', id) ?? []), hourly: b.hourly,
        });
      }
      return out;
    },
    async create(ctx, b) {
      const { id } = await ctx.call('POST', '/mail/boxes', inSystem(ctx, b));
      ctx.warn('note', tr('Ящик «{name}»: впишите пароль и нажмите «Проверить» в «Настройках», «Почта»', { name: b.name }));
      return id;
    },
    async update(ctx, id, b) {
      const [old] = await ctx.tx<Mailbox[]>`select * from mailboxes where id = ${id}`;
      // Пароль от одного сервера нельзя отправить на другой, поэтому он стирается.
      const wipe = !!old.secret && (moved(old.smtp, b.smtp) || moved(old.imap, b.imap));
      await ctx.call('PATCH', `/mail/boxes/${id}`, { ...inSystem(ctx, b), ...(wipe ? { password: '' } : {}) });
      if (wipe || !old.secret) ctx.warn('note', tr('Ящик «{name}»: впишите пароль и нажмите «Проверить» в «Настройках», «Почта»', { name: b.name }));
    },
    archive: (ctx, id) => ctx.call('DELETE', `/mail/boxes/${id}`),
    async restore(ctx, id) {
      await ctx.call('POST', `/mail/boxes/${id}/restore`);
    },
  }),
);

const mail = z.object({
  system: z.string().nullable().default(null).describe('Ящик системы. С него уходят коды входа, приглашения и уведомления. Адрес, например mailboxes.info; null: такие письма не отправляются'),
  details: z.boolean().default(false).describe('Полный текст уведомлений в письмах. false: только суть и ссылка, без имён и сумм'),
});
registerConfigPart<z.infer<typeof mail>>({
  tables: ['settings'], key: 'mail', title: mark('Письма системы'), single: true, cap: 'settings', outside: true, needs: ['mailboxes'], watch: ['/mail/settings'],
  about: mark('С какого ящика система пишет сотрудникам и что попадает в такие письма.'),
  schema: mail,
  async read({ db, ref }) {
    const s = await loadMail(db);
    return { system: ref('mailboxes', s.systemBoxId), details: s.details };
  },
  diff({ before, after, name }) {
    const lines = describeProps(mail.shape, before, after, name);
    return lines.length ? [{ part: 'mail', path: 'mail', kind: 'change', title: tr('Письма системы'), lines }] : [];
  },
  async apply(ctx) {
    await ctx.call('PUT', '/mail/settings', { systemBoxId: ctx.id(ctx.after.system), details: ctx.after.details });
  },
});
