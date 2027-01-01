// Что куда положить: слева пришедшее значение, справа поле формы. Внизу сразу видно, что получится.
import { Plus, Search, Wand2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { HookPreview, HookSample } from '@crm/shared/builder';
import type { FieldDef } from '@crm/shared/fields';
import { fieldFor, fitsLeaf, suggestFields, suggestTakes, WHOLE, type HookLeaf } from '@crm/shared/hook';
import { locale, tr } from '@crm/shared/i18n';
import type { FormField, HookStart, HookTake } from '@crm/shared/process';
import { api } from '../../../../app/api';
import { useDirectory } from '../../../../app/session';
import { Dialog, Field, IconButton, Select, Toggle, type Option } from '../../../../ui/kit';
import { say } from '../../../../ui/toast';
import { uid } from '../../model/edit';
import { typeName } from '../FormBuilder';
import { leafName, pathText, type HookPatch } from './HookForm';
import { headOf, insideOf, isMany, isText, isVague, pick, plainOf, rowsFrom, sourcesOf, thousands, withTake, type Way } from './model';

const MANY = 12;
const waysFor = (f: FieldDef): Option<string>[] => {
  const one = [{ value: 'first', label: tr('Первое') }, { value: 'last', label: tr('Последнее') }];
  if (f.type === 'number' || f.type === 'money') return [...one, { value: 'sum', label: tr('Сложить все') }, ...(f.type === 'number' ? [{ value: 'count', label: tr('Посчитать, сколько их') }] : [])];
  return isText(f) ? [{ value: 'join', label: tr('Все через запятую') }, ...one, { value: 'count', label: tr('Посчитать, сколько их') }] : one;
};
/** Уточнения к значению: что взять из списка, копейки или рубли, что раньше, день или месяц. */
function Ways({ field, leaf, way, many, onChange }: { field: FieldDef; leaf: HookLeaf; way: Way; many: boolean; onChange: (way: Way) => void }) {
  const set = (patch: Way) => onChange({ list: way.list, as: way.as, ...patch });
  return (
    <>
      {many && leaf.kind !== 'rows' && field.type !== 'multi' && <Select label={tr('Что взять из списка')} value={way.list ?? (isText(field) ? 'join' : 'first')} options={waysFor(field)} onChange={(list) => set({ list: list as Way['list'] })} />}
      {field.type === 'money' && <Toggle on={way.as === 'minor'} onChange={(on) => set({ as: on ? 'minor' : undefined })}>{tr('Сумма в самых мелких единицах: 1099 это 10,99')}</Toggle>}
      {(field.type === 'number' || (field.type === 'money' && way.as !== 'minor')) && leaf.vague && (
        <Select label={tr('Как читать «{text}»', { text: leaf.text })} value={thousands(field, leaf, way) ? 'whole' : 'part'} options={[{ value: 'whole', label: tr('Это тысячи: {n}', { n: Number(leaf.text.replace(/[^\d]/g, '')).toLocaleString(locale()) }) }, { value: 'part', label: tr('Это дробь: {n}', { n: (Number(leaf.text.replace(/[^\d]/g, '')) / 1000).toLocaleString(locale(), { minimumFractionDigits: 3 }) }) }]} onChange={(x) => set({ as: (x === 'whole') === (leaf.vague === ',') ? 'point' : 'comma' })} />
      )}
      {(field.type === 'date' || field.type === 'datetime') && isVague(leaf) && <Select label={tr('Что стоит первым')} value={way.as === 'mdy' ? 'mdy' : 'dmy'} options={[{ value: 'dmy', label: tr('Первым стоит день') }, { value: 'mdy', label: tr('Первым стоит месяц') }]} onChange={(as) => set({ as: as as Way['as'] })} />}
    </>
  );
}
const Example = ({ leaf }: { leaf: HookLeaf }) => (
  <small className="hook-example">{leaf.shut ? '•••' : leaf.kind === 'rows' ? tr('список, {n} {n|элемент|элемента|элементов}', { n: leaf.n ?? 0 }) : leaf.text || tr('пусто')}</small>
);

export function Mapping({ url, sample, start, form, onChange, onClose }: { url: string; sample: HookSample; start: HookStart; form: FormField[]; onChange: HookPatch; onClose: () => void }) {
  const d = useDirectory();
  const [find, setFind] = useState('');
  const [all, setAll] = useState(false);
  const take = start.take ?? [];
  const plain = plainOf(form);
  const tips = useMemo(() => suggestTakes(plain, sample.leaves, take), [form, take, sample.leaves]);
  const fields = useMemo(() => (form.length ? null : suggestFields(sample.leaves, () => uid('f'))), [form.length, sample.leaves]);
  const put = (next: HookTake[]) => onChange({ start: withTake(start, next) });

  const service = (l: HookLeaf) => l.place === '@headers' || (l.kind === 'empty' && !tips.some((t) => t.path === l.path));
  const used = (l: HookLeaf) => take.some((t) => !t.rows && t.path === l.path) || start.each === l.path;
  const hiddenCount = sample.leaves.filter((l) => service(l) && !used(l)).length;
  const words = find.trim().toLowerCase();
  const leaves = sample.leaves.filter((l) => (words ? `${pathText(l.path)} ${l.name} ${l.text}`.toLowerCase().includes(words) : all || !service(l) || used(l)));

  const choose = (l: HookLeaf, to: string) => onChange(pick({ start, form }, l, to));
  const optionsOf = (l: HookLeaf, now: string): Option<string>[] => {
    const own = fieldFor(l, form.map((f) => f.name));
    return [
      { value: 'none', label: tr('Не брать') },
      ...plain.filter((f) => fitsLeaf(f.type, l) || now === `f:${f.id}`).map((f) => {
        const busy = take.some((t) => t.field === f.id && t.path !== l.path);
        return { value: `f:${f.id}`, label: !busy ? f.name || tr('Без названия') : isText(f) ? tr('{name}, добавить к тому, что есть', { name: f.name }) : tr('{name}, вместо прежнего', { name: f.name }) };
      }),
      ...(l.kind === 'rows' ? [{ value: 'each', label: tr('Отдельная заявка на каждый элемент') }] : []),
      { value: 'new', label: l.kind === 'rows' ? tr('Новое поле: сколько их') : tr('Новое поле «{name}»', { name: own.name }) },
    ];
  };

  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={tr('Что куда положить')} about={sample.open ? tr('Здесь всё, что прислал сервис. Выберите, в какое поле формы положить каждое значение. Лишнее просто не берите.') : tr('Здесь имена того, что прислал сервис. Сами значения закрыты: их видит тот, кому открыты все заявки процесса.')}>
      <form data-kept className="hook-map" onSubmit={(e) => e.preventDefault()}>
        {fields && fields.form.length > 0 && (
          <div className="hook-tip">
            <span>{tr('Форма пока пустая. CRM узнала в сообщении: {list}.', { list: fields.form.map((f) => f.name).join(', ') })}</span>
            <button type="button" className="btn primary small" onClick={() => onChange({ form: fields.form, start: { ...start, take: fields.take } })}><Wand2 size={15} /> {tr('Завести эти поля')}</button>
          </div>
        )}
        {tips.length > 0 && (
          <div className="hook-tip">
            <span>{tr('Похоже на поля формы: {list}.', { list: tips.map((t) => form.find((f) => f.id === t.field)!.name).filter((x, i, a) => a.indexOf(x) === i).join(', ') })}</span>
            <button type="button" className="btn primary small" onClick={() => { put([...take, ...tips]); say(tr('Подобрано. Проверьте, всё ли на месте')); }}><Wand2 size={15} /> {tr('Подобрать за меня')}</button>
          </div>
        )}
        {sample.leaves.length > MANY && (
          <label className="hook-find"><Search size={15} aria-hidden /><input className="input" type="search" aria-label={tr('Найти в сообщении')} placeholder={tr('Найти в сообщении')} value={find} onChange={(e) => setFind(e.target.value)} /></label>
        )}
        <ul className="hook-leaves">
          {leaves.map((l) => {
            const mine = take.find((t) => !t.rows && t.path === l.path);
            const field = mine && form.find((f) => f.id === mine.field);
            const now = start.each === l.path ? 'each' : field ? `f:${field.id}` : 'none';
            const tip = now === 'none' && tips.find((t) => t.path === l.path);
            return (
              <li key={l.path} data-on={now !== 'none' || undefined}>
                <div className="hook-leaf">
                  <b>{l.name || leafName(l)}</b>
                  {l.place && <small>{pathText(l.path)}</small>}
                  <Example leaf={l} />
                </div>
                <div className="hook-to">
                  <Select label={tr('Куда положить «{name}»', { name: l.name || leafName(l) })} value={now} options={optionsOf(l, now)} onChange={(to) => choose(l, to)} />
                  {tip && <button type="button" className="link" onClick={() => choose(l, `f:${tip.field}`)}>{tr('Это «{name}»?', { name: form.find((f) => f.id === tip.field)!.name })}</button>}
                  {field && mine && <Ways field={field} leaf={l} way={mine} many={isMany(l, start.each)} onChange={(way) => put(take.map((t) => (t === mine ? { ...t, list: way.list, as: way.as } : t)))} />}
                  {now === 'each' && <small>{tr('Поля берутся из каждого элемента, остальное будет одинаковым.')}</small>}
                </div>
              </li>
            );
          })}
          {!leaves.length && <li className="hint">{words ? tr('Ничего не нашлось') : tr('В этом сообщении нет данных. Поймайте другое.')}</li>}
        </ul>
        {!words && hiddenCount > 0 && <Toggle on={all} onChange={setAll}>{tr('Показать пустые значения и заголовки, их {n}', { n: hiddenCount })}</Toggle>}
        {form.filter((f) => f.type === 'link' && f.linkBaseId && d.base(f.linkBaseId)).map((f) => <Rows key={f.id} field={f} leaves={sample.leaves} each={start.each} take={take.find((t) => t.field === f.id)} onChange={(t) => put([...take.filter((x) => x.field !== f.id), ...(t ? [t] : [])])} />)}
        <Preview url={url} start={start} form={form} />
        <div className="dialog-actions"><button type="button" className="btn primary" onClick={onClose}>{tr('Готово')}</button></div>
      </form>
    </Dialog>
  );
}

