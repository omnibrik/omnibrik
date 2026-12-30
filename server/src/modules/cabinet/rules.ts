// Что кому видно в личном кабинете. Режим поля проверяют и чтение, и запись: спрятанное не приходит, а видимое не меняется прямым запросом.
import { BLOCKS, cabinetFields, cabinetFor, fullCabinet, type BlockId, type CabinetField, type CabinetSettings, type Line, type Mode } from '@crm/shared/cabinet';
import { tr } from '@crm/shared/i18n';
import { trackedBy } from '@crm/shared/worktime';
import { forbidden } from '../../core/errors.ts';
import { loadBase, type BaseRecord } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadTime } from './time.ts';

export interface Rules {
  settings: CabinetSettings;
  /** Что администратор выбрал сам. null: настройку ещё не трогали. */
  saved: Partial<CabinetSettings> | null;
  fields: CabinetField[];
  staff: BaseRecord | null;
}
export async function loadRules(db: Db): Promise<Rules> {
  const [base] = await db<{ id: string }[]>`select id from bases where key = 'staff' and archived_at is null`;
  const staff = base ? await loadBase(db, base.id) : null;
  const fields = cabinetFields(staff?.fields ?? []);
  const [s] = await db<{ value: Partial<CabinetSettings>; roles: string[] }[]>`select value, array(select id from roles) as roles from settings where key = 'cabinet'`;
  const settings = fullCabinet(s?.value, fields);
  // Правила удалённой роли ни на что не влияют, а сохранить настройку заново мешали бы.
  settings.roles = Object.fromEntries(Object.entries(settings.roles).filter(([id]) => s.roles.includes(id)));
  return { settings, saved: s?.value ?? null, fields, staff };
}

export interface Sight extends Rules {
  blocks: Line<BlockId>[];
  /** Режим каждого поля для этого человека, вместе со скрытыми. */
  modes: Line[];
}
export async function sightOf(db: Db, roleIds: string[]): Promise<Sight> {
  const rules = await loadRules(db);
  const own = cabinetFor(rules.settings, roleIds);
  // Свои часы человек видит всегда, когда их видит руководитель.
  const tracked = trackedBy(await loadTime(db), roleIds);
  const blocks = own.blocks.map((b) => (b.id === 'work' && (tracked.activity || tracked.shifts) ? { ...b, mode: 'view' as Mode } : b));
  return { ...rules, blocks, modes: own.fields };
}

/** Свои отпуск, уведомления, язык и обучение человек меняет, только если это разрешил администратор. */
export async function needBlock(db: Db, user: { roleIds: string[] }, id: BlockId, want: Mode = 'edit'): Promise<void> {
  const { blocks } = await sightOf(db, user.roleIds);
  const { mode } = blocks.find((b) => b.id === id)!;
  if (want === 'view' ? mode === 'hidden' : mode !== want) throw forbidden(tr('«{name}»: это меняет администратор', { name: tr(BLOCKS[id].name) }));
}
export async function blockMode(db: Db, user: { roleIds: string[] }, id: BlockId): Promise<Mode> {
  return (await sightOf(db, user.roleIds)).blocks.find((b) => b.id === id)!.mode;
}
