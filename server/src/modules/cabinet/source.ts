// Источник отчётов «Рабочее время»: строка на человека и день. Часы те же, что в табеле.
import { mark, tr } from '@crm/shared/i18n';
import { can, ledFor } from '@crm/shared/rights';
import type { Fragment } from '../../db.ts';
import { columnsOf, info, registerSource } from '../views/sources.ts';

const f = (x: unknown) => x as Fragment;
const NAME = mark('Рабочее время');
const item = () => ({ source: 'worktime', of: null, name: tr(NAME), group: tr('Сотрудники'), icon: 'clock' });

registerSource({
  id: 'worktime',
  list: async (db) => ((await db`select 1 from settings where key = 'time' and (value -> 'activity' = 'true' or value -> 'shifts' = 'true')`).length ? [item()] : []),
  async open(db, user) {
    const all = can(user.access, 'time');
    const hours = (v: Fragment) => f(db`(${v}::numeric / 60)`);
    const columns = columnsOf(db, user, [
      { field: { id: 'day', name: tr('День'), type: 'date' }, sql: f(db`w.day`) },
      { field: { id: 'user', name: tr('Сотрудник'), type: 'user' }, sql: f(db`w.user_id`) },
      { field: { id: 'team', name: tr('Команда'), type: 'team' }, sql: f(db`u.team_id`) },
      { field: { id: 'hours', name: tr('Отработано'), type: 'number', unit: 'hours' }, sql: hours(f(db`coalesce(w.approved, w.minutes)`)) },
      { field: { id: 'approved', name: tr('Одобрено'), type: 'number', unit: 'hours' }, sql: hours(f(db`w.approved`)) },
      { field: { id: 'active', name: tr('Активно в системе'), type: 'number', unit: 'hours' }, sql: hours(f(db`w.active`)) },
      { field: { id: 'done', name: tr('День одобрен'), type: 'bool' }, sql: f(db`(w.approved is not null)`) },
      { field: { id: 'forgotten', name: tr('Смену закрыла система'), type: 'bool' }, sql: f(db`w.forgotten`) },
    ]);
    return {
      info: info(item(), columns, 'day'), columns, from: f(db`work_sheet w join users u on u.id = w.user_id and u.kind = 'person'`), mayExport: true, everyone: all,
      where: all ? f(db`true`) : f(db`(w.user_id = ${user.id} or u.team_id = any(${ledFor(user.access, 'time', 'hours')}::uuid[]))`),
      id: f(db`(w.user_id::text || ':' || w.day::text)`), order: f(db`w.day desc, w.user_id`),
      present: async (d, ids) => {
        const names = new Map((await d<{ id: string; name: string }[]>`select id, name from users where id = any(${ids.map((x) => x.split(':')[0])}::uuid[])`).map((x) => [x.id, x.name]));
        return new Map(ids.map((id) => { const [userId, day] = id.split(':'); return [id, { title: names.get(userId) ?? '', link: userId === user.id ? `/me/work?day=${day}` : `/me/team/${userId}?day=${day}` }]; }));
      },
    };
  },
});
