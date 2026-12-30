// Личный кабинет: профиль, фото, уведомления, пройденное обучение и настройка, кому что видно.
import { open, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BLOCK_IDS, BLOCKS, fullCabinet, MODE_IDS, type Cabinet, type CabinetSettings, type CabinetSetup, type Mode, type Passed } from '@crm/shared/cabinet';
import { typedSoFar, veiled, waitsFor } from '@crm/shared/choose';
import { coverData, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { ALWAYS, NOTICES, type NoticeKind } from '@crm/shared/notices';
import { shownGuide } from '@crm/shared/talk';
import { locate } from '@crm/shared/tree';
import { me, need, type SessionUser } from '../../core/access.ts';
import { rowLooks } from '../../core/choose.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, conflict, forbidden } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import { loadBase, loadRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { addSeed } from '../../seed/processes.ts';
import { cardOf } from '../access/staff.ts';
import { checkRefs, labelsFor, seesNear } from '../bases/common.ts';
import { filesDir, fileSeers, saveFile } from '../bases/files.ts';
import { pickBody, pickRows, type Picked } from '../bases/pick.ts';
import { loadDef } from '../engine/defs.ts';
import { atomic } from '../engine/run.ts';
import { stepName } from '../engine/steps.ts';
import { applyProfile, askChange, changesOf, checkCard, ownValues, PROCESS } from './changes.ts';
import { loadRules, needBlock, sightOf } from './rules.ts';

coverRoutes([{ none: 'Только список для выбора в своём кабинете: ничего не меняет, а подходящие строки агент видит операцией rows.choices' }, 'POST /cabinet/pick']);

const PHOTO_MAX = 5 * 1024 * 1024;

// Фото видят все сотрудники, а свои документы из карточки видит тот, кому открыто это поле в кабинете.
fileSeers.push(async (db, u, id) => {
  if ((await db`select 1 from users where photo_id = ${id}`).length) return true;
  const card = await cardOf(db, u.id);
  if (!card) return false;
  const sight = await sightOf(db, u.roleIds);
  const shown = sight.fields.filter((f) => f.field.type === 'file' && !f.field.id.startsWith('@') && sight.modes.find((m) => m.id === f.field.id)?.mode !== 'hidden').map((f) => f.field.id);
  const { data } = await loadRow(db, card.id);
  return shown.some((f) => Array.isArray(data[f]) && (data[f] as string[]).includes(id));
});

async function cabinet(db: Db, u: SessionUser): Promise<Cabinet> {
  const s = await sightOf(db, u.roleIds);
  const card = await cardOf(db, u.id);
  const all: RowData = { ...(card ? (await loadRow(db, card.id)).data : {}), ...(await ownValues(db, u.id)) };
  const shown = s.modes.flatMap((m) => {
    const f = s.fields.find((x) => x.field.id === m.id)!;
    return m.mode === 'hidden' ? [] : [{ field: f.field.id.startsWith('@') ? { ...f.field, name: tr(f.field.name) } : f.field, mode: !card && !f.field.id.startsWith('@') ? ('view' as Mode) : m.mode }];
  });
  const fields = shown.map((x) => x.field);
  // Валюта суммы нужна, чтобы её показать, но сама по себе она поле и может быть скрыта: тогда не показываем и сумму.
  const closed = new Set(fields.filter((f) => f.currencyField && !fields.some((x) => x.id === f.currencyField)).map((f) => f.id));
  const open = shown.filter((x) => !closed.has(x.field.id));
  const values = coverData(open.map((x) => x.field), Object.fromEntries(open.filter((x) => all[x.field.id] != null).map((x) => [x.field.id, all[x.field.id]])));
  const [{ muted, must }] = await db<{ muted: NoticeKind[]; must: NoticeKind[] | null }[]>`select muted, (select value -> 'must' from settings where key = 'notices') as must from users where id = ${u.id}`;
  return {
    // Условие, по которому отбирают строки для выбора, наружу не идёт: в нём бывают поля и значения, которых человек не видит.
    blocks: s.blocks.filter((b) => b.mode !== 'hidden'), fields: open.map((x) => ({ ...x, field: veiled([x.field])[0] })), values, labels: await labelsFor(db, u, open.map((x) => x.field).filter((f) => !f.id.startsWith('@')), [values]), card: !!card,
    changes: await changesOf(db, u.id, new Map(s.fields.map((f) => [f.field.id, f.field.id.startsWith('@') ? tr(f.field.name) : f.field.name]))), muted, must: must ?? [],
  };
}

/** Делит присланное на то, что сохранить сразу, и то, что подтверждает HR. Скрытое поле неотличимо от несуществующего. */
async function split(db: Db, u: SessionUser, data: RowData): Promise<{ now: RowData; ask: RowData; fields: FieldDef[] }> {
  const s = await sightOf(db, u.roleIds);
  const out = { now: {} as RowData, ask: {} as RowData, fields: [] as FieldDef[] };
  for (const [id, value] of Object.entries(data)) {
    const mode = s.modes.find((m) => m.id === id)?.mode ?? 'hidden';
    const f = s.fields.find((x) => x.field.id === id)?.field;
    if (!f || mode === 'hidden') throw forbidden(tr('Такого поля в вашем кабинете нет'));
    if (mode === 'view') throw forbidden(tr('Поле «{name}» вы не меняете. Обратитесь в отдел кадров', { name: id.startsWith('@') ? tr(f.name) : f.name }));
    out[mode === 'edit' ? 'now' : 'ask'][id] = value;
    out.fields.push(id.startsWith('@') ? { ...f, name: tr(f.name) } : f);
  }
  return out;
}
async function save(tx: Db, u: SessionUser, data: RowData): Promise<{ saved: number; requestId: string | null }> {
  const s = await split(tx, u, data);
  const own = await ownValues(tx, u.id);
  if ('@name' in data) {
    const name = String(data['@name'] ?? '').trim();
    if (!name || name.length > 200) throw bad(tr('Напишите имя'), { '@name': tr('От одной до двухсот букв') });
    for (const part of [s.now, s.ask]) if ('@name' in part) part['@name'] = name;
  }
  const ready = async (part: RowData): Promise<{ data: RowData; before: RowData }> => {
    const [mine, card] = [Object.entries(part).filter(([id]) => id.startsWith('@')), Object.fromEntries(Object.entries(part).filter(([id]) => !id.startsWith('@')))];
    const changed = mine.filter(([id, v]) => JSON.stringify(v ?? null) !== JSON.stringify(own[id] ?? null));
    const checked = Object.keys(card).length ? await checkCard(tx, u.id, card) : { data: {}, before: {}, fields: [] };
    await checkRefs(tx, u, checked.fields.filter((f) => f.id in checked.data), checked.data);
    return { data: { ...Object.fromEntries(changed), ...checked.data }, before: { ...Object.fromEntries(changed.map(([id]) => [id, own[id] ?? null])), ...checked.before } };
  };
  const [now, ask] = [await ready(s.now), await ready(s.ask)];
  if (Object.keys(now.data).length) await applyProfile(tx, u.id, now.data, { userId: u.id });
  const requestId = Object.keys(ask.data).length ? await askChange(tx, u, ask.data, ask.before, s.fields) : null;
  if (requestId) await emit(tx, 'push', { userIds: [u.id], topic: 'cabinet' });
  return { saved: Object.keys(now.data).length, requestId };
}

/** Тип по началу файла: расширению и заголовку доверять нельзя. SVG не принимаем, внутри может быть код. */
async function isPicture(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0);
    return buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP');
  } finally {
    await file.close();
  }
}

