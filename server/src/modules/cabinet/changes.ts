// Изменения своих данных: разрешённые сохраняются сразу, остальные уходят заявкой на подтверждение. Процесс подтверждения обычный, его правят в конструкторе.
import { cabinetFields, type ChangeView } from '@crm/shared/cabinet';
import { coverValue, isCovered, isEmpty, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import type { SessionUser } from '../../core/access.ts';
import { registerAction } from '../../core/actions.ts';
import { bad, conflict, forbidden } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { checkChosen, loadBase, loadLabels, loadRow, mergeData, settleData, requireData, updateRow, type Source } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { addSeed } from '../../seed/processes.ts';
import { cardOf } from '../access/staff.ts';
import { attachFiles } from '../bases/common.ts';
import { published } from '../engine/defs.ts';
import { startRequest } from '../engine/start.ts';

export const PROCESS = 'profile_change';

/** Что записано сейчас. Скрытая часть значений остаётся скрытой. */
export async function ownValues(db: Db, userId: string): Promise<RowData> {
  const [u] = await db`select u.login, u.name, u.photo_id, u.team_id, array(select r.id from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id order by r.position) as roles,
      (with recursive up as (select id, parent_id, lead_id, 0 as n from teams where id = u.team_id union select t.id, t.parent_id, t.lead_id, up.n + 1 from teams t join up on t.id = up.parent_id where up.n < 20)
        select l.id from up join users l on l.id = up.lead_id and l.status = 'active' and l.id <> u.id order by up.n limit 1) as lead
    from users u where u.id = ${userId}`;
  return { '@photo': u.photo_id ? [u.photo_id] : null, '@name': u.name, '@login': u.login, '@roles': u.roles, '@team': u.team_id, '@lead': u.lead };
}

/** Записывает значения, на которые есть право или подтверждение: имя и фото в учётную запись, остальное в карточку. */
export async function applyProfile(tx: Db, userId: string, data: RowData, source: Source): Promise<void> {
  const { '@name': name, '@photo': photo, ...card } = data;
  const [u] = await tx`select name, photo_id from users where id = ${userId} for no key update`;
  if (photo !== undefined) {
    const id = Array.isArray(photo) ? String(photo[0] ?? '') || null : null;
    if (id) await tx`update files set used_at = now() where id = ${id}`;
    // Прежнее фото больше не нужно: его уберёт обычная уборка файлов.
    if (u.photo_id && u.photo_id !== id) await tx`update files set used_at = null where id = ${u.photo_id}`;
    await tx`update users set photo_id = ${id}, updated_at = now() where id = ${userId}`;
  }
  const row = await cardOf(tx, userId);
  const base = row && (await loadBase(tx, row.baseId));
  if (typeof name === 'string') {
    await tx`update users set name = ${name}, updated_at = now() where id = ${userId}`;
    if (base?.fields.some((f) => f.id === 'st_name' && f.type === 'text')) card.st_name = name;
  }
  if (Object.keys(card).length) {
    if (!row) throw conflict(tr('Карточки в базе «Сотрудники» у вас ещё нет. Её заводит отдел кадров'));
    await updateRow(tx, row.id, card, source);
    await attachFiles(tx, base!.fields, card);
  }
  // Значения бывают личными, поэтому в журнале только названия полей.
  await audit(tx, { userId: source.userId, action: 'change', entity: 'user', entityId: userId, title: u.name, data: { fields: Object.keys(data), ...(source.requestId ? { requestId: source.requestId } : {}) } });
  await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
  await emit(tx, 'push', { userIds: [userId], topic: 'notifications' });
  await emit(tx, 'push', { userIds: 'all', topic: 'cabinet' });
}

/** Проверяет присланное до заявки: ошибку человек видит сразу, а не после подтверждения. */
export async function checkCard(tx: Db, userId: string, data: RowData): Promise<{ data: RowData; before: RowData; fields: FieldDef[] }> {
  const row = await cardOf(tx, userId);
  if (!row) throw conflict(tr('Карточки в базе «Сотрудники» у вас ещё нет. Её заводит отдел кадров'));
  const { fields } = await loadBase(tx, row.baseId);
  const now = (await loadRow(tx, row.id)).data;
  const { clean, data: merged } = mergeData(fields, now, data);
  const { data: next, states } = settleData(fields, now, merged);
  requireData(fields.filter((f) => f.id in clean), next, states);
  await checkChosen(tx, fields, [{ before: now, data: next }], { userId });
  const changed = Object.keys(clean).filter((id) => JSON.stringify(clean[id] ?? null) !== JSON.stringify(now[id] ?? null));
  return { fields, data: Object.fromEntries(changed.map((id) => [id, clean[id]])), before: Object.fromEntries(changed.map((id) => [id, now[id] ?? null])) };
}

async function say(db: Db, f: FieldDef, value: Json | undefined, data: RowData): Promise<string> {
  if (isEmpty(value)) return tr('пусто');
  if (f.type === 'user' || f.type === 'team') return (await db<{ name: string }[]>`select name from ${db(f.type === 'user' ? 'users' : 'teams')} where id::text = ${String(value)}`)[0]?.name ?? tr('удалено');
  if (f.type === 'file' || f.type === 'link') {
    const labels = await loadLabels(db, [f], [{ [f.id]: value! }]);
    return (value as string[]).map((id) => labels[id] ?? '…').join(', ');
  }
  // Кто решает, тот должен видеть новое значение целиком. Прежнее скрытое остаётся скрытым.
  return String(toHuman(f, value!, data));
}

/** Отправляет изменения на подтверждение одной заявкой. */
export async function askChange(tx: Db, u: SessionUser, data: RowData, before: RowData, fields: FieldDef[]): Promise<string> {
  const [clash] = await tx<{ data: RowData }[]>`select c.data from profile_changes c join requests r on r.id = c.request_id and r.status in ('active', 'error') where c.user_id = ${u.id} and c.applied_at is null and c.data ?| ${Object.keys(data)} limit 1`;
  if (clash) {
    const f = fields.find((x) => x.id in clash.data && x.id in data);
    throw conflict(tr('Изменение поля «{name}» уже ждёт решения', { name: f?.name ?? '' }));
  }
  const [known] = await tx<{ id: string }[]>`select id from processes where key = ${PROCESS}`;
  // Систему собрали раньше, чем появился кабинет: готовый процесс заводится при первом изменении.
  const p = await published(tx, known?.id ?? (await addSeed(tx, PROCESS, null)), true);
  if (!p) throw conflict(tr('Изменения подтверждают процессом «Изменение данных сотрудника», а он выключен. Сообщите об этом администратору'));
  const lines: string[] = [];
  for (const f of fields.filter((x) => x.id in data)) {
    const was = isCovered(f) && !isEmpty(before[f.id]) ? String(coverValue(f, before[f.id])) : await say(tx, f, before[f.id], before);
    lines.push(tr('{name}: было «{was}», станет «{now}»', { name: f.name, was, now: await say(tx, f, data[f.id], { ...before, ...data }) }));
  }
  const files = fields.filter((f) => f.type === 'file' && f.id in data).flatMap((f) => (data[f.id] as string[] | null) ?? []);
  await attachFiles(tx, fields, data);
  const has = (id: string, type: FieldDef['type']) => p.def.form.some((f) => f.id === id && f.type === type);
  const [c] = await tx<{ id: string }[]>`insert into profile_changes (user_id, data, before) values (${u.id}, ${tx.json(data as never)}, ${tx.json(before as never)}) returning id`;
  const run = await startRequest(tx, p, {
    data: { ...(has('pc_user', 'user') ? { pc_user: u.id } : {}), ...(has('pc_text', 'long') ? { pc_text: lines.join('\n') } : {}), ...(files.length && has('pc_files', 'file') ? { pc_files: files } : {}) },
    strict: false, starterId: u.id, teamId: u.teamId, actorId: u.id, how: tr('Сотрудник меняет свои данные в личном кабинете'),
  });
  await tx`update profile_changes set request_id = ${run.id} where id = ${c.id}`;
  return run.id;
}

/** Что ждёт решения и что решили за последние две недели. */
export async function changesOf(db: Db, userId: string, names: Map<string, string>): Promise<ChangeView[]> {
  const list = await db`select c.id, c.request_id, c.data, c.applied_at, c.created_at, r.status from profile_changes c join requests r on r.id = c.request_id
    where c.user_id = ${userId} and (r.status in ('active', 'error') or r.finished_at > now() - interval '14 days') order by c.created_at desc limit 10`;
  return list.map((c) => ({
    id: c.id, requestId: c.request_id, fields: Object.keys(c.data).map((id) => names.get(id) ?? tr('Удалённое поле')), at: c.created_at.toISOString(),
    status: c.applied_at ? 'done' : ['active', 'error'].includes(c.status) ? 'waiting' : 'declined',
  }));
}

registerAction({
  id: 'profile.apply', name: mark('Изменить данные сотрудника'), cap: 'users',
  about: mark('Записывает в профиль и карточку то, что сотрудник изменил в личном кабинете и отправил на подтверждение. Работает в заявке, которую запустил кабинет. Поставьте этот шаг после подтверждения'),
  inputs: [], outputs: [{ id: 'changed', name: mark('данные изменились'), type: 'bool' }],
  async run(tx, _inputs, ctx) {
    const [c] = await tx`select * from profile_changes where request_id = ${ctx.requestId} for update`;
    if (!c) throw bad(tr('В этой заявке нет изменений. Её запускает сам сотрудник из личного кабинета'));
    if (c.applied_at) return { changed: false };
    // Правила кода важнее старой заявки: логин, роли и то, от чего зависит зарплата, этим путём не меняются.
    const [staff] = await tx<{ id: string }[]>`select id from bases where key = 'staff' and archived_at is null`;
    const allowed = cabinetFields(staff ? (await loadBase(tx, staff.id)).fields : []).filter((f) => f.modes.includes('ask')).map((f) => f.field.id);
    if (Object.keys(c.data).some((id) => !allowed.includes(id))) throw forbidden(tr('Одно из этих полей сотрудник менять не может'));
    const [{ depth }] = await tx<{ depth: number }[]>`select depth from requests where id = ${ctx.requestId}`;
    await applyProfile(tx, c.user_id, c.data, { userId: ctx.starterId, requestId: ctx.requestId, depth: depth + 1 });
    await tx`update profile_changes set applied_at = now() where id = ${c.id}`;
    return { changed: true };
  },
});
