// Настройка базы: поля с предпросмотром формы, название и вид, доступ ролей, корзина.
import { ArrowLeft, GripVertical, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { limitsPeople } from '@crm/shared/choose';
import { FIELD_TYPES, isComputed, isMasked, type FieldDef, type RowData } from '@crm/shared/fields';
import { SLOT_NAME, STAY_NAME } from '@crm/shared/slots';
import { tr } from '@crm/shared/i18n';
import { doubleFields, MATCH_TYPES } from '@crm/shared/match';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useCan } from '../../app/session';
import { FieldsForm } from '../../ui/fields';
import { PickFrom, useExample, useInitial } from '../../ui/picks';
import { SlotsFrom } from '../../ui/slot';
import { Chips, ConfirmButton, Empty, Icon, IconButton, IconPicker, Loading, Picker, Segmented, Select, TextField } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Access } from './Access';
import { isTitle, restoredText, TYPE_ICONS, useExprEnv, withUses, type QueryReply, type RestoredBase } from './data';
import { FieldEditor, type Draft } from './FieldEditor';
import type { Structure } from './Gather';
import { ChoiceGroupList } from '../settings/Choices';
import { TrashList, TrashRules } from './Trash';

type Tab = 'fields' | 'look' | 'access' | 'trash';

function Fields({ base, reload }: { base: Structure; reload: () => Promise<unknown> }) {
  const start = new URLSearchParams(useSearch()).get('field');
  const [draft, setDraft] = useState<Draft | null>(() => base.fields.find((f) => f.id === start) ?? null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [example, setExample] = useState<RowData>({});
  const [sample, setSample] = useState<QueryReply['rows'][number] | null>(null);
  useEffect(() => {
    // Строка для живой проверки формул. Если права на просмотр нет, формула проверяется без примера.
    void api.post<QueryReply>(`/bases/${base.id}/query`, { limit: 1 }).then((r) => setSample(r.rows[0] ?? null), () => {});
  }, [base.id]);
  const urls = [`/bases/${base.id}`, '/directory'];
  const store = useSend((ids: string[]) => api.put(`/bases/${base.id}/fields/order`, { ids }), { refresh: urls, onDone: () => setOrder(null) });
  const remove = useSend((f: FieldDef) => api.del(`/fields/${f.id}`), {
    refresh: urls,
    onDone: async (_, f) => {
      setDraft(null);
      say(await withUses(tr('Поле «{name}» удалено', { name: f.name }), f.id), () => void api.post(`/fields/${f.id}/restore`).then(() => refresh(...urls), (e: Error) => say(e.message)));
    },
  });
  const fields = order ? order.flatMap((id) => base.fields.filter((f) => f.id === id)) : base.fields;
  const move = (id: string, over: string) => {
    if (id === over) return;
    const ids = fields.map((f) => f.id);
    const [from, to] = [ids.indexOf(id), ids.indexOf(over)];
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setOrder(ids);
  };
  const shift = (id: string, by: number) => {
    const ids = fields.map((f) => f.id);
    const i = ids.indexOf(id);
    if (i + by < 0 || i + by >= ids.length) return;
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    setOrder(ids);
    store.mutate(ids);
  };
  const preview = draft?.fresh ? [...fields, draft] : fields.map((f) => (f.id === draft?.id ? draft : f));
  const filled = { ...useInitial(preview), ...example };
  const place = useExample(preview, filled, useExprEnv());
  const editor = (saved: FieldDef | null) => draft && (
    <FieldEditor key={draft.id} baseId={base.id} field={draft} saved={saved} fields={base.fields} linked={base.linked} sample={sample} locked={!!saved && base.systemFields.includes(saved.id)} onChange={setDraft} onDone={() => setDraft(null)} reload={reload} />
  );
  return (
    <div className="constructor">
      <section>
        <ul className="field-list">
          {fields.map((f) => {
            const I = TYPE_ICONS[f.type];
            const open = draft?.id === f.id;
            return (
              <li key={f.id} data-open={open || undefined} data-dragging={dragging === f.id || undefined} onDragOver={(e) => { if (dragging) { e.preventDefault(); move(dragging, f.id); } }} onDrop={(e) => e.preventDefault()}>
                <div className="field-item">
                  <button type="button" className="grip" draggable aria-label={tr('Переставить «{name}»: стрелки вверх и вниз', { name: f.name })} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.name); setDragging(f.id); }} onDragEnd={() => { setDragging(null); if (order) store.mutate(order); }}
                    onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); shift(f.id, e.key === 'ArrowUp' ? -1 : 1); } }}><GripVertical size={16} /></button>
                  <button type="button" className="field-open" aria-expanded={open} onClick={() => setDraft(open ? null : f)}>
                    <I size={16} /> <b>{f.name}</b>
                    <small>{[f.slot ? tr(SLOT_NAME) : f.stay ? tr(STAY_NAME) : FIELD_TYPES[f.type], isMasked(f) && tr('часть скрыта'), f.required ? tr('обязательное') : f.requiredWhen && tr('обязательное по условию'), f.showWhen && tr('видно по условию'), f.unique && tr('без повторов'), f.type === 'link' && !!f.where?.items.length && tr('не все строки'), f.type === 'user' && limitsPeople(f.people) && tr('не все сотрудники'), f.type === 'user' && f.owner && tr('отвечает за строку'), f.onlyYes && tr('только «Да»'), f.initial && tr('есть начальное значение'), f.personal && tr('личное'), f.id === base.titleField && tr('название строки')].filter(Boolean).join(', ')}</small>
                  </button>
                  {!base.systemFields.includes(f.id) && <IconButton label={tr('Удалить «{name}»', { name: f.name })} onClick={() => remove.mutate(f)}><Trash2 size={15} /></IconButton>}
                </div>
                {open && editor(f)}
              </li>
            );
          })}
          {draft?.fresh && <li data-open>{editor(null)}</li>}
        </ul>
        {!draft?.fresh && <button type="button" className="btn" onClick={() => setDraft({ id: 'new', name: '', type: 'text', fresh: true })}><Plus size={16} /> {tr('Добавить поле')}</button>}
      </section>
      <aside className="form-preview" aria-label={tr('Как выглядит форма')}>
        <h2>{tr('Так выглядит форма')}</h2>
        <p className="hint">{tr('Можно попробовать заполнить: здесь ничего не сохраняется.')}</p>
        <SlotsFrom value=""><PickFrom value={place}><FieldsForm fields={preview.map((f) => ({ ...f, name: f.name || tr('Новое поле') }))} closed={Object.fromEntries(preview.filter(isComputed).map((f) => [f.id, tr('Считается само')]))} values={filled} onChange={setExample} /></PickFrom></SlotsFrom>
      </aside>
    </div>
  );
}

