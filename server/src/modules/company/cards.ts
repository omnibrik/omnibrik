// Ссылка в сообщении становится карточкой. Решает смотрящий, а не автор: кому объект закрыт, тот видит только адрес, который и так написан.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CompanyUnread, LinkCard } from '@crm/shared/company';
import { mark, tr } from '@crm/shared/i18n';
import { articleOf } from '@crm/shared/knowledge';
import { me } from '../../core/access.ts';
import { missing } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import { requestSight } from '../engine/read.ts';
import { articleCard } from '../knowledge/access.ts';
import { unreadChats } from './chats.ts';
import { waitingNews } from './news.ts';

const STATUS: Record<string, { name: string; color: string }> = {
  active: { name: mark('В работе'), color: 'blue' }, done: { name: mark('Закончена'), color: 'green' }, failed: { name: mark('Закрыта с отказом'), color: 'red' }, cancelled: { name: mark('Отменена'), color: 'slate' }, error: { name: mark('Остановлена ошибкой'), color: 'red' },
};
const REQUEST = /^\/requests\/([0-9a-f-]{36})$/;

export default async function cards(app: FastifyInstance) {
  const { sql } = app;
  app.get('/company/card', async (req): Promise<LinkCard> => {
    const u = me(req);
    const { link } = read(z.object({ link: z.string().max(200) }), req.query);
    const id = REQUEST.exec(link)?.[1];
    if (id && z.guid().safeParse(id).success) {
      const seen = await requestSight(sql, u, id);
      if (seen) {
        const [r] = await sql`select r.status, p.name, p.icon from requests r join processes p on p.id = r.process_id where r.id = ${id}`;
        const status = STATUS[r.status] ?? STATUS.active;
        return { link, icon: r.icon, title: tr('№ {no}. {title}', { no: seen.no, title: seen.title || r.name }), about: r.name, status: { name: tr(status.name), color: status.color } };
      }
    }
    const article = articleOf(link);
    const found = article && (await articleCard(sql, u, article));
    if (found) return { link, icon: 'book-open', title: found.title, about: found.section, status: null };
    throw missing(tr('Такой страницы нет или она вам не открыта'));
  });
  app.get('/company/unread', async (req): Promise<CompanyUnread> => {
    const u = me(req);
    return { chats: await unreadChats(sql, u), news: await waitingNews(sql, u) };
  });
}
