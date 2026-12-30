// Главная кабинета и карточка самого клиента.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { FieldDef, RowData } from '@crm/shared/fields';
import type { FormField } from '@crm/shared/process';
import type { PortalMe, PortalProfile } from '@crm/shared/portal';
import { loadFields } from '../../core/base-fields.ts';
import { bad, missing } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import { loadBase, loadRow, rowTitle, updateRow } from '../../core/rows.ts';
import { loadBrand } from '../brand.ts';
import { published } from '../engine/defs.ts';
import { limit, needFileField, outer, takeUpload } from '../engine/public.ts';
import { atomic } from '../engine/run.ts';
import { loadWorkdays } from '../engine/time.ts';
import { clientOf, needClient, type Client } from './session.ts';
import { canEdit, canStart, profileFields, seenAs } from './settings.ts';
import { profileValues } from './sight.ts';
import { unreadCommon } from './talk.ts';

/** Поля, которые клиент меняет сам, под теми именами, которые выбрал администратор. */
const editable = (c: Client, fields: FieldDef[]): FieldDef[] =>
  c.settings.profile.filter((p) => p.edit).flatMap((p) => { const f = profileFields(fields).find((x) => x.id === p.id); const own = f && seenAs(f, p.show); return own && canEdit(own) ? [{ ...own, name: p.name || own.name }] : []; });
const linkOf = (c: Client) => `portal:${c.rowId}`;

export default async function profile(app: FastifyInstance) {
  const { sql } = app;
  const own = { config: { public: true }, preHandler: needClient };

  app.get('/portal/me', own, async (req): Promise<PortalMe> => {
    const c = clientOf(req);
    const s = c.settings;
    const start: PortalMe['start'] = [];
    for (const x of s.processes.filter((p) => p.start)) {
      const p = await published(sql, x.id);
      if (p && canStart(p, s.baseId)) start.push({ id: p.id, name: x.name || p.name, about: x.about });
    }
    return {
      name: rowTitle(await loadBase(sql, s.baseId!), await loadRow(sql, c.rowId)), preview: c.preview, title: s.title || (await loadBrand(sql)).name, hello: s.hello, talk: s.talk, documents: s.papers.length > 0, profile: s.profile.length > 0, files: s.files, start, unread: s.talk ? await unreadCommon(sql, c) : 0, timezone: (await loadWorkdays(sql)).timezone,
    };
  });

  app.get('/portal/profile', own, async (req): Promise<PortalProfile> => {
    const c = clientOf(req);
    const fields = await loadFields(sql, c.settings.baseId!);
    const { data } = await loadRow(sql, c.rowId);
    const form = editable(c, fields);
    return { values: await profileValues(sql, c, profileFields(fields), data), form: outer(form as FormField[]), data: Object.fromEntries(form.filter((f) => f.id in data).map((f) => [f.id, data[f.id]])) };
  });
  app.post('/portal/profile/files', own, async (req) => {
    const c = clientOf(req);
    limit(`portal-file:${c.rowId}`, 20);
    needFileField(editable(c, await loadFields(sql, c.settings.baseId!)));
    return takeUpload(sql, req, linkOf(c));
  });
  app.patch('/portal/profile', own, async (req) => {
    const c = clientOf(req);
    limit(`portal-profile:${c.rowId}`, 10);
    const { data } = read(z.object({ data: z.record(z.string().max(60), z.json()) }), req.body);
    await atomic(sql, async (tx) => {
      const open = editable(c, await loadFields(tx, c.settings.baseId!));
      const { data: now } = await loadRow(tx, c.rowId);
      const patch: RowData = {};
      for (const [id, value] of Object.entries(data)) {
        const f = open.find((x) => x.id === id);
        if (!f) throw missing('Этого поля в вашей карточке нет');
        if (f.type === 'file') {
          const old = Array.isArray(now[id]) ? now[id].map(String) : [];
          const added = (Array.isArray(value) ? value.map(String) : []).filter((x) => !old.includes(x));
          const mine = added.length ? await tx`update files set used_at = coalesce(used_at, now()) where id::text = any(${added}) and id in (select file_id from link_files where token = ${linkOf(c)}) returning 1` : [];
          if (mine.length < added.length) throw bad('Проверьте заполнение полей', { [id]: 'Этот файл вам недоступен, загрузите его заново' });
        }
        patch[id] = value;
      }
      if (Object.keys(patch).length) await updateRow(tx, c.rowId, patch, { userId: null });
    });
    return { ok: true };
  });
}
