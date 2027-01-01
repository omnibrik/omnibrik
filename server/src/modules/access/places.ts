// Где названы роль и команда, кроме процессов. Без них там останется пустое место, и люди молча потеряют доступ или обязанность.
import { tr } from '@crm/shared/i18n';
import { stays } from '../../core/base-fields.ts';
import type { Db } from '../../db.ts';

/**
 * Места, в которых сначала нужно выбрать другую роль. Убрать удалённую роль оттуда самим нельзя: пустой список ролей у ящика и у пункта меню бота
 * означает «всем», а у раздела базы знаний «никому».
 */
export async function placesOf(db: Db, roleId: string): Promise<string[]> {
  const list = await db<{ kind: string; name: string }[]>`
    select 'box' as kind, name from mailboxes where archived_at is null and ${roleId} = any(role_ids)
    union all select 'channel', name from channel_accounts where archived_at is null and ${roleId} = any(role_ids)
    union all select 'bot', name from telegram_bots where archived_at is null and strpos(menu::text, ${roleId}) > 0
    union all select 'section', name from kb_sections where archived_at is null and (readers -> 'roles' ? ${roleId} or writers -> 'roles' ? ${roleId})
    union all select distinct 'must', a.draft_title from kb_musts m join kb_articles a on a.id = m.article_id and a.archived_at is null where m.role_id = ${roleId}
    union all select 'need', name from shift_needs where archived_at is null and role_id = ${roleId}
    union all select 'news', title from news where archived_at is null and published_at is null and audience -> 'roles' ? ${roleId}
    union all select 'inbox', '' from settings where key = 'inbox' and strpos(value::text, ${roleId}) > 0
    union all select 'server', '' from settings where key = 'server' and value -> 'warn' -> 'roles' ? ${roleId}
    union all select 'report', name from reports where archived_at is null and schedule -> 'roleIds' ? ${roleId}
    union all select 'deduct', name from deductions where role_id = ${roleId}
    union all select 'slot', f.name from fields f join bases b on b.id = f.base_id and b.archived_at is null where ${stays(db)} and f.config -> 'slot' -> 'roles' ? ${roleId}
    union all select 'people', f.name from fields f join bases b on b.id = f.base_id and b.archived_at is null where ${stays(db)} and f.config -> 'people' -> 'roles' ? ${roleId}
    order by 1, 2 limit 50`;
  return list.map((x) => placeText(x.kind, x.name));
}
const placeText = (kind: string, name: string): string => {
  switch (kind) {
    case 'box': return tr('почтовый ящик «{name}»', { name });
    case 'channel': return tr('подключение «{name}» в «Каналах»', { name });
    case 'bot': return tr('меню бота «{name}»', { name });
    case 'section': return tr('раздел базы знаний «{name}»', { name });
    case 'must': return tr('обязательное чтение «{name}»', { name });
    case 'need': return tr('сколько людей нужно на смене «{name}»', { name });
    case 'news': return tr('неопубликованное объявление «{name}»', { name });
    case 'server': return tr('кому сообщать о неполадках сервера');
    case 'report': return tr('рассылка отчёта «{name}»', { name });
    case 'deduct': return tr('удержание «{name}»', { name });
    case 'slot': return tr('к кому записывают в поле «{name}»', { name });
    case 'people': return tr('кого можно выбрать в поле «{name}»', { name });
    case 'initial': return tr('начальное значение поля «{name}»', { name });
    case 'team-bot': return tr('бот «{name}»', { name });
    case 'process': return tr('процесс «{name}»', { name });
    case 'run': return tr('начатые заявки процесса «{name}»', { name });
    default: return tr('кому достаются диалоги во «Входящих»');
  }
};

/** Где названа эта команда. Из архива её работу никто бы не увидел, поле, в котором выбирают её людей, не приняло бы никого, а сами настройки перестали бы сохраняться. */
export async function teamPlaces(db: Db, teamId: string): Promise<string[]> {
  /** Исполнитель шага, запасной исполнитель, люди в поле формы, запись на время. Список команд, которым открыт процесс, сюда не входит: людей в ней уже нет. */
  const named = db`strpos(v.def::text, ${teamId}) > 0 and v.def @? ${`$.**.team ? (@ == ${JSON.stringify(teamId)})`}::jsonpath`;
  const list = await db<{ kind: string; name: string }[]>`
    select 'box' as kind, name from mailboxes where archived_at is null and ${teamId} = any(team_ids)
    union all select 'channel', name from channel_accounts where archived_at is null and ${teamId} = any(team_ids)
    union all select 'team-bot', name from telegram_bots where archived_at is null and team_id = ${teamId}
    union all select 'section', name from kb_sections where archived_at is null and (readers -> 'teams' ? ${teamId} or writers -> 'teams' ? ${teamId})
    union all select 'slot', f.name from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.archived_at is null and f.config -> 'slot' ->> 'team' = ${teamId}
    union all select 'people', f.name from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.archived_at is null and f.config -> 'people' ->> 'team' = ${teamId}
    union all select 'initial', f.name from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.archived_at is null and f.config -> 'initial' ->> 'value' = ${teamId}
    union all select 'process', p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and ${named}
    union all select distinct 'run', p.name from processes p join process_versions v on v.process_id = p.id
      where (v.version is distinct from p.published or p.archived_at is not null) and exists (select 1 from requests r where r.process_id = p.id and r.version = v.version and r.status in ('active', 'error')) and ${named}
    union all select 'news', title from news where archived_at is null and published_at is null and audience -> 'teams' ? ${teamId}
    union all select 'need', name from shift_needs where archived_at is null and team_id = ${teamId}
    union all select 'inbox', '' from settings where key = 'inbox' and strpos(value::text, ${teamId}) > 0
    order by 1, 2 limit 50`;
  return list.map((x) => placeText(x.kind, x.name));
}

/** Удалённая роль уходит и из того, что уже вышло, и из исключений в настройках: иначе их нельзя было бы даже сохранить. */
export async function forgetRole(tx: Db, roleId: string): Promise<void> {
  await tx`update news set audience = jsonb_set(audience, '{roles}', (audience -> 'roles') - ${roleId}::text) where audience -> 'roles' ? ${roleId}`;
  for (const column of ['readers', 'writers']) await tx`update kb_sections set ${tx(column)} = jsonb_set(${tx(column)}, '{roles}', (${tx(column)} -> 'roles') - ${roleId}::text) where ${tx(column)} -> 'roles' ? ${roleId}`;
  await tx`update settings set value = jsonb_set(value, '{off}', (value -> 'off') - ${roleId}::text) where key in ('time', 'learning') and value -> 'off' ? ${roleId}`;
  await tx`update settings set value = value #- array['roles', ${roleId}::text] where key = 'cabinet' and value -> 'roles' ? ${roleId}`;
}