function Look({ base, reload }: { base: Structure; reload: () => Promise<unknown> }) {
  const [, go] = useLocation();
  const [form, setForm] = useState({ name: base.name, about: base.about, icon: base.icon, titleField: base.titleField, doubles: base.doubles });
  const save = useSend(() => api.patch(`/bases/${base.id}`, { ...form, titleField: form.titleField ?? undefined }), { done: tr('Сохранено'), onDone: () => void reload() });
  const remove = useSend(() => api.del(`/bases/${base.id}`), {
    refresh: ['/directory'],
    onDone: () => {
      settled();
      go('/bases');
      void refresh('/bases');
      say(tr('База «{name}» удалена', { name: base.name }), () => void api.post<RestoredBase>(`/bases/${base.id}/restore`).then((r) => { if (r.lost.length) say(restoredText(r)); return refresh('/bases', '/directory'); }, (e: Error) => say(e.message)));
    },
  });
  const dirty = form.name !== base.name || form.about !== base.about || form.icon !== base.icon || form.titleField !== base.titleField || JSON.stringify(form.doubles) !== JSON.stringify(base.doubles);
  const settled = useUnsaved(dirty);
  const alike = base.fields.filter((f) => MATCH_TYPES.includes(f.type));
  const usual = doubleFields(base.fields, null);
  return (
    <form className="form look-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="input-field"><span>{tr('Название')}</span><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <div className="input-field"><span>{tr('Описание')}</span><TextField long label={tr('Описание')} value={form.about} onChange={(about) => setForm({ ...form, about })} placeholder={tr('Для чего эта база')} /></div>
      <div className="input-field">
        <span>{tr('Чем называть строку')}</span>
        <Picker label={tr('Поле с названием')} value={form.titleField ? [form.titleField] : []} options={base.fields.filter(isTitle).map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => v && setForm({ ...form, titleField: v })} />
        <small className="hint">{tr('Это значение видно в списках, ссылках и поиске.')}</small>
      </div>
      {alike.length > 0 && (
        <div className="input-field">
          <span>{tr('Предупреждать о похожих строках')}</span>
          <Select label={tr('Предупреждать о похожих строках')} value={form.doubles === null ? 'usual' : form.doubles.length ? 'chosen' : 'off'}
            options={[{ value: 'usual', label: usual.length ? tr('По полям: {names}', { names: usual.map((f) => f.name).join(', ') }) : tr('По телефону и почте, когда такие поля появятся') }, { value: 'chosen', label: tr('По другим полям') }, { value: 'off', label: tr('Не предупреждать') }]}
            onChange={(v) => setForm({ ...form, doubles: v === 'usual' ? null : v === 'off' ? [] : (usual.length ? usual : alike.slice(0, 1)).map((f) => f.id) })} />
          {!!form.doubles?.length && <Chips options={alike.map((f) => ({ value: f.id, label: f.name }))} value={form.doubles} onChange={(doubles) => doubles.length && setForm({ ...form, doubles })} />}
          <small className="hint">{tr('При добавлении строки система сразу покажет, что такой клиент, товар или счёт уже есть. Телефон и почта сравниваются без учёта записи.')}</small>
        </div>
      )}
      <div className="input-field"><span>{tr('Значок')}</span><IconPicker value={form.icon} onChange={(icon) => setForm({ ...form, icon })} /></div>
      <div className="row">
        <button type="submit" className="btn primary" disabled={!dirty || !form.name.trim() || save.isPending}>{tr('Сохранить')}</button>
        <span className="grow" />
        {!base.systemFields.length && <ConfirmButton title={tr('Удалить базу «{name}»?', { name: base.name })} text={tr('Она уйдёт в корзину, и пока не выйдет срок, её можно вернуть. Процессы, которые с ней работают, остановятся с ошибкой.')} confirm={tr('Удалить базу')} onConfirm={() => remove.mutate()}><Trash2 size={15} /> {tr('Удалить базу')}</ConfirmButton>}
      </div>
    </form>
  );
}

