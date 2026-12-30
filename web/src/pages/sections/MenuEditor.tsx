// Меню ролей: группы, порядок, что от кого спрятано, просмотр глазами роли и замена главной.
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronDown, EyeOff, FolderOpen, GripVertical, Link as LinkIcon, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type DragEvent, type HTMLAttributes } from 'react';
import { tr } from '@crm/shared/i18n';
import { BAR_MAX, BAR_USUAL, BUILT_IN, linkTarget, MINE, type LinkKind, type MenuConfig, type MenuEntry, type MenuGroup, type MenuItem, type MenuLink, type MenuState } from '@crm/shared/menu';
import { api, refresh, useGet, useSend, type ApiFail } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { Nav } from '../../app/Nav';
import { useCan, useDirectory } from '../../app/session';
import { Chips, Empty, Icon, IconButton, IconPicker, Loading, PageHead, Picker, Segmented, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { ChoiceGroupList } from '../settings/Choices';
import '../reports/reports.css';
import './sections.css';

const KINDS: Record<MenuItem['kind'], string> = { my_processes: tr('Заполняются сами'), page: tr('Встроенный раздел'), section: tr('Свой раздел'), base: tr('База'), report: tr('Отчёт'), calculator: tr('Калькулятор'), process: tr('Процесс'), url: tr('Ссылка'), group: tr('Группа') };
const PROP: Partial<Record<LinkKind, string>> = { page: 'page', section: 'sectionId', base: 'baseId', report: 'reportId', calculator: 'calculatorId', process: 'processId' };
const LIMITS = [3, 5, 7, 10, 15, 20];
const newId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const blank = () => ({ id: newId(), name: '', icon: '', hiddenFor: [] as string[] });

// ——— Перестановки ———

/** Группа не бывает внутри другой группы. */
const isGroup = (x: MenuItem | null) => x?.kind === 'group' || x?.kind === 'my_processes';
const take = (items: MenuItem[], id: string): { item: MenuItem | null; rest: MenuItem[] } => {
  let item: MenuItem | null = null;
  const rest = items.flatMap((x): MenuItem[] => {
    if (x.id === id) { item = x; return []; }
    if (x.kind !== 'group') return [x];
    const inner = x.items.find((y) => y.id === id);
    if (inner) item = inner;
    return [inner ? { ...x, items: x.items.filter((y) => y !== inner) } : x];
  });
  return { item, rest };
};
/** before: перед каким пунктом поставить; null: в конец. group: внутрь какой группы. */
function put(items: MenuItem[], id: string, group: string | null, before: string | null): MenuItem[] {
  const { item, rest } = take(items, id);
  if (!item || (isGroup(item) && group)) return items;
  const insert = <T extends MenuItem>(list: T[], x: T): T[] => { const at = before === null ? -1 : list.findIndex((y) => y.id === before); return at < 0 ? [...list, x] : list.toSpliced(at, 0, x); };
  return group ? rest.map((x) => (x.id === group && x.kind === 'group' ? { ...x, items: insert(x.items, item as MenuLink) } : x)) : insert(rest, item);
}
const groupOf = (items: MenuItem[], id: string): MenuGroup | null => items.find((x): x is MenuGroup => x.kind === 'group' && x.items.some((y) => y.id === id)) ?? null;
/** На шаг вверх или вниз, в том числе в группу и из неё. */
function step(items: MenuItem[], id: string, by: -1 | 1): MenuItem[] {
  const own = groupOf(items, id);
  const list: MenuItem[] = own ? own.items : items;
  const at = list.findIndex((x) => x.id === id);
  const near = list[at + by];
  const item = list[at];
  if (own && !near) return put(items, id, null, by < 0 ? own.id : (items[items.indexOf(own) + 1]?.id ?? null));
  if (!near) return items;
  if (!own && near.kind === 'group' && !isGroup(item)) return put(items, id, near.id, by < 0 ? null : (near.items[0]?.id ?? null));
  return by < 0 ? put(items, id, own?.id ?? null, near.id) : put(items, id, own?.id ?? null, list[at + 2]?.id ?? null);
}

export default function MenuEditor() {
  const { data, error } = useGet<MenuState>('/menu', { staleTime: Infinity, refetchOnWindowFocus: false });
  if (!useCan('sections')) return <Empty title={tr('Меню собирает администратор')} text={tr('Для этого нужно право «Собирать разделы меню».')} />;
  if (error) return <Empty title={tr('Меню не загрузилось')} text={error.message} />;
  return data ? <Editor key={JSON.stringify(data.config)} state={data} /> : <Loading />;
}

function Editor({ state }: { state: MenuState }) {
  const d = useDirectory();
  const [items, setItems] = useState(state.config.items);
  const [homes, setHomes] = useState(state.config.homes);
  const [open, setOpen] = useState<string | null>(null);
  const [grabbed, setGrabbed] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; from: MenuItem[] } | null>(null);
  const dirty = JSON.stringify([items, homes]) !== JSON.stringify([state.config.items, state.config.homes]);
  useUnsaved(dirty);
  const again = { refresh: ['/menu', '/me'] };
  const save = useSend(() => api.put('/menu', { items, homes }), { ...again, done: tr('Меню сохранено') });
  const reset = useSend(() => api.del('/menu'), { ...again, onDone: () => say(tr('Меню снова обычное'), () => void api.put('/menu', { items: state.config.items, homes: state.config.homes }).then(() => refresh('/menu', '/me'), (e: Error) => say(e.message))) });

  const links = items.flatMap((x) => (x.kind === 'group' ? x.items : x.kind === 'my_processes' ? [] : [x]));
  const used = (kind: LinkKind, id: string) => links.some((x) => x.kind === kind && linkTarget(x) === id);
  const optionOf = (x: MenuLink) => state.options.find((o) => o.kind === x.kind && o.id === linkTarget(x));
  const change = (next: MenuItem) => setItems((list) => list.map((x) => (x.id === next.id ? next : x.kind === 'group' ? { ...x, items: x.items.map((y) => (y.id === next.id ? (next as MenuLink) : y)) } : x)));
  const remove = (x: MenuItem) => {
    const before = items;
    // Пункты удалённой группы остаются в меню на её месте.
    setItems(x.kind === 'group' ? items.flatMap((y) => (y.id === x.id ? x.items : [y])) : take(items, x.id).rest);
    say(tr('Пункт убран из меню'), () => setItems(before));
  };
  const add = (x: MenuItem) => {
    const last = items.at(-1);
    setItems(last?.kind === 'page' && last.page === 'settings' ? items.toSpliced(-1, 0, x) : [...items, x]);
  };
  const addOption = (kind: LinkKind, id: string) => add({ ...blank(), kind, [PROP[kind]!]: id, ...(kind === 'process' ? { open: 'requests' } : {}) } as unknown as MenuLink);
  const fresh = state.options.filter((o) => o.kind === 'section' && !used(o.kind, o.id));
  const free = state.options.filter((o) => o.kind === 'process' || !used(o.kind, o.id));

  // Тянуть можно за ручку: на строку, между строками и внутрь группы.
  const row = (x: MenuItem, group: string | null): HTMLAttributes<HTMLElement> & { 'data-dragging'?: true } => ({
    draggable: grabbed === x.id, 'data-dragging': drag?.id === x.id || undefined,
    onDragStart: (e: DragEvent) => { e.stopPropagation(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); setDrag({ id: x.id, from: items }); setOpen(null); },
    onDragOver: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      e.stopPropagation();
      if (drag.id === x.id) return;
      const moving = take(items, drag.id).item;
      const box = e.currentTarget.getBoundingClientRect();
      const low = e.clientY > box.top + box.height / 2;
      const after = (list: MenuItem[], id: string) => list.filter((y) => y.id !== drag.id)[list.filter((y) => y.id !== drag.id).findIndex((y) => y.id === id) + 1]?.id ?? null;
      let next = items;
      if (isGroup(moving)) {
        const top = group ?? x.id;
        if (top !== drag.id) next = put(items, drag.id, null, low ? after(items, top) : top);
      } else if (x.kind === 'group') {
        // Шапка группы: верхняя половина ставит перед ней, нижняя внутрь.
        const head = e.clientY < box.top + 23;
        const rest = x.items.filter((y) => y.id !== drag.id);
        next = head ? put(items, drag.id, null, x.id) : put(items, drag.id, x.id, e.clientY < box.top + 46 ? (rest[0]?.id ?? null) : null);
      } else next = put(items, drag.id, group, low ? after(group ? (items.find((y) => y.id === group) as MenuGroup).items : items, x.id) : x.id);
      if (JSON.stringify(next) !== JSON.stringify(items)) setItems(next);
    },
    onDrop: (e: DragEvent) => { if (drag) { e.preventDefault(); e.stopPropagation(); } },
    onDragEnd: (e: DragEvent) => { if (drag && e.dataTransfer.dropEffect === 'none') setItems(drag.from); setDrag(null); setGrabbed(null); },
  });

  const render = (x: MenuItem, group: string | null, first: boolean, last: boolean) => {
    const own = x.kind === 'group' || x.kind === 'url' || x.kind === 'my_processes';
    const o = x.kind === 'my_processes' ? { name: tr(MINE.name), icon: MINE.icon, start: false } : own ? null : optionOf(x as MenuLink);
    const lost = !own && !o;
    const name = x.name || o?.name || (lost ? tr('Удалено или закрыто для вас') : '');
    const hidden = x.hiddenFor.map((id) => d.role(id)?.name).filter(Boolean).join(', ');
    return (
      <li key={x.id} className={x.kind === 'group' ? 'mn-item mn-group' : 'mn-item'} {...row(x, group)}>
        <div className="mn-row" data-lost={lost || undefined}>
          <span className="sb-grip" onPointerDown={() => setGrabbed(x.id)} onPointerUp={() => setGrabbed(null)} aria-hidden="true"><GripVertical size={16} /></span>
          {x.kind === 'group' ? <FolderOpen size={17} aria-hidden="true" /> : <Icon name={x.icon || o?.icon || 'link'} size={17} />}
          <span className="rp-name">{name || tr('Без названия')} {x.kind !== 'group' && x.kind !== 'page' && <small>{x.kind === 'process' && x.open === 'start' ? tr('Запуск процесса') : tr(KINDS[x.kind])}</small>}</span>
          {x.kind === 'page' && state.idle.includes(x.page) && <small title={tr('Сотрудники увидят этот раздел, когда в нём что-то появится')}>{tr('Пока пусто')}</small>}
          {hidden && <small title={tr('Спрятано от: {roles}', { roles: hidden })}><EyeOff size={14} aria-label={tr('Спрятано от: {roles}', { roles: hidden })} /></small>}
          <IconButton label={tr('Выше: {name}', { name })} disabled={first && !group} onClick={() => setItems(step(items, x.id, -1))}><ArrowUp size={15} /></IconButton>
          <IconButton label={tr('Ниже: {name}', { name })} disabled={last && !group} onClick={() => setItems(step(items, x.id, 1))}><ArrowDown size={15} /></IconButton>
          <span className="mn-trash"><IconButton label={tr('Убрать: {name}', { name })} onClick={() => remove(x)}><Trash2 size={15} /></IconButton></span>
          <button type="button" className="icon-btn" aria-expanded={open === x.id} aria-label={tr('Настроить: {name}', { name })} title={tr('Настроить')} onClick={() => setOpen(open === x.id ? null : x.id)}><ChevronDown size={16} /></button>
        </div>
        {open === x.id && (
          <div className="mn-edit">
            <label className="input-field"><span>{tr('Название в меню')}</span><input className="input" value={x.name} maxLength={60} placeholder={o?.name ?? tr('Название')} onChange={(e) => change({ ...x, name: e.target.value })} /></label>
            {x.kind === 'url' && <label className="input-field"><span>{tr('Адрес')}</span><input className="input" type="url" value={x.url} placeholder="https://" onChange={(e) => change({ ...x, url: e.target.value })} /></label>}
            {x.kind === 'process' && o?.start && <Segmented label={tr('Что открыть')} value={x.open} onChange={(v) => change({ ...x, open: v })} options={[{ value: 'requests', label: tr('Список заявок') }, { value: 'start', label: tr('Сразу запуск') }]} />}
            {x.kind === 'my_processes' && <p className="hint">{tr('Здесь у каждого свои процессы: те, что он может запустить кнопкой, и те, за которые отвечает. Новый появляется сразу после публикации, чаще используемые стоят выше. Значок виден в узком меню.')}</p>}
            {x.kind === 'my_processes' && <div className="input-field"><span>{tr('Сколько процессов показывать')}</span><Select label={tr('Сколько процессов показывать')} value={String(x.limit ?? MINE.limit)} options={LIMITS.map((n) => ({ value: String(n), label: String(n) }))} onChange={(v) => change({ ...x, limit: Number(v) })} /></div>}
            {(x.kind === 'group' || x.kind === 'my_processes') && <Toggle on={x.closed} onChange={(closed) => change({ ...x, closed })}>{tr('Свёрнута, пока человек её не раскроет')}</Toggle>}
            {x.kind === 'group' && <Toggle on={!!x.flat} onChange={(flat) => change({ ...x, flat })}>{tr('Если человеку виден только один пункт, показывать его без группы')}</Toggle>}
            {x.kind !== 'group' && <div className="input-field"><span>{tr('Значок')}</span><IconPicker value={x.icon || o?.icon || 'link'} onChange={(icon) => change({ ...x, icon })} /></div>}
            <div className="input-field">
              <span>{tr('Каким ролям показывать')}</span>
              <Chips options={d.roles.filter((r) => r.key !== 'admin').map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={d.roles.filter((r) => !x.hiddenFor.includes(r.id)).map((r) => r.id)} onChange={(shown) => change({ ...x, hiddenFor: d.roles.filter((r) => r.key !== 'admin' && !shown.includes(r.id)).map((r) => r.id) })} />
              <small className="hint">{tr('Если у человека несколько ролей, пункт виден, когда его показывает хотя бы одна.')}</small>
            </div>
            <button type="button" className="btn mn-drop" onClick={() => remove(x)}><Trash2 size={15} /> {tr('Убрать из меню')}</button>
          </div>
        )}
        {x.kind === 'group' && <ul className="mn-inner">{x.items.map((y) => render(y, x.id, false, false))}{!x.items.length && <li className="hint">{tr('Перетащите сюда пункты')}</li>}</ul>}
      </li>
    );
  };
  const wrong = items.flatMap((x): MenuItem[] => (x.kind === 'group' ? [x, ...x.items] : [x])).find((x) => ((x.kind === 'group' || x.kind === 'url') && !x.name.trim()) || (x.kind === 'url' && !/^https?:\/\/\S+\.\S+/.test(x.url)));
  return (
    <div className="page vw">
      <PageHead title={tr('Меню ролей')} about={tr('Порядок, группы и что от кого спрятано')}
        actions={(
          <>
            {!state.standard && !dirty && <button type="button" className="btn" disabled={reset.isPending} onClick={() => reset.mutate()}>{tr('Вернуть обычное меню')}</button>}
            {dirty && <button type="button" className="btn" onClick={() => { setItems(state.config.items); setHomes(state.config.homes); }}>{tr('Отменить правки')}</button>}
            <button type="button" className="btn primary" disabled={!dirty || !!wrong || save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button>
          </>
        )} />
      <p className="hint mn-about">{tr('Меню только показывает и прячет, прав оно не даёт. Пункт без права на содержимое роль не увидит, а спрятанный раздел по прямому адресу откроется, если право есть. «Настройки» у администратора остаются всегда.')}</p>
      <div className="mn-columns">
        <div>
          {/* Отпустили в просвете между строками: пункт остаётся там, куда его уже довели. */}
          <ul className="mn-list" onDragOver={(e) => { if (drag) e.preventDefault(); }} onDrop={(e) => { if (drag) e.preventDefault(); }}>{items.map((x, i) => render(x, null, !i, i === items.length - 1))}</ul>
          {wrong && <p className="form-error">{wrong.kind === 'group' ? tr('Назовите группу') : tr('У ссылки нужны название и адрес, который начинается с https://')}</p>}
          {fresh.length > 0 && <div className="mn-adds">{fresh.map((o) => <button key={o.id} type="button" className="btn small" onClick={() => addOption(o.kind, o.id)}><Plus size={14} /> {tr('Новый раздел «{name}»', { name: o.name })}</button>)}</div>}
          <div className="mn-adds">
            <div className="mn-picker"><Picker label={tr('Добавить пункт')} placeholder={tr('Добавить пункт…')} value={[]} options={free.map((o) => ({ value: `${o.kind}:${o.id}`, label: o.name, hint: tr(KINDS[o.kind]) }))} onChange={([v]) => { if (v) addOption(v.split(':')[0] as LinkKind, v.slice(v.indexOf(':') + 1)); }} /></div>
            {!items.some((x) => x.kind === 'my_processes') && <button type="button" className="btn" onClick={() => add({ ...blank(), kind: 'my_processes', closed: false })}><Icon name={MINE.icon} size={15} /> {tr(MINE.name)}</button>}
            <button type="button" className="btn" onClick={() => { const g: MenuGroup = { ...blank(), kind: 'group', closed: false, items: [] }; add(g); setOpen(g.id); }}><FolderOpen size={15} /> {tr('Группа')}</button>
            <button type="button" className="btn" onClick={() => { const x: MenuLink = { ...blank(), kind: 'url', url: '' }; add(x); setOpen(x.id); }}><LinkIcon size={15} /> {tr('Ссылка')}</button>
          </div>
        </div>
        <Preview config={{ items, homes, known: BUILT_IN }} valid={!wrong} sections={state.options.filter((o) => o.kind === 'section')} />
      </div>
      <PhoneBar state={state} />
      <div className="mn-block"><ChoiceGroupList group="menu" title={tr('Пустые разделы')} /></div>
      <section className="mn-block">
        <h2>{tr('Что открывается первым')}</h2>
        <p className="hint">{tr('Вместо обычной главной роль может сразу попадать в любой раздел, который ей открыт. Если ролей несколько, действует верхняя строка.')}</p>
        <ul className="mn-homes">
          {d.roles.map((r) => (
            <li key={r.id}><i className="dot" data-color={r.color} /><span className="rp-name">{r.name}</span>
              <Select label={tr('Главная для роли {name}', { name: r.name })} value={homes.find((h) => h.roleId === r.id)?.sectionId ?? '*'} options={[{ value: '*', label: tr('Обычная главная') }, ...state.options.filter((o) => o.kind === 'section').map((o) => ({ value: o.id, label: o.name }))]}
                onChange={(v) => { const rest = homes.filter((h) => h.roleId !== r.id); setHomes(v === '*' ? rest : d.roles.flatMap((x) => (x.id === r.id ? [{ roleId: r.id, sectionId: v }] : (rest.find((h) => h.roleId === x.id) ?? [])))); }} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Что стоит внизу на телефоне. Сохраняется сразу: от порядка самого меню не зависит. */
function PhoneBar({ state }: { state: MenuState }) {
  const bar: string[] = state.bar ?? [...BAR_USUAL];
  const save = useSend((next: string[] | null) => api.put('/menu/bar', { bar: next }), { refresh: ['/menu', '/me'], done: tr('Сохранено') });
  const options = [
    { value: 'search', label: tr('Поиск') }, { value: 'notices', label: tr('Уведомления') },
    ...state.options.map((o) => ({ value: `${o.kind}:${o.id}`, label: o.name, hint: o.kind === 'page' ? undefined : tr(KINDS[o.kind]) })),
  ];
  const places = Array.from({ length: BAR_MAX }, (_, i) => bar[i] ?? null);
  const put = (at: number, value: string | undefined) => save.mutate(places.map((x, i) => (i === at ? (value ?? null) : x === value ? places[at] : x)).filter((x): x is string => !!x));
  return (
    <section className="mn-block">
      <h2>{tr('Полоса внизу на телефоне')}</h2>
      <p className="hint">{tr('Четыре места под большим пальцем, пятым всегда стоит «Меню». Закрытый для человека раздел у него не появится.')}</p>
      <ol className="mn-bar">
        {places.map((x, i) => <li key={i}><Picker label={tr('Место {no}', { no: i + 1 })} placeholder={tr('Пусто')} value={x ? [x] : []} options={options} onChange={([v]) => put(i, v)} /></li>)}
      </ol>
      {state.bar && <button type="button" className="link" disabled={save.isPending} onClick={() => save.mutate(null)}>{tr('Вернуть обычную полосу')}</button>}
    </section>
  );
}

function Preview({ config, valid, sections }: { config: MenuConfig; valid: boolean; sections: { id: string; name: string }[] }) {
  const d = useDirectory();
  const [roleId, setRoleId] = useState(d.roles.find((r) => r.key !== 'admin')?.id ?? d.roles[0]?.id);
  const text = JSON.stringify({ roleId, config: { items: config.items, homes: config.homes } });
  const [late, setLate] = useState(text);
  useEffect(() => {
    if (!valid) return;
    const timer = setTimeout(() => setLate(text), 250);
    return () => clearTimeout(timer);
  }, [text, valid]);
  const { data, error } = useQuery<{ menu: MenuEntry[]; home: string | null }, ApiFail>({ queryKey: ['/data/menu', late], queryFn: () => api.post('/data/menu', JSON.parse(late)), placeholderData: (old) => old });
  return (
    <aside className="mn-side" aria-label={tr('Глазами роли')}>
      <h2>{tr('Глазами роли')}</h2>
      <Select label={tr('Роль')} value={roleId} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={setRoleId} />
      {error ? <p className="hint">{error.message}</p> : !data ? <Loading /> : (
        <>
          <div className="mn-preview" inert>{data.menu.length ? <Nav menu={data.menu} still /> : <p className="hint">{tr('Меню пустое')}</p>}</div>
          <p className="hint">{data.home ? tr('Первым откроется раздел «{name}»', { name: sections.find((s) => s.id === data.home)?.name ?? '' }) : tr('Первой откроется обычная главная')}</p>
        </>
      )}
    </aside>
  );
}
