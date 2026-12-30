// База новее программы: прежняя версия на ней портит данные, даже если на вид работает.
import { tr } from '@crm/shared/i18n';
import { AppError } from '../../core/errors.ts';
import { migrationFiles, type Sql } from '../../db.ts';
import { ownVersion } from './version.ts';

export async function needKnown(sql: Sql, dir?: string): Promise<void> {
  const [there] = await sql<{ ok: boolean }[]>`select to_regclass('public.migrations') is not null as ok`;
  if (!there.ok) return;
  const own = new Set(migrationFiles(dir));
  const odd = (await sql<{ name: string }[]>`select name from migrations order by name`).filter((m) => !own.has(m.name));
  if (odd.length) throw new AppError(409, 'future', tr('База создана более новой версией CRM, чем эта ({version}). Поставьте ту версию или восстановите копию', { version: ownVersion().version }));
}
