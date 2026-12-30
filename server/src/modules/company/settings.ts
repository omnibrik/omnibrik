// Настройка раздела и срок хранения переписки.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CONTACT_MODES, contactField, FIRST_CONTACTS, type CompanySettings, type CompanySetup, type ContactMode } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { need, type SessionUser } from '../../core/access.ts';
import { bad } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import { loadBase, type BaseRecord } from '../../core/rows.ts';
import type { Db, Sql } from '../../db.ts';

export async function staffBase(db: Db): Promise<BaseRecord | null> {
  const [b] = await db<{ id: string }[]>`select id from bases where key = 'staff' and archived_at is null`;
  return b ? loadBase(db, b.id) : null;
}
const MODES = Object.keys(CONTACT_MODES) as [ContactMode, ...ContactMode[]];

/** Только то, что выбрал администратор: чего здесь нет, то по умолчанию. */
export async function chosenCompany(db: Db): Promise<Partial<CompanySettings>> {
  const [s] = await db<{ value: Partial<CompanySettings> }[]>`select value from settings where key = 'company'`;
  return s?.value ?? {};
}
/** Пока процесс не выбран, поручение берётся из готового наполнения, если оно есть. */
const readyTask = async (db: Db): Promise<string | null> => (await db<{ id: string }[]>`select id from processes where key = 'assignment' and archived_at is null`)[0]?.id ?? null;
const firstMode = (id: string): ContactMode => FIRST_CONTACTS[id] ?? 'off';
export async function loadCompany(db: Db): Promise<CompanySettings> {
  const own = await chosenCompany(db);
  return { birthdays: true, common: true, keepMonths: null, ...own, contacts: { ...FIRST_CONTACTS, ...own.contacts }, taskProcessId: own.taskProcessId === undefined ? await readyTask(db) : own.taskProcessId };
}

/** Чего нет в contacts и taskProcessId, то возвращается к значению по умолчанию. */
export const companyBody = z.object({
  contacts: z.record(z.string().max(60), z.enum(MODES)), birthdays: z.boolean(), common: z.boolean(),
  keepMonths: z.number().int().min(1, 'Не меньше месяца').max(120, 'Не больше 120 месяцев').nullable(), taskProcessId: z.guid().nullable().optional(),
});
async function save(tx: Db, u: SessionUser, b: z.output<typeof companyBody>): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtextextended('settings:company', 0))`;
  const before = await loadCompany(tx);
  const fields = (await staffBase(tx))?.fields.filter(contactField) ?? [];
  const lost = Object.keys(b.contacts).find((id) => !fields.some((f) => f.id === id));
  if (lost) throw bad(tr('Одного из полей в базе «Сотрудники» больше нет, или его нельзя показывать всем. Обновите страницу'));
  if (b.taskProcessId && !(await tx`select 1 from processes where id = ${b.taskProcessId} and archived_at is null and not is_block`).length) throw bad(tr('Процесса для поручений больше нет. Выберите другой'));
  const { taskProcessId, contacts, ...rest } = b;
  const next: Partial<CompanySettings> = {
    ...rest, contacts: Object.fromEntries(Object.entries(contacts).filter(([id, m]) => m !== firstMode(id))),
    ...(taskProcessId === undefined || taskProcessId === (await readyTask(tx)) ? {} : { taskProcessId }),
  };
  await tx`insert into settings (key, value) values ('company', ${tx.json(next as never)}) on conflict (key) do update set value = excluded.value`;
  await tx`update chats set closed_at = ${b.common ? null : tx`coalesce(closed_at, now())`} where kind = 'all'`;
  await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Жизнь компании'), data: { before, after: await loadCompany(tx) } });
  for (const topic of ['chats', 'company']) await emit(tx, 'push', { userIds: 'all', topic });
}

/** Стирает сообщения чатов вместе с файлами, которые больше нигде не нужны. */
export async function eraseMessages(tx: Db, ids: string[]): Promise<void> {
  const files = (await tx<{ file_id: string }[]>`select distinct file_id from talk_files where message_id = any(${ids}::uuid[]) and own`).map((f) => f.file_id);
  await tx`delete from talk_messages where id = any(${ids}::uuid[])`;
  // Сам файл убирает общая уборка: она ещё раз проверит строки и заявки.
  await tx`update files f set used_at = null where id = any(${files}::uuid[]) and not exists (select 1 from talk_files x where x.file_id = f.id) and not exists (select 1 from client_files x where x.file_id = f.id)
    and not exists (select 1 from page_files x where x.file_id = f.id) and not exists (select 1 from guide_files x where x.file_id = f.id)`;
}
let cleaned = 0;
/** Удаляет сообщения старше выбранного срока вместе с файлами, которые больше нигде не нужны. */
export async function forget(sql: Sql, limit = 2000): Promise<number> {
  const { keepMonths } = await loadCompany(sql);
  if (!keepMonths) return 0;
  return sql.begin(async (tx) => {
    const old = await tx<{ id: string }[]>`select id from talk_messages where chat_id is not null and created_at < now() - make_interval(months => ${keepMonths}) order by created_at limit ${limit} for update skip locked`;
    if (!old.length) return 0;
    await eraseMessages(tx, old.map((m) => m.id));
    return old.length;
  }) as Promise<number>;
}
export async function forgetTick(sql: Sql): Promise<void> {
  if (Date.now() - cleaned < 600_000) return;
  cleaned = Date.now();
  while ((await forget(sql)) >= 2000);
}

export default async function settings(app: FastifyInstance) {
  const { sql } = app;
  app.get('/settings/company', async (req): Promise<CompanySetup> => {
    need(req, 'settings');
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from talk_messages where chat_id is not null`;
    return { settings: await loadCompany(sql), fields: (await staffBase(sql))?.fields.filter(contactField) ?? [], messages: n };
  });
  app.put('/settings/company', async (req) => {
    const u = need(req, 'settings');
    const b = read(companyBody, req.body);
    await sql.begin((tx) => save(tx, u, b));
    return { ok: true };
  });
}
