// Что можно вставить в документ прямо сейчас: базы, процессы и реквизиты наших компаний.
import type { FieldDef } from '@crm/shared/fields';
import { paperIssues, type PaperDef, type PaperInfo, type PaperWorld } from '@crm/shared/papers';
import type { ProcessDef } from '@crm/shared/process';
import { processGrant, type Access } from '@crm/shared/rights';
import { settled } from '@crm/shared/sight';
import { requestFields } from '@crm/shared/tree';
import { processValues, type ValueInfo } from '@crm/shared/values';
import { stepName } from '../engine/steps.ts';
import type { SessionUser } from '../../core/access.ts';
import { getAction } from '../../core/actions.ts';
import { toField } from '../../core/base-fields.ts';
import { companyFields } from '../../core/companies.ts';
import type { Db } from '../../db.ts';
import { openGathered } from '../bases/common.ts';

/** Что о шаблонах должна знать проверка процесса перед публикацией. */
export async function paperInfos(db: Db, access: Access): Promise<Map<string, PaperInfo>> {
  const list = await db<{ id: string; name: string; def: PaperDef }[]>`select p.id, p.name, v.def from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.archived_at is null`;
  if (!list.length) return new Map();
  const world = await loadPaperWorld(db, access);
  // О закрытом процессе проверка сама не судит: шаг и так скажет, что шаблон сделан для другого.
  return new Map(list.map((p) => [p.id, { name: p.name, def: p.def, problems: paperIssues(p.def, world).filter((i) => !i.warn).map((i) => i.text) }]));
}

/** access null: без проверки прав, для переноса настройки. */
export async function loadPaperWorld(db: Db, access: Access | null): Promise<PaperWorld> {
  const bases = await db<{ id: string; name: string; title_field: string | null }[]>`select id, name, title_field from bases where archived_at is null order by position, created_at`;
  const fields = await db`select * from fields where archived_at is null order by position, created_at`;
  const processes = await db<{ id: string; kind_id: string; name: string; created_by: string | null; draft: ProcessDef }[]>`select id, kind_id, name, created_by, draft from processes where archived_at is null`;
  const byBase = new Map<string, FieldDef[]>(bases.map((b) => [b.id, []]));
  for (const f of fields) byBase.get(f.base_id)?.push(toField(f));
  const names = new Map(bases.map((b) => [b.id, b.name]));
  const open = new Map(processes.filter((p) => !access || p.created_by === access.userId || processGrant(access, p.id, p.kind_id).edit).map((p) => [p.id, p]));
  const values = new Map<string, ValueInfo[]>();
  const base = (id: string) => byBase.get(id);
  return {
    base, baseName: (id) => names.get(id), titleField: (id) => bases.find((b) => b.id === id)?.title_field, bases: () => bases,
    // Шаблон делают раньше, чем публикуют процесс с этим документом, поэтому берётся черновик.
    process: (id) => {
      const p = open.get(id);
      if (!p) return undefined;
      let list = values.get(id);
      if (!list) values.set(id, (list = processValues(settled(p.draft), { base, action: getAction, stepName, baseName: (x) => names.get(x), outputs: (x) => { const o = processes.find((y) => y.id === x); return o && requestFields(o.draft); } })));
      return { name: p.name, def: p.draft, values: list };
    },
    our: await companyFields(db),
    ...(access ? { access, closed: (id: string) => { const all = byBase.get(id) ?? []; const seen = new Set(openGathered({ access } as SessionUser, all).map((f) => f.id)); return all.filter((f) => !seen.has(f.id)).map((f) => f.id); } } : {}),
  };
}