// ——— Настройка ———

const mode = z.enum(MODE_IDS as [Mode, ...Mode[]]);
const line = <T extends z.ZodType<string>>(id: T) => z.array(z.object({ id, mode })).max(500);
const block = z.enum(BLOCK_IDS);
const body = z.object({
  blocks: line(block), fields: line(z.string().max(60)),
  roles: z.record(z.guid(), z.object({ blocks: z.partialRecord(block, mode).default({}), fields: z.record(z.string().max(60), mode).default({}) })).default({}),
});
async function saveCabinet(tx: Db, u: SessionUser, b: z.output<typeof body>): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtextextended('settings:cabinet', 0))`;
  const { settings: before, fields } = await loadRules(tx);
  const problem = (list: { id: string; mode: Mode }[], known: (id: string) => { name: string; modes: Mode[] } | null) => {
    for (const x of list) {
      const k = known(x.id);
      if (!k) throw bad(tr('Одного из полей больше нет. Обновите страницу'));
      if (!k.modes.includes(x.mode)) throw bad(tr('«{name}»: так настроить нельзя', { name: tr(k.name) }), { [x.id]: tr('Выберите другое') });
    }
    if (new Set(list.map((x) => x.id)).size < list.length) throw bad(tr('Одно и то же указано дважды'));
  };
  const blockOf = (id: string) => BLOCKS[id as keyof typeof BLOCKS] ?? null;
  const fieldOf = (id: string) => { const f = fields.find((x) => x.field.id === id); return f ? { name: f.field.name, modes: f.modes } : null; };
  problem(b.blocks, blockOf);
  problem(b.fields, fieldOf);
  const known = new Set((await tx<{ id: string }[]>`select id from roles`).map((r) => r.id));
  for (const [id, r] of Object.entries(b.roles)) {
    if (!known.has(id)) throw bad(tr('Одной из ролей больше нет. Обновите страницу'));
    problem(Object.entries(r.blocks).map(([x, m]) => ({ id: x, mode: m! })), blockOf);
    problem(Object.entries(r.fields).map(([x, m]) => ({ id: x, mode: m })), fieldOf);
  }
  const next: CabinetSettings = fullCabinet(b as CabinetSettings, fields);
  // Пусто: вернуть всё, как в новой системе. Так документ настройки откатывает первое изменение.
  if (!b.blocks.length && !b.fields.length && !Object.keys(b.roles).length) await tx`delete from settings where key = 'cabinet'`;
  else await tx`insert into settings (key, value) values ('cabinet', ${tx.json(next as never)}) on conflict (key) do update set value = excluded.value`;
  // Кто-то должен подтверждать: готовый процесс появляется вместе с первой такой настройкой.
  const asks = [...next.fields.map((f) => f.mode), ...Object.values(next.roles).flatMap((r) => Object.values(r.fields))].includes('ask');
  if (asks && !(await tx`select 1 from processes where key = ${PROCESS}`).length) await addSeed(tx, PROCESS, null);
  await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Личный кабинет'), data: { before, after: next } });
  await emit(tx, 'push', { userIds: 'all', topic: 'cabinet' });
}

export default async function profile(app: FastifyInstance) {
  const { sql } = app;

  app.get('/cabinet', async (req) => cabinet(sql, me(req)));
  /** Какие строки человек может выбрать в поле своей карточки. */
  app.post('/cabinet/pick', async (req): Promise<Picked> => {
    const u = me(req);
    const b = read(pickBody, req.body);
    const s = await sightOf(sql, u.roleIds);
    const may = (id: string, ...modes: Mode[]) => modes.includes(s.modes.find((m) => m.id === id)?.mode ?? 'hidden');
    const card = await cardOf(sql, u.id);
    const f = s.fields.find((x) => x.field.id === b.field && x.field.type === 'link' && may(x.field.id, 'edit', 'ask'))?.field;
    if (!card || !f) throw bad(tr('Такого поля в вашем кабинете нет'));
    const row = await loadRow(sql, card.id);
    const { fields } = await loadBase(sql, card.baseId);
    const data = typedSoFar(fields, Object.fromEntries(Object.entries(b.data).filter(([id]) => may(id, 'edit', 'ask'))), row.data);
    const [look] = await rowLooks(sql, fields, [{ data, ownerId: row.ownerId, teamId: row.teamId }], { id: u.id });
    return pickRows(sql, u, f, b.q.trim(), { look, sees: seesNear(sql, u, s.fields.flatMap((x) => (may(x.field.id, 'view', 'edit', 'ask') ? [x.field] : [])), data), waits: waitsFor(f.where, 'row', fields, data) });
  });
  app.put('/cabinet/fields', async (req) => {
    const u = me(req);
    const { data } = read(z.object({ data: z.record(z.string().max(60), z.json()) }), req.body);
    // Фото приходит файлом: ссылку на чужой файл подставить нельзя.
    if ('@photo' in data) throw bad(tr('Фото загружают кнопкой'));
    return atomic(sql, (tx) => save(tx, u, data as RowData));
  });
  app.post('/cabinet/photo', async (req) => {
    const u = me(req);
    // Право проверяется до приёма файла.
    await split(sql, u, { '@photo': null });
    const part = await req.file();
    if (!part) throw bad(tr('Выберите картинку'));
    const file = await saveFile(sql, part, u.id);
    const [{ path }] = await sql<{ path: string }[]>`select path from files where id = ${file.id}`;
    const full = resolve(filesDir(), path);
    const problem = file.size > PHOTO_MAX ? tr('Фото больше 5 МБ') : (await isPicture(full)) ? null : tr('Подойдёт фото в PNG, JPG или WebP');
    if (problem) {
      await sql`delete from files where id = ${file.id}`;
      await rm(full, { force: true });
      throw bad(problem);
    }
    return atomic(sql, (tx) => save(tx, u, { '@photo': [file.id] }));
  });
  app.delete('/cabinet/photo', async (req) => {
    const u = me(req);
    return atomic(sql, (tx) => save(tx, u, { '@photo': null }));
  });

  app.put('/cabinet/notices', async (req) => {
    const u = me(req);
    const { muted } = read(z.object({ muted: z.array(z.enum(Object.keys(NOTICES) as [NoticeKind, ...NoticeKind[]])).max(100) }), req.body);
    await needBlock(sql, u, 'notices');
    if (muted.some((k) => ALWAYS.includes(k))) throw conflict(tr('О входах, правах и других важных событиях система сообщает всегда'));
    await sql`update users set muted = ${[...new Set(muted)]}, updated_at = now() where id = ${u.id}`;
    return { ok: true };
  });

  /** Какие инструкции человек прочитал. Удалённые шаги и процессы не показываются. */
  app.get('/cabinet/learning', async (req): Promise<Passed[]> => {
    const u = me(req);
    await needBlock(sql, u, 'learning');
    const list = await sql`select g.process_id, g.step_id, g.read_rev, g.read_at, p.name, p.published from guide_state g join processes p on p.id = g.process_id and p.archived_at is null and p.published is not null
      where g.user_id = ${u.id} and g.read_rev is not null order by g.read_at desc limit 300`;
    const out: Passed[] = [];
    for (const x of list) {
      const def = await loadDef(sql, x.process_id, x.published);
      const step = x.step_id ? locate(def.steps, x.step_id)?.step : null;
      const guide = shownGuide(x.step_id ? step?.guide : def.guide);
      if (guide) out.push({ processId: x.process_id, process: x.name, step: step ? stepName(step) : '', at: x.read_at.toISOString(), old: x.read_rev < guide.rev });
    }
    return out;
  });

  app.get('/settings/cabinet', async (req): Promise<CabinetSetup> => {
    need(req, 'settings');
    const { settings, fields } = await loadRules(sql);
    const [p] = await sql`select id, name, published is not null and archived_at is null as working from processes where key = ${PROCESS}`;
    return { settings, fields: fields.map(({ field, modes }) => ({ field, modes })), process: p ? { id: p.id, name: p.name, working: p.working } : null };
  });
  app.put('/settings/cabinet', async (req) => {
    const u = need(req, 'settings');
    const b = read(body, req.body);
    await sql.begin((tx) => saveCabinet(tx, u, b));
    return { ok: true };
  });
}