// ——— Строки базы из списка ———

function Rows({ field, leaves, each, take, onChange }: { field: FormField; leaves: HookLeaf[]; each?: string; take?: HookTake; onChange: (take: HookTake | null) => void }) {
  const d = useDirectory();
  const base = d.base(field.linkBaseId)!;
  const sources = sourcesOf(leaves, each);
  const src = sources.find((s) => s.path === take?.path) ?? (take ? { path: take.path, one: false } : null);
  const fields = plainOf(base.fields);
  const inside = src ? insideOf(leaves, src) : [];
  const set = take?.rows?.set ?? [];
  const put = (rows: Partial<NonNullable<HookTake['rows']>>) => {
    const next = { ...take!.rows!, ...rows };
    if (!next.key || !next.set.some((s) => s.field === next.key)) delete next.key;
    onChange({ ...take!, rows: next });
  };
  const choose = (path: string) => {
    if (path === 'none') return onChange(null);
    onChange(rowsFrom(field.id, fields, leaves, sources.find((x) => x.path === path)!));
  };
  const free = fields.filter((f) => !set.some((s) => s.field === f.id));
  return (
    <Field q={tr('«{name}»: строки базы «{base}»', { name: field.name, base: base.name })} hint={take ? undefined : tr('Можно завести в базе строку из вложенных данных, например товары заказа или самого покупателя.')}>
      <Select label={tr('Откуда взять строки')} value={src?.path ?? 'none'} options={[{ value: 'none', label: tr('Не заводить') }, ...(src && !sources.includes(src) ? [{ value: src.path, label: pathText(src.path) }] : []), ...sources.map((s) => ({ value: s.path, label: s.one ? tr('Одна строка: {path}', { path: pathText(s.path) }) : tr('По строке на каждый: {path}', { path: s.path === WHOLE ? tr('всё сообщение') : pathText(s.path) }) }))]} onChange={choose} />
      {take?.rows && (
        <>
          <ul className="hook-rows">
            {set.map((s, i) => {
              const f = base.fields.find((x) => x.id === s.field);
              const leaf = inside.find((l) => l.path === s.path);
              const swap = (patch: Partial<(typeof set)[number]>) => put({ set: set.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
              if (!f) return null;
              return (
                <li key={s.field}>
                  <b>{f.name}</b>
                  <Select label={tr('Откуда взять «{name}»', { name: f.name })} placeholder={tr('Выберите значение')} value={s.path || null} options={[...(s.path && !leaf ? [{ value: s.path, label: pathText(s.path) }] : []), ...inside.filter((l) => fitsLeaf(f.type, l) && l.kind !== 'rows').map((l) => ({ value: l.path, label: l.text && !l.shut ? `${pathText(l.path.slice(headOf(src!.path).length))}: ${l.text.slice(0, 40)}` : pathText(l.path.slice(headOf(src!.path).length)) }))]} onChange={(path) => swap({ path })} />
                  <IconButton label={tr('Не заполнять «{name}»', { name: f.name })} side="left" onClick={() => put({ set: set.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
                  {leaf && <div className="hook-to"><Ways field={f} leaf={leaf} way={s} many={leaf.path.slice(headOf(src!.path).length).includes('*') || leaf.kind === 'list'} onChange={(way) => swap({ list: way.list, as: way.as })} /></div>}
                </li>
              );
            })}
          </ul>
          {free.length > 0 && <Select label={tr('Заполнить ещё поле')} placeholder={tr('Заполнить ещё поле')} value={null} options={free.map((f) => ({ value: f.id, label: f.name, hint: typeName(f) }))} onChange={(id) => put({ set: [...set, { field: id, path: '' }] })} />}
          {set.length > 0 && <Select label={tr('Если такая строка уже есть')} value={take.rows.key ?? 'none'} options={[{ value: 'none', label: tr('Всегда заводить новую строку') }, ...set.flatMap((s) => { const f = base.fields.find((x) => x.id === s.field); return f ? [{ value: f.id, label: tr('Взять прежнюю, если совпало поле «{name}»', { name: f.name }) }] : []; })]} onChange={(key) => put({ key: key === 'none' ? undefined : key })} />}
          {!set.length && <p className="hint"><Plus size={13} aria-hidden /> {tr('Выберите, какие поля базы заполнить.')}</p>}
        </>
      )}
    </Field>
  );
}

// ——— Что получится ———

function Preview({ url, start, form }: { url: string; start: HookStart; form: FormField[] }) {
  const [state, setState] = useState<{ got?: HookPreview; error?: string }>({});
  const body = JSON.stringify({ start, form });
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api.post<HookPreview>(`${url}/try`, JSON.parse(body)).then((got) => live && setState({ got }), (e: Error) => live && setState({ error: e.message }));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [url, body]);
  const { got, error } = state;
  if (!got && !error) return null;
  return (
    <section className="hook-preview" aria-live="polite">
      <h3>{tr('Что получится')}</h3>
      {error && <p className="form-error">{error}</p>}
      {got && (
        <>
          <p>{got.count === 0 ? tr('Заявка по этому сообщению не начнётся.') : got.count === 1 ? tr('Начнётся одна заявка.') : tr('Начнётся {n} {n|заявка|заявки|заявок}, ниже первая.', { n: got.count })}{got.once && ` ${tr('Номер от повторов: {no}.', { no: got.once })}`}</p>
          {got.why && <p className="hook-why">{got.why}</p>}
          {got.note && <p className="hook-why">{got.note}</p>}
          {got.fields.length > 0 && <dl className="hook-values">{got.fields.map((f) => <div key={f.id} data-bad={f.error ? true : undefined}><dt>{form.find((x) => x.id === f.id)?.name ?? ''}</dt><dd>{f.shut ? '•••' : f.text || tr('пусто')}{f.error && <small>{f.error}</small>}</dd></div>)}</dl>}
        </>
      )}
    </section>
  );
}
