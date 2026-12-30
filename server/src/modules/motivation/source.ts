// Источник отчётов «Работа сотрудников»: строка на каждого, кто работал в успешно закрытой заявке или получил за неё комиссию.
import { mark, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { can, ledFor } from '@crm/shared/rights';
import { companySql } from '../../core/access.ts';
import type { Fragment } from '../../db.ts';
import { seesSql } from '../engine/read.ts';
import { columnsOf, info, registerSource, text } from '../views/sources.ts';

const f = (x: unknown) => x as Fragment;
const NAME = mark('Работа сотрудников');
const item = () => ({ source: 'growth', of: null, name: tr(NAME), group: tr('Мотивация'), icon: 'award' });

registerSource({
  id: 'growth',
  list: async () => [item()],
  async open(db, user) {
    const sees = (await seesSql(db, user)).where;
    const main = mainCurrency() ?? undefined;
    const all = can(user.access, 'motivation');
    const near = f(db`(w.user_id = ${user.id} or u.team_id = any(${ledFor(user.access, 'growth')}::uuid[]))`);
    const money = db`(w.user_id = ${user.id} or u.team_id = any(${ledFor(user.access, 'accruals')}::uuid[]))`;
    const own = f(all ? db`(${money} or ${companySql(db, user.access, ['motivation'], db`c.company_id`)})` : money);
    const columns = columnsOf(db, user, [
      { field: { id: 'at', name: tr('Когда закрыта заявка'), type: 'datetime' }, sql: f(db`r.finished_at`) },
      { field: { id: 'user', name: tr('Сотрудник'), type: 'user' }, sql: f(db`w.user_id`) },
      { field: { id: 'team', name: tr('Команда сотрудника'), type: 'team' }, sql: f(db`u.team_id`) },
      { field: text('process', tr('Процесс'), { pick: 'process' }), sql: f(db`r.process_id`) },
      { field: text('kind', tr('Вид процесса'), { pick: 'kind' }), sql: f(db`p.kind_id`) },
      { field: text('grade', tr('Уровень сейчас'), { pick: 'grade' }), sql: f(db`(select g.grade_id from current_grades g join grade_lines l on l.id = g.line_id where g.user_id = w.user_id and g.grade_id is not null order by l.position, l.created_at limit 1)`) },
      { field: { id: 'worked', name: tr('Выполнял задачи'), type: 'bool' }, sql: f(db`w.worked`) },
      { field: { id: 'late', name: tr('С просрочкой'), type: 'bool' }, sql: f(db`w.late`) },
      { field: { id: 'returned', name: tr('Возвращали на доработку'), type: 'bool' }, sql: f(db`w.returned`) },
      // Сумма сделки это уже данные заявки: её видит только тот, кому открыта сама заявка.
      { field: { id: 'sum', name: tr('Сумма заявки'), type: 'money', currency: main }, sql: f(db`(case when ${sees} then q.main_amount end)`) },
      { field: { id: 'commission', name: tr('Комиссия'), type: 'money', currency: main }, sql: f(db`k.amount`) },
    ]);
    return {
      info: info(item(), columns, 'at'), columns, mayExport: true, everyone: all,
      from: f(db`(select x.request_id, x.user_id, bool_or(x.worked) as worked, bool_or(x.late) as late, bool_or(x.returned) as returned from (
          select t.request_id, t.done_by as user_id, true as worked, coalesce(t.done_at > t.due_at, false) as late, t.returned_with is not null as returned from tasks t where t.kind = 'task' and t.status = 'done' and t.done_by is not null
          union all select c.request_id, c.user_id, false, false, false from commissions c) x group by 1, 2) w
        join requests r on r.id = w.request_id and r.status = 'done' join processes p on p.id = r.process_id join users u on u.id = w.user_id and u.kind = 'person'
        left join request_sums q on q.request_id = r.id and q.main
        left join lateral (select sum(c.main_amount) as amount from commissions c where c.request_id = r.id and c.user_id = w.user_id and c.reversed_at is null and ${own}) k on true`),
      where: f(all ? db`true` : near), id: f(db`(w.request_id::text || ':' || w.user_id::text)`), order: f(db`r.finished_at desc, r.id, w.user_id`),
      present: async (d, ids) => {
        const pairs = ids.map((id) => id.split(':'));
        const requests = new Map((await d`select r.id, r.no, case when ${sees} then r.title end as title, ${sees} as open from requests r where r.id = any(${pairs.map((x) => x[0])}::uuid[])`).map((r) => [r.id, r]));
        const names = new Map((await d<{ id: string; name: string }[]>`select id, name from users where id = any(${pairs.map((x) => x[1])}::uuid[])`).map((x) => [x.id, x.name]));
        return new Map(ids.map((id, i) => {
          const r = requests.get(pairs[i][0]);
          return [id, { title: tr('{get}. № {no}{value}', { get: names.get(pairs[i][1]) ?? '', no: r?.no ?? '', value: r?.title ? `. ${r.title}` : '' }), link: r?.open ? `/requests/${pairs[i][0]}` : null }];
        }));
      },
    };
  },
});
