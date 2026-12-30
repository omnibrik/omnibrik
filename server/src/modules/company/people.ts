// «Кто есть кто». Фото, руководитель и отпуск берутся оттуда же, откуда их берёт личный кабинет, контакты из карточки в базе «Сотрудники».
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BIRTH, contactField, type Colleague, type CompanySettings, type ContactMode, type MyCard } from '@crm/shared/company';
import { isEmpty, toHuman, type FieldDef, type RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { me, type SessionUser } from '../../core/access.ts';
import { forbidden } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { onShiftNow } from '../shifts/board.ts';
import { clockAt } from '../shifts/facts.ts';
import { registerSearch } from '../views/search.ts';
import { loadCompany, staffBase } from './settings.ts';

interface Card {
  shown: string[];
  birthday: boolean;
}
const FIRST: Card = { shown: [], birthday: true };
const open = (mode: ContactMode, f: FieldDef, card: Card) => mode === 'all' || (mode === 'own' && card.shown.includes(f.id));
/** ММ-ДД. Год рождения сервер не отдаёт никому. */
const dayOf = (data: RowData): string | null => (typeof data[BIRTH] === 'string' && /^\d{4}-\d{2}-\d{2}/.test(data[BIRTH] as string) ? (data[BIRTH] as string).slice(5, 10) : null);
const contactsOf = (fields: FieldDef[], s: CompanySettings) => fields.filter((f) => contactField(f) && (s.contacts[f.id] ?? 'off') !== 'off').map((f) => ({ field: f, mode: s.contacts[f.id] }));

async function colleagues(db: Db, viewer: SessionUser, only: string | null = null): Promise<Colleague[]> {
  const s = await loadCompany(db);
  const now = await onShiftNow(db, viewer);
  const duty = new Map(now.people.map((p) => [p.id, { until: p.until && clockAt(Date.parse(p.until), now.timezone) }]));
  const staff = await staffBase(db);
  const contacts = contactsOf(staff?.fields ?? [], s);
  const birthdays = s.birthdays && !!staff?.fields.some((x) => x.id === BIRTH && x.type === 'date');
  const { date: today } = zoned(new Date(), (await loadWorkdays(db)).timezone);
  const people = await db`with recursive up as (
      select u.id as user_id, t.parent_id, t.lead_id, 0 as n from users u join teams t on t.id = u.team_id
      union select up.user_id, t.parent_id, t.lead_id, up.n + 1 from teams t join up on t.id = up.parent_id where up.n < 20)
    select u.id, u.name, u.photo_id, u.team_id, u.substitute_id, u.away_until, coalesce(u.away_from <= ${today} and coalesce(u.away_until, 'infinity') >= ${today}, false) as away,
      array(select r.id from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id order by r.position) as roles,
      (select l.id from up join users l on l.id = up.lead_id and l.status = 'active' and l.id <> u.id where up.user_id = u.id order by up.n limit 1) as lead, c.shown, c.birthday
    from users u left join company_cards c on c.user_id = u.id where u.status = 'active' and u.kind = 'person' ${only ? db`and u.id = ${only}` : db``} order by u.name ${byAlphabet(db)}`;
  const rows = new Map<string, RowData>();
  if (staff && (contacts.length || birthdays)) {
    // Если карточек две, действует последняя, как и в кабинете.
    for (const r of await db`select data ->> 'st_user' as user_id, data from rows where base_id = ${staff.id} and deleted_at is null and data ? 'st_user' ${only ? db`and data ->> 'st_user' = ${only}` : db``} order by created_at`) rows.set(r.user_id, r.data);
  }
  return people.map((p): Colleague => {
    const card: Card = p.shown ? { shown: p.shown, birthday: p.birthday } : FIRST;
    const data = rows.get(p.id) ?? {};
    return {
      id: p.id, name: p.name, photo: p.photo_id, roleIds: p.roles, teamId: p.team_id, leadId: p.lead,
      contacts: contacts.filter((x) => open(x.mode, x.field, card) && !isEmpty(data[x.field.id])).map(({ field }) => ({ field: { id: field.id, name: field.name, type: field.type }, value: field.type === 'list' ? null : data[field.id], text: String(toHuman(field, data[field.id], data) ?? '') })),
      birthday: birthdays && card.birthday ? dayOf(data) : null,
      away: p.away ? { until: p.away_until, substituteId: p.substitute_id } : null,
      shift: duty.get(p.id) ?? null,
    };
  });
}
async function mine(db: Db, userId: string): Promise<MyCard> {
  const s = await loadCompany(db);
  const staff = await staffBase(db);
  const [c] = await db<Card[]>`select shown, birthday from company_cards where user_id = ${userId}`;
  const card = c ?? FIRST;
  const [row] = staff ? await db<{ data: RowData }[]>`select data from rows where base_id = ${staff.id} and deleted_at is null and data ->> 'st_user' = ${userId} order by created_at desc limit 1` : [];
  const day = row && dayOf(row.data);
  return {
    contacts: contactsOf(staff?.fields ?? [], s).filter((x) => row && !isEmpty(row.data[x.field.id])).map(({ field, mode }) => ({ field: { id: field.id, name: field.name, type: field.type }, text: String(toHuman(field, row.data[field.id], row.data) ?? ''), mode, shown: open(mode, field, card) })),
    birthday: s.birthdays && day ? { date: day, shown: card.birthday } : null,
  };
}

registerSearch({
  kind: 'colleagues', title: mark('Кто есть кто'),
  async find(db, user, words, limit) {
    // У кого открыт раздел «Сотрудники», тот находит человека там.
    if ((['users', 'teams', 'roles'] as const).some((c) => can(user.access, c))) return [];
    const like = (w: string) => `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    const list = await db`select u.id, u.name, t.name as team from users u left join teams t on t.id = u.team_id where u.status = 'active' and u.kind = 'person' and ${words.map((w, i) => db`${i ? db` and ` : db``}u.name ilike ${like(w)}`)} order by u.name limit ${limit}`;
    return list.map((u) => ({ id: u.id, title: u.name, about: u.team ?? tr('Без команды'), link: `/company/people/${u.id}`, icon: 'user' }));
  },
});

export default async function people(app: FastifyInstance) {
  const { sql } = app;
  app.get('/company/people', async (req): Promise<Colleague[]> => {
    return colleagues(sql, me(req));
  });
  app.get('/company/me', async (req): Promise<MyCard> => mine(sql, me(req).id));
  app.put('/company/me', async (req) => {
    const u = me(req);
    const b = read(z.object({ field: z.string().max(60), shown: z.boolean() }), req.body);
    const s = await loadCompany(sql);
    if (b.field === 'birthday') {
      if (!s.birthdays) throw forbidden(tr('Дни рождения в компании не показываются'));
      await sql`insert into company_cards (user_id, birthday) values (${u.id}, ${b.shown}) on conflict (user_id) do update set birthday = excluded.birthday`;
    } else {
      if (s.contacts[b.field] !== 'own') throw forbidden(tr('Это решает администратор'));
      await sql`insert into company_cards (user_id, shown) values (${u.id}, ${b.shown ? [b.field] : []}) on conflict (user_id) do update set shown = array_remove(company_cards.shown, ${b.field}) || ${b.shown ? [b.field] : []}::text[]`;
    }
    await emit(sql, 'push', { userIds: 'all', topic: 'company' });
    return mine(sql, u.id);
  });
}