export function Settings({ id }: { id: string }) {
  const manages = useCan('bases');
  const url = `/bases/${id}/structure`;
  const { data, error } = useGet<Structure>(manages ? url : null);
  const [tab, setTab] = useState<Tab>('fields');
  const reload = () => refresh(`/bases/${id}`, '/bases', '/directory');
  if (!manages) return <Empty title={tr('Настройка закрыта')} text={tr('Менять базы может тот, у кого есть право «Создавать базы и менять их поля».')} />;
  if (error) return <Empty title={tr('База недоступна')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <div className="page base-settings">
      <Link href={`/bases/${id}`} className="link back"><ArrowLeft size={15} /> {tr('К строкам')}</Link>
      <h1><Icon name={data.icon} size={22} /> {data.name}</h1>
      <Segmented label={tr('Раздел настроек')} value={tab} onChange={setTab} options={[{ value: 'fields', label: tr('Поля') }, { value: 'look', label: tr('Название и вид') }, { value: 'access', label: tr('Доступ') }, { value: 'trash', label: tr('Корзина') }]} />
      {tab === 'fields' && <Fields base={data} reload={reload} />}
      {tab === 'look' && <Look key={data.name + data.titleField + JSON.stringify(data.doubles)} base={data} reload={reload} />}
      {tab === 'access' && <><Access baseId={id} fields={data.fields} /><div className="settings-parts base-rules"><ChoiceGroupList group="bases" only={(x) => x === 'rowHistory' || x === 'baseViews'} title={tr('Правила для всех баз')} /></div></>}
      {tab === 'trash' && <><TrashList baseId={id} /><TrashRules /></>}
    </div>
  );
}
