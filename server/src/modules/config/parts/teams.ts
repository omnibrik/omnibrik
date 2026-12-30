// Отделы и команды. Образец обычного раздела: у остальных модулей он выглядит так же.
import { z } from 'zod';
import { mark } from '@crm/shared/i18n';
import { collection } from '../describe.ts';
import { registerConfigPart } from '../registry.ts';

const team = z.object({
  name: z.string().trim().min(1).max(100).describe('Название'),
  parent: z.string().nullable().default(null).describe('Отдел, в который входит. Адрес другой команды, например teams.sales; null: верхний уровень'),
});

registerConfigPart(
  collection<z.infer<typeof team>>({
    tables: ['teams'], key: 'teams', title: mark('Отделы и команды'), one: mark('Команда'), cap: 'teams', watch: ['/teams'],
    about: mark('Структура компании. Отдел это команда, в которую входят другие. Руководители не выгружаются: это люди.'),
    item: team,
    objects: async (db) => (await db`select id, name, archived_at from teams order by created_at, name`).map((t) => ({ id: t.id, name: t.name, archived: !!t.archived_at })),
    read: async ({ db, ref }) => new Map((await db`select id, name, parent_id from teams where archived_at is null`).map((t) => [t.id, { name: t.name, parent: ref('teams', t.parent_id) }])),
    create: async (ctx, t) => (await ctx.call('POST', '/teams', { name: t.name, parentId: ctx.id(t.parent) })).id,
    update: async (ctx, id, t) => {
      await ctx.call('PATCH', `/teams/${id}`, { name: t.name, parentId: ctx.id(t.parent) });
    },
    archive: (ctx, id) => ctx.call('POST', `/teams/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/teams/${id}/restore`);
    },
  }),
);
