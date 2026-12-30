// Создать копию: настройка переносится вся, а строки по выбору.
import { useState, type FormEvent } from 'react';
import { mark, tr } from '@crm/shared/i18n';
import type { CopyBase, CopyOptions, CopyRows, CopyState } from '@crm/shared/sandbox';
import { api, useGet, useSend } from '../../../app/api';
import { Chips, Loading, NumberField, Radios } from '../../../ui/kit';

export const ROWS: Record<CopyRows, string> = { example: mark('Вымышленные строки'), real: mark('Настоящие строки без личного'), none: mark('Без строк') };

/** Какие базы взять и какой текст в них оставить как есть. */
function RealRows({ list, bases, open, onBases, onOpen }: { list: CopyBase[]; bases: string[]; open: string[]; onBases: (ids: string[]) => void; onOpen: (ids: string[]) => void }) {
  if (!list.length) return <p className="hint">{tr('Ни одну базу вам нельзя выгрузить целиком, поэтому и в копию её строки не взять. Попросите администратора.')}</p>;
  const shown = list.filter((b) => bases.includes(b.id) && b.texts.length);
  return (
    <>
      <div className="input-field"><span>{tr('Из каких баз')}</span><Chips options={list.map((b) => ({ value: b.id, label: b.name }))} value={bases} onChange={onBases} /></div>
      {shown.length > 0 && (
        <details className="copy-open">
          <summary>{tr('Какой текст оставить как есть')}</summary>
          <p className="hint">{tr('Обычный текст заменяется, потому что в нём бывают имена. Отметьте поля, где их точно нет: названия услуг, города.')}</p>
          {shown.map((b) => <div key={b.id} className="input-field"><span>{b.name}</span><Chips options={b.texts.map((f) => ({ value: f.id, label: f.name }))} value={open.filter((id) => b.texts.some((f) => f.id === id))} onChange={(ids) => onOpen([...open.filter((id) => !b.texts.some((f) => f.id === id)), ...ids])} /></div>)}
        </details>
      )}
    </>
  );
}

export function Create({ was, onCancel }: { was: CopyOptions | null; onCancel?: () => void }) {
  const { data: list } = useGet<CopyBase[]>('/copy/choices');
  const [rows, setRows] = useState<CopyRows>(was?.rows ?? 'example');
  const [limit, setLimit] = useState(was?.limit ?? 20);
  const [bases, setBases] = useState<string[] | null>(was?.bases ?? null);
  const [open, setOpen] = useState<string[]>(was?.open ?? []);
  const make = useSend(() => api.post<CopyState>('/copy', { rows, limit, ...(rows === 'real' ? { ...(bases ? { bases } : {}), open } : {}) }), { refresh: ['/copy'], onDone: onCancel });
  if (!list) return <Loading />;
  const many = <label className="row wrap copy-limit"><span>{tr('Строк в каждой базе, не больше')}</span><NumberField label={tr('Строк в каждой базе, не больше')} value={limit} max={1000} onChange={setLimit} /></label>;
  return (
    <form className="form copy-create" onSubmit={(e: FormEvent) => { e.preventDefault(); make.mutate(); }}>
      <p className="hint">{tr('В копию попадёт вся настройка: роли, базы, процессы, отчёты, меню. Сотрудников заменят учебные с теми же ролями. Не копируются пароли, ключи, секреты и загруженные файлы: логотип, картинки в инструкциях, шаблоны Word.')}</p>
      <Radios
        label={tr('Что положить в базы')} value={rows} onChange={setRows}
        options={[
          { value: 'example', label: tr(ROWS.example), hint: tr('Похожи на настоящие, но придуманы') },
          { value: 'real', label: tr(ROWS.real), hint: tr('Суммы, даты и статусы ваши, а имена, телефоны, почта и тексты заменены. Личных полей и секретов нет') },
          { value: 'none', label: tr(ROWS.none), hint: tr('Базы пустые') },
        ]}
        extra={{ example: many, real: <>{many}<RealRows list={list} bases={bases ?? list.map((b) => b.id)} open={open} onBases={setBases} onOpen={setOpen} /></> }}
      />
      <div className="row wrap">
        <button className="btn primary" disabled={make.isPending || (rows === 'real' && bases?.length === 0)}>{was ? tr('Начать заново') : tr('Создать копию')}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>{tr('Отмена')}</button>}
      </div>
      {make.error && <p className="form-error" role="alert">{make.error.message}</p>}
    </form>
  );
}
