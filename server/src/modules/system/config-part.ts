// Откуда узнавать о новых версиях, в едином документе настройки. Остальные ответы про обновления и копии лежат в разделе choices.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { loadSource } from './source.ts';

interface Updates { source: string }
const updates = z.object({ source: z.string().trim().max(1000).default('github').describe('Откуда узнавать о новых версиях. github: выпуски проекта на GitHub. Своё хранилище на GitHub или свой файл versions.json: его адрес. Пусто: система никого не спрашивает, новую версию загружают файлом') });
registerConfigPart<Updates>({
  tables: ['settings'], key: 'updates', title: mark('Новые версии'), single: true, cap: 'settings', watch: ['/settings/system'], outside: true,
  about: mark('Откуда узнавать о новых версиях CRM. Когда обновляться, сколько хранить копий и кому сообщать, отвечают вопросы раздела choices: updateAuto, updateHours, backupDays и другие. Ключ доступа к закрытому хранилищу в документ не входит, его вписывает человек на странице «Обновления и копии».'),
  schema: updates as unknown as z.ZodType<Updates>,
  read: async ({ db }) => ({ source: await loadSource(db) }),
  diff({ before, after, name }) {
    const lines = describeProps(updates.shape as never, before as never, after as never, name);
    return lines.length ? [{ part: 'updates', path: 'updates', kind: 'change', title: tr('Новые версии'), lines }] : [];
  },
  async apply(ctx) {
    if (!same(ctx.before, ctx.after)) await ctx.call('PUT', '/settings/system', ctx.after);
  },
});
