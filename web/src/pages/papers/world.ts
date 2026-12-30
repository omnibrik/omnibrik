// Что конструктор шаблонов знает о базах, процессах и реквизитах. Права при сохранении всё равно проверит сервер.
import { useMemo } from 'react';
import { cleanFilter, SYSTEM_FIELDS } from '@crm/shared/fields';
import type { PaperDef, PaperSource, PaperWorld, RowsOf } from '@crm/shared/papers';
import type { ProcessDef } from '@crm/shared/process';
import type { ValueInfo } from '@crm/shared/values';
import { useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';

type ProcessInfo = { name: string; def: ProcessDef; values: ValueInfo[] };

/** ready: поля процесса пришли, и по ним уже можно судить, что в шаблоне сломалось. */
export function usePaperWorld(source: PaperSource): { world: PaperWorld; ready: boolean } {
  const d = useDirectory();
  const me = useMe();
  const id = source.kind === 'process' ? source.processId : null;
  const process = useGet<ProcessInfo>(id && `/papers/processes/${id}`);
  const world = useMemo((): PaperWorld => ({
    base: (x) => d.base(x)?.fields, baseName: (x) => d.base(x)?.name, titleField: (x) => d.base(x)?.titleField, bases: () => d.bases, process: (x) => (x === id ? process.data : undefined), our: d.companyFields, access: me.access,
  }), [d, me.access, id, process.data]);
  return { world, ready: !id || !process.isLoading };
}

/** Число в условии во время ввода хранится строкой. Сервер ждёт готовое значение. */
export function tidy(def: PaperDef, world: PaperWorld): PaperDef {
  const rows = (t: RowsOf): RowsOf => ({ ...t, filter: cleanFilter(t.filter, [...((t.baseId && world.base(t.baseId)) || []), ...SYSTEM_FIELDS]) });
  return {
    ...def, blocks: def.blocks.map((b) => (b.kind === 'table' ? { ...b, rows: rows(b.rows) } : b)),
    word: def.word && { ...def.word, loops: def.word.loops.map((l) => ({ ...l, rows: rows(l.rows) })) },
  };
}
