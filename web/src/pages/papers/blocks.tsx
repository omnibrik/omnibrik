// Настройки каждого блока шаблона.
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { isCovered, kindOf, SYSTEM_FIELDS, type FieldDef } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { BLOCKS, CODE_TYPES, tableChoices, tableName, type Align, type PaperBlock, type PaperColumn, type PaperSide, type RowsOf } from '@crm/shared/papers';
import { textRefs } from '@crm/shared/process';
import { api, useGet } from '../../app/api';
import { FilterEditor } from '../../ui/FilterEditor';
import { IconButton, NumberField, Segmented, Select, TextField, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { uid } from '../processes/model/edit';
import { Fold, Row } from './parts';
import { nameOf, PaperText, toNames, useSheet, ValueMenu, ValuePick, useValues } from './values';

type Of<K extends PaperBlock['kind']> = Extract<PaperBlock, { kind: K }>;
type Set<K extends PaperBlock['kind']> = (p: Partial<Of<K>>) => void;
export interface Setup {
  /** На сервере есть LibreOffice: свой файл Word можно превратить в PDF. */
  office: boolean;
  logo: 'ok' | 'none' | 'wrong';
}
export const useSetup = () => useGet<Setup>('/papers/setup', { staleTime: 60_000 }).data;

const SIDES = [
  { value: 'left' as const, name: mark('Слева'), Icon: AlignLeft }, { value: 'center' as const, name: mark('По центру'), Icon: AlignCenter },
  { value: 'right' as const, name: mark('Справа'), Icon: AlignRight }, { value: 'justify' as const, name: mark('По ширине'), Icon: AlignJustify },
];
export function AlignPick<T extends Align | 'justify'>({ value, onChange, wide }: { value: T; onChange: (v: T) => void; /** Ещё и по ширине. */ wide?: boolean }) {
  return (
    <div className="paper-align" role="group" aria-label={tr('Где стоит')}>
      {SIDES.filter((s) => wide || s.value !== 'justify').map(({ value: v, name, Icon }) => <IconButton key={v} label={tr(name)} side="top" aria-pressed={value === v} onClick={() => onChange(v as T)}><Icon size={15} /></IconButton>)}
    </div>
  );
}
const Millimeters = ({ label, value, onChange, max = 400 }: { label: string; value: number; onChange: (n: number) => void; max?: number }) => (
  <span className="paper-mm"><NumberField label={label} min={1} max={max} value={value} onChange={onChange} /> {tr('мм')}</span>
);

/** Загружает файл и возвращает его id. */
export async function upload(file: File): Promise<string | null> {
  const form = new FormData();
  form.append('file', file);
  try {
    return (await api.post<{ id: string }>('/files', form)).id;
  } catch (e) {
    say((e as Error).message);
    return null;
  }
}

function TextBody({ b, set }: { b: Of<'text'>; set: Set<'text'> }) {
  return (
    <>
      <PaperText rich rows={5} label={tr('Текст')} placeholder={tr('Напишите текст и вставьте в него значения')} value={b.text} onChange={(text) => set({ text })} />
      <div className="paper-line">
        <AlignPick wide value={b.align} onChange={(align) => set({ align })} />
        <Select label={tr('Размер букв')} value={String(b.size)} options={[{ value: '0', label: tr('Обычные буквы') }, ...[7, 8, 9, 10, 11, 12, 14, 16, 20, 24].map((n) => ({ value: String(n), label: tr('Буквы {n}', { n }) }))]} onChange={(v) => set({ size: Number(v) })} />
      </div>
    </>
  );
}
function HeadingBody({ b, set }: { b: Of<'heading'>; set: Set<'heading'> }) {
  return (
    <>
      <PaperText label={tr('Заголовок⟨в тексте⟩')} placeholder={tr('Например, Счёт № {{Номер документа}}')} value={b.text} onChange={(text) => set({ text })} />
      <div className="paper-line">
        <AlignPick value={b.align} onChange={(align) => set({ align })} />
        <Segmented label={tr('Размер')} value={b.size} options={[{ value: 'big', label: tr('Крупный') }, { value: 'middle', label: tr('Средний') }]} onChange={(size) => set({ size })} />
      </div>
    </>
  );
}

// ——— Таблица ———

const NUMBERS = ['money', 'number'];
/** Условие, порядок: какие строки и как идут. */
export function RowsBody({ rows, set }: { rows: RowsOf; set: (p: Partial<RowsOf>) => void }) {
  const { world } = useSheet();
  const fields = [...((rows.baseId && world.base(rows.baseId)) || []), ...SYSTEM_FIELDS].filter((f) => f.type !== 'secret');
  return (
    <>
      <Row label={tr('Только строки, где')}><FilterEditor filter={rows.filter} fields={fields} empty={tr('Условий нет: войдут все связанные строки')} onChange={(filter) => set({ filter })} /></Row>
      <Row label={tr('Порядок строк')}>
        <Select label={tr('Порядок строк')} value={rows.order || '-'} options={[{ value: '-', label: tr('Как создавали') }, ...fields.filter((f) => !['file', 'link', 'multi'].includes(kindOf(f)) && !isCovered(f)).map((f) => ({ value: f.id, label: f.name }))]} onChange={(v) => set({ order: v === '-' ? '' : v })} />
        <Toggle on={rows.desc} onChange={(desc) => set({ desc })}>{tr('В обратном порядке')}</Toggle>
      </Row>
    </>
  );
}
const columnOf = (f: Pick<FieldDef, 'name' | 'type' | 'mask'> & FieldDef, ref: string): PaperColumn => {
  const number = NUMBERS.includes(kindOf(f));
  return { id: uid('c'), title: f.name, text: `{{${ref}}}`, align: number ? 'right' : 'left', width: 0, ...(kindOf(f) === 'money' && !isCovered(f) ? { sum: true } : {}) };
};
function ColumnBody({ c, rows, set }: { c: PaperColumn; rows: RowsOf; set: (p: Partial<PaperColumn>) => void }) {
  const values = useValues(rows);
  const tokens = textRefs(c.text);
  const one = tokens.length === 1 && c.text.trim() === `{{${tokens[0]}}}` ? values.find((v) => v.ref === tokens[0]) : undefined;
  const adds = !!one && NUMBERS.includes(kindOf(one.field)) && !isCovered(one.field);
  return (
    <>
      <Row label={tr('Заголовок столбца')}><TextField label={tr('Заголовок столбца')} value={c.title} onChange={(title) => set({ title })} /></Row>
      <Row label={tr('Что в ячейке')}><PaperText item={rows} label={tr('Что в ячейке')} value={c.text} onChange={(text) => set({ text })} /></Row>
      <div className="paper-line">
        <AlignPick value={c.align} onChange={(align) => set({ align })} />
        <Select label={tr('Ширина столбца')} value={String(c.width)} options={[{ value: '0', label: tr('Ширина по тексту') }, ...[5, 10, 15, 20, 25, 30, 40, 50, 60, 70].map((n) => ({ value: String(n), label: tr('Ширина {n}%', { n }) })), ...(c.width && ![5, 10, 15, 20, 25, 30, 40, 50, 60, 70].includes(c.width) ? [{ value: String(c.width), label: tr('Ширина {n}%', { n: c.width }) }] : [])]} onChange={(v) => set({ width: Number(v) })} />
      </div>
      {(adds || c.sum) && <Toggle on={!!c.sum} onChange={(on) => set({ sum: on || undefined })}>{tr('Сложить в строке итога')}</Toggle>}
    </>
  );
}
function TableBody({ b, set }: { b: Of<'table'>; set: Set<'table'> }) {
  const { def, world } = useSheet();
  const [open, setOpen] = useState<string | null>(null);
  const values = useValues(b.rows);
  const choices = tableChoices(def, world);
  const key = (r: Pick<RowsOf, 'from' | 'baseId' | 'via'>) => [r.from, r.baseId, r.via].join('|');
  const fields = values.filter((v) => v.group === 'item' && !v.ref.includes('|'));
  const pick = (k: string) => {
    const c = choices.find((x) => key(x) === k);
    if (!c || k === key(b.rows)) return;
    // Другая база: прежние столбцы и условия ей не подходят.
    const own = c.baseId === b.rows.baseId ? {} : { columns: (world.base(c.baseId!) ?? []).filter((f) => f.id !== c.via && !isCovered(f) && !f.personal && !['secret', 'file', 'multi', 'long'].includes(f.type)).slice(0, 5).map((f) => columnOf(f, `item.${f.id}`)) };
    set({ rows: { ...b.rows, from: c.from, baseId: c.baseId, via: c.via, ...(c.baseId === b.rows.baseId ? {} : { filter: { match: 'all', items: [] }, order: '' }) }, ...own });
  };
  const patch = (id: string, p: Partial<PaperColumn>) => set({ columns: b.columns.map((c) => (c.id === id ? { ...c, ...p } : c)) });
  const move = (i: number, by: -1 | 1) => {
    const next = [...b.columns];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    set({ columns: next });
  };
  if (!choices.length && !b.rows.baseId) return <p className="hint">{tr('Ни одна база не связана с этим документом. Чтобы собрать таблицу, добавьте в базу с позициями поле «Связь с базой», которое указывает сюда.')}</p>;
  return (
    <>
      <Row label={tr('Какие строки')}>
        <Select label={tr('Какие строки')} placeholder={b.rows.baseId ? tr('Связь удалена, выберите другую') : tr('Выберите связанные строки')} value={b.rows.baseId ? key(b.rows) : null} options={choices.map((c) => ({ value: key(c), label: c.name }))} onChange={pick} />
      </Row>
      {b.rows.baseId && (
        <>
          <div className="input-field">
            <span>{tr('Столбцы')}</span>
            {b.columns.length > 0 && (
              <ul className="paper-cards">
                {b.columns.map((c, i) => (
                  <Fold key={c.id} title={c.title || tr('Без заголовка')} about={toNames(c.text, values)} open={open === c.id} onOpen={() => setOpen(open === c.id ? null : c.id)}
                    acts={<><IconButton label={tr('Левее')} side="top" disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={15} /></IconButton><IconButton label={tr('Правее')} side="top" disabled={i === b.columns.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></IconButton><IconButton label={tr('Убрать столбец')} side="top" onClick={() => set({ columns: b.columns.filter((x) => x.id !== c.id) })}><X size={15} /></IconButton></>}>
                    <ColumnBody c={c} rows={b.rows} set={(p) => patch(c.id, p)} />
                  </Fold>
                ))}
              </ul>
            )}
            <ValueMenu values={fields} onPick={(v) => set({ columns: [...b.columns, columnOf(v.field, v.ref)] })}><button type="button" className="add"><Plus size={15} /> {tr('Добавить столбец')}</button></ValueMenu>
          </div>
          <Toggle on={b.numbers} onChange={(numbers) => set({ numbers })}>{tr('Нумеровать строки')}</Toggle>
          {b.columns.some((c) => c.sum) && <Row label={tr('Подпись итога')}><TextField label={tr('Подпись итога')} value={b.total} onChange={(total) => set({ total })} /></Row>}
          <RowsBody rows={b.rows} set={(p) => set({ rows: { ...b.rows, ...p } })} />
        </>
      )}
    </>
  );
}

// ——— Реквизиты ———

function SideBody({ side, name, set, onRemove }: { side: PaperSide; name: string; set: (s: PaperSide) => void; onRemove?: () => void }) {
  const values = useValues();
  const { world } = useSheet();
  const our = [{ id: 'name' }, ...(world.our ?? [])].map((f) => `our.${f.id}`).filter((ref) => values.some((v) => v.ref === ref));
  const unused = our.filter((ref) => !side.fields.some((f) => f.ref === ref));
  return (
    <fieldset className="paper-side">
      <legend>{name}</legend>
      <PaperText label={tr('Заголовок стороны')} placeholder={tr('Например, Поставщик')} value={side.title} onChange={(title) => set({ ...side, title })} />
      {side.fields.map((f, i) => (
        <div key={f.ref} className="paper-field">
          <span>
            <b>{nameOf(f.ref, values) ?? tr('Поле удалено')}</b>
            <TextField label={tr('Подпись')} placeholder={tr('Подпись как у поля')} value={f.label ?? ''} onChange={(label) => set({ ...side, fields: side.fields.map((x, k) => (k === i ? { ref: x.ref, ...(label ? { label } : {}) } : x)) })} />
          </span>
          <IconButton label={tr('Выше')} side="top" disabled={!i} onClick={() => { const next = [...side.fields]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; set({ ...side, fields: next }); }}><ArrowUp size={15} /></IconButton>
          <IconButton label={tr('Убрать')} side="top" onClick={() => set({ ...side, fields: side.fields.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
        </div>
      ))}
      <div className="row wrap">
        <ValueMenu values={values.filter((v) => !v.ref.startsWith('table.') && !side.fields.some((f) => f.ref === v.ref))} onPick={(v) => set({ ...side, fields: [...side.fields, { ref: v.ref }] })}><button type="button" className="add"><Plus size={15} /> {tr('Добавить реквизит')}</button></ValueMenu>
        {!side.fields.length && unused.length > 1 && <button type="button" className="add" onClick={() => set({ ...side, fields: unused.map((ref) => ({ ref })) })}><Plus size={15} /> {tr('Все реквизиты нашей компании')}</button>}
        {onRemove && <button type="button" className="add" onClick={onRemove}><X size={15} /> {tr('Убрать вторую сторону')}</button>}
      </div>
    </fieldset>
  );
}
function SidesBody({ b, set }: { b: Of<'sides'>; set: Set<'sides'> }) {
  return (
    <>
      <p className="hint">{tr('Пустые реквизиты в документ не попадают. Если компаний несколько, берётся та, что указана в строке или заявке')}</p>
      <SideBody side={b.left} name={tr('Слева')} set={(left) => set({ left })} />
      {b.right ? <SideBody side={b.right} name={tr('Справа')} set={(right) => set({ right })} onRemove={() => set({ right: null })} />
        : <button type="button" className="add" onClick={() => set({ right: { title: '', fields: [] } })}><Plus size={15} /> {tr('Вторая сторона')}</button>}
    </>
  );
}

// ——— Картинка и коды ———

function ImageBody({ b, set }: { b: Of<'image'>; set: Set<'image'> }) {
  const setup = useSetup();
  const [busy, setBusy] = useState(false);
  const from = b.ref !== null ? 'field' : b.file === 'logo' ? 'logo' : 'file';
  const take = async (file: File) => {
    setBusy(true);
    const id = await upload(file);
    if (id) set({ file: id, ref: null });
    setBusy(false);
  };
  return (
    <>
      <Segmented label={tr('Откуда картинка')} value={from} options={[{ value: 'logo', label: tr('Логотип') }, { value: 'file', label: tr('Свой файл') }, { value: 'field', label: tr('Из поля') }]}
        onChange={(v) => set(v === 'logo' ? { file: 'logo', ref: null } : v === 'file' ? { file: null, ref: null } : { ref: '', file: null })} />
      {from === 'logo' && setup && setup.logo !== 'ok' && <p className="hint">{setup.logo === 'none' ? tr('Логотип компании пока не загружен, поэтому блока в документе не будет. Его добавляют в «Настройках», «Система»') : tr('Логотип компании сохранён в формате, который нельзя вставить в документ. Загрузите его в PNG или JPEG')}</p>}
      {from === 'file' && (
        <div className="row">
          {b.file && <img className="paper-picture" src={`/api/files/${b.file}`} alt={tr('Картинка шаблона')} />}
          <label className="btn small">{busy ? tr('Загружаем…') : b.file ? tr('Заменить картинку') : tr('Загрузить PNG или JPEG')}<input type="file" hidden accept="image/png,image/jpeg" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void take(f); }} /></label>
        </div>
      )}
      {from === 'field' && <ValuePick types={['file']} label={tr('Поле с картинкой')} placeholder={tr('Выберите поле «Файл»')} value={b.ref || null} onChange={(ref) => set({ ref })} />}
      <div className="paper-line"><AlignPick value={b.align} onChange={(align) => set({ align })} /><span className="paper-mm">{tr('Ширина')}</span><Millimeters label={tr('Ширина картинки в миллиметрах')} value={b.width} onChange={(width) => set({ width })} /></div>
    </>
  );
}
function CodeBody({ b, set }: { b: Of<'code'>; set: Set<'code'> }) {
  return (
    <>
      <Select label={tr('Вид кода')} value={b.type} options={(Object.keys(CODE_TYPES) as (keyof typeof CODE_TYPES)[]).map((t) => ({ value: t, label: tr(CODE_TYPES[t]) }))} onChange={(type) => set({ type })} />
      <Row label={tr('Что зашифровать')}><PaperText label={tr('Что зашифровать')} placeholder={b.type === 'ean13' ? '4600000000000' : tr('Ссылка, номер или поле')} value={b.text} onChange={(text) => set({ text })} /></Row>
      <Row label={tr('Подпись под кодом')}><PaperText label={tr('Подпись под кодом')} value={b.caption} onChange={(caption) => set({ caption })} /></Row>
      <div className="paper-line"><AlignPick value={b.align} onChange={(align) => set({ align })} /><span className="paper-mm">{tr('Ширина')}</span><Millimeters label={tr('Ширина кода в миллиметрах')} value={b.size} onChange={(size) => set({ size })} /></div>
    </>
  );
}
function SignBody({ b, set }: { b: Of<'sign'>; set: Set<'sign'> }) {
  return (
    <>
      <Row label={tr('Под левой линией')}><PaperText label={tr('Под левой линией')} placeholder={tr('Например, От исполнителя')} value={b.left} onChange={(left) => set({ left })} /></Row>
      <Row label={tr('Под правой линией')}><PaperText label={tr('Под правой линией')} placeholder={tr('Пусто: подпись одна')} value={b.right} onChange={(right) => set({ right })} /></Row>
    </>
  );
}

export function BlockBody({ block, set }: { block: PaperBlock; set: (p: Partial<PaperBlock>) => void }) {
  switch (block.kind) {
    case 'heading': return <HeadingBody b={block} set={set} />;
    case 'text': return <TextBody b={block} set={set} />;
    case 'table': return <TableBody b={block} set={set} />;
    case 'sides': return <SidesBody b={block} set={set} />;
    case 'image': return <ImageBody b={block} set={set} />;
    case 'code': return <CodeBody b={block} set={set} />;
    case 'sign': return <SignBody b={block} set={set} />;
    case 'line': return <p className="hint">{tr('Тонкая линия на всю ширину. Настраивать в ней нечего.')}</p>;
    case 'break': return <p className="hint">{tr('Всё, что ниже, начнётся с новой страницы.')}</p>;
  }
}

/** Что в блоке, в одну строку. */
export function useBlockText(): (b: PaperBlock) => { title: string; about: string } {
  const { world } = useSheet();
  const values = useValues();
  const text = (t: string) => toNames(t, values).replace(/[*_#]/g, '').replace(/\s+/g, ' ').trim();
  return (b) => {
    const title = tr(BLOCKS.find((x) => x.kind === b.kind)!.name);
    switch (b.kind) {
      case 'heading':
      case 'text': return { title, about: text(b.text) || tr('Пока пусто') };
      case 'table': return { title, about: b.rows.baseId ? [tableName(b.rows, world), b.columns.map((c) => c.title).filter(Boolean).join(', ')].filter(Boolean).join(': ') : tr('Строки не выбраны') };
      case 'sides': return { title, about: [b.left, b.right].map((s) => s && (text(s.title) || nameOf(s.fields[0]?.ref ?? '', values))).filter(Boolean).join(', ') || tr('Пока пусто') };
      case 'image': return { title, about: b.ref !== null ? (nameOf(b.ref, values) ?? tr('Поле не выбрано')) : b.file === 'logo' ? tr('Логотип компании') : b.file ? tr('Свой файл') : tr('Файл не загружен') };
      case 'code': return { title, about: [tr(CODE_TYPES[b.type]), text(b.text)].filter(Boolean).join(': ') };
      case 'sign': return { title, about: [b.left, b.right].map(text).filter(Boolean).join(', ') || tr('Линия без подписи') };
      case 'line':
      case 'break': return { title, about: tr(BLOCKS.find((x) => x.kind === b.kind)!.hint) };
    }
  };
}
