import { ArchiveRestore, ChevronRight, Link2, Pencil, Play, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import type { KindItem, ProcessItem, StartLink } from '@crm/shared/builder';
import type { CatalogItem } from '@crm/shared/config/catalog';
import { tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { STARTED, startedBy } from '@crm/shared/process';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useCan, useDirectory } from '../../app/session';
import { ColorPicker, Empty, Icon, IconButton, IconPicker, Loading, PageHead, Radios, Segmented, Select, TextField, Toggle } from '../../ui/kit';
import { Dialog } from '../../ui/kit';
import { SHELF_START } from '../../ui/Shelf';
import { say } from '../../ui/toast';
import { StartDialog } from '../tasks/StartDialog';
import { AccessTable } from './Access';
import { copyText } from './builder/process-forms';
import { FromCatalog, ProcessCatalog } from './Catalog';

function ProcessRow({ p, onStart }: { p: ProcessItem; onStart: () => void }) {
  const d = useDirectory();
  const opens = p.grant.edit || p.grant.watch !== 'none' || !p.grant.start;
  const roles = p.roleIds.flatMap((id) => d.role(id) ?? []);
  const share = useSend(() => api.get<{ link: StartLink | null }>(`/processes/${p.id}/link`), {
    onDone: ({ link }) => (link ? void copyText(link.url) : say(tr('Ссылки пока нет: её создают в настройках старта'))),
  });
  const restore = useSend(() => api.post(`/processes/${p.id}/restore`), { refresh: ['/processes', '/directory', '/kinds'], done: tr('Процесс вернулся из архива') });
  const body = (
    <>
      <span className="list-icon"><Icon name={p.icon} /></span>
      <span className="list-name">
        <b>{p.name}</b>
        <small>{p.about || tr('Без описания')}</small>
      </span>
      <span className="list-roles">
        {roles.slice(0, 4).map((r) => <span key={r.id}><i className="dot" data-color={r.color} />{r.name}</span>)}
        {roles.length > 4 && <span>{tr('и ещё {n}', { n: roles.length - 4 })}</span>}
      </span>
      <span className="list-steps">{count(p.steps, ['шаг', 'шага', 'шагов'])}</span>
      <span className="status" data-on={p.published !== null || undefined}>{p.published === null ? tr('Черновик') : p.changed ? tr('Есть правки') : tr('Работает')}</span>
    </>
  );
  const live = p.published !== null && !p.archived && p.grant.start && !p.isBlock;
  return (
    <li>
      {opens ? <Link href={`/processes/${p.id}`} className="list-main">{body}</Link> : <div className="list-main">{body}</div>}
      <span className="list-act">
        {live && p.startKind === 'button' && <button type="button" className="btn small" onClick={onStart}><Play size={13} /> {tr('Запустить')}</button>}
        {live && p.startKind === 'link' && <button type="button" className="btn small" disabled={share.isPending} onClick={() => share.mutate()}><Link2 size={13} /> {tr('Ссылка')}</button>}
        {p.archived && <button type="button" className="btn small" disabled={restore.isPending} onClick={() => restore.mutate()}><ArchiveRestore size={13} /> {tr('Вернуть')}</button>}
      </span>
    </li>
  );
}

/**
 * Кнопку ищут глазами, а то, что запускается само, трогать не нужно: оно стоит ниже одной строкой. Черновик или правка ждут человека,
 * поэтому тогда строка раскрыта сразу, как и в виде, где кнопок нет совсем.
 */
function Rows({ list, onStart }: { list: ProcessItem[]; onStart: (id: string) => void }) {
  const row = (p: ProcessItem) => <ProcessRow key={p.id} p={p} onStart={() => onStart(p.id)} />;
  const self = list.filter((p) => !p.isBlock && !p.archived && startedBy(p.startKind) === 'self');
  const hand = list.filter((p) => !self.includes(p));
  if (self.length < 3 || !hand.length) return <ul>{list.map(row)}</ul>;
  return (
    <>
      <ul>{hand.map(row)}</ul>
      <details className="list-self" open={self.some((p) => p.published === null || p.changed) || undefined}>
        <summary><ChevronRight size={15} aria-hidden="true" /> <span>{STARTED.self}: {self.length}</span></summary>
        <ul>{self.map(row)}</ul>
      </details>
    </>
  );
}

/** Вид, которого ещё нет: его создаёт это же окно. */
const FRESH = 'new';
function CreateDialog({ open, onOpenChange, items }: { open: boolean; onOpenChange: (o: boolean) => void; items: ProcessItem[] }) {
  const d = useDirectory();
  const [, go] = useLocation();
  /** Готовый процесс поправить проще, чем собрать новый, поэтому каталог открыт первым. */
  const [ready, setReady] = useState<'catalog' | 'own'>('catalog');
  const [place, setPlace] = useState(SHELF_START);
  const [item, setItem] = useState<CatalogItem | null>(null);
  const [name, setName] = useState('');
  const [kindId, setKindId] = useState<string | null>(d.kinds.length === 1 ? d.kinds[0].id : d.kinds.length ? null : FRESH);
  const [kindName, setKindName] = useState(d.kinds.length ? '' : tr('Основные'));
  const [from, setFrom] = useState<'empty' | 'copy' | 'block'>('empty');
  const [copyOf, setCopyOf] = useState<string | null>(null);
  const copies = items.filter((p) => p.grant.edit && !p.isBlock);
  const blocks = items.filter((p) => p.isBlock && (p.published || p.grant.edit));
  const create = useSend(async () => {
    let kind = kindId;
    if (kind === FRESH) {
      kind = (await api.post<{ id: string }>('/kinds', { name: kindName.trim(), icon: 'workflow', color: 'blue', about: '' })).id;
      // Если дальше что-то не выйдет, повтор возьмёт уже созданный вид, а не заведёт второй.
      await refresh('/directory', '/kinds');
      setKindId(kind);
    }
    return api.post<{ id: string }>('/processes', { name, kindId: kind, ...(from === 'empty' ? {} : { copyOf }) });
  }, {
    refresh: ['/processes', '/directory', '/kinds'], onDone: ({ id }) => { onOpenChange(false); go(`/processes/${id}`); },
  });
  const source = (list: ProcessItem[], label: string) => (
    <Select label={label} value={copyOf} placeholder={tr('Выберите')} options={list.map((p) => ({ value: p.id, label: p.name }))}
      onChange={(id) => {
        setCopyOf(id);
        const p = items.find((x) => x.id === id);
        if (p && !name) setName(from === 'copy' ? tr('{name}, копия', { name: p.name }) : p.name.replace(/^(Блок|Block): /, ''));
        if (p && !kindId) setKindId(p.kindId);
      }} />
  );
  return (
    <Dialog wide={ready === 'catalog'} open={open} onOpenChange={onOpenChange} title={tr('Новый процесс')}>
      {!item && <Segmented label={tr('С чего начать')} value={ready} onChange={setReady} options={[{ value: 'catalog', label: tr('Из каталога') }, { value: 'own', label: tr('Собрать самому') }]} />}
      {ready === 'catalog' && (item ? <FromCatalog key={item.id} item={item} onBack={() => setItem(null)} onDone={() => onOpenChange(false)} /> : <ProcessCatalog place={place} onPlace={setPlace} onOpen={setItem} />)}
      {ready === 'own' && <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus required maxLength={120} placeholder={tr('Например, Возврат денег')} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <div className="input-field">
          <span>{tr('Вид')}</span>
          {d.kinds.length > 0 && <Select label={tr('Вид процесса')} placeholder={tr('Выберите вид')} value={kindId} options={[...d.kinds.map((k) => ({ value: k.id, label: k.name, color: k.color })), { value: FRESH, label: tr('Новый вид…') }]} onChange={setKindId} />}
          {kindId === FRESH && <input className="input" aria-label={tr('Название нового вида')} placeholder={tr('Например, Продажи')} required maxLength={120} value={kindName} onChange={(e) => setKindName(e.target.value)} />}
          {kindId === FRESH && <small className="hint">{tr('Вид это группа похожих процессов: продажи, склад, сотрудники. Назвать иначе можно потом.')}</small>}
        </div>
        <div className="input-field">
          <span>{tr('С чего начать')}</span>
          <Radios label={tr('С чего начать')} value={from} onChange={(v) => { setFrom(v); setCopyOf(null); }}
            options={[
              { value: 'empty', label: tr('С пустого листа') },
              ...(copies.length ? [{ value: 'copy' as const, label: tr('С копии другого процесса'), hint: tr('Копию можно менять, исходный процесс не изменится') }] : []),
              ...(blocks.length ? [{ value: 'block' as const, label: tr('Со своего блока') }] : []),
            ]}
            extra={{ copy: source(copies, tr('Процесс для копии')), block: source(blocks, tr('Блок')) }} />
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => onOpenChange(false)}>{tr('Отмена')}</button>
          <button type="submit" className="btn primary" disabled={create.isPending || !name.trim() || !kindId || (kindId === FRESH && !kindName.trim()) || (from !== 'empty' && !copyOf)}>{tr('Создать процесс')}</button>
        </div>
      </form>}
    </Dialog>
  );
}

/** То же окно из бокового меню. */
export function NewProcess({ onClose }: { onClose: () => void }) {
  const { data } = useGet<ProcessItem[]>('/processes');
  return <CreateDialog open onOpenChange={onClose} items={data ?? []} />;
}

type KindDraft = Pick<KindItem, 'name' | 'icon' | 'color' | 'about'> & { id: string | null; archived: boolean; count: number };
const NEW_KIND: KindDraft = { id: null, name: '', icon: 'workflow', color: 'blue', about: '', archived: false, count: 0 };

function KindsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const kinds = useGet<KindItem[]>(open ? '/kinds' : null);
  const [draft, setDraft] = useState<KindDraft | null>(null);
  const again = ['/kinds', '/directory', '/processes'];
  const save = useSend(({ id, name, icon, color, about }: KindDraft) => (id ? api.patch(`/kinds/${id}`, { name, icon, color, about }) : api.post<{ id: string }>('/kinds', { name, icon, color, about })), {
    refresh: again, done: tr('Сохранено'), onDone: (r, k) => (k.id ? setDraft(null) : setDraft({ ...k, id: (r as { id: string }).id })),
  });
  const archive = useSend((k: { id: string; archived: boolean }) => api.patch(`/kinds/${k.id}`, { archived: k.archived }), { refresh: again, onDone: () => setDraft(null) });
  const set = (patch: Partial<KindDraft>) => setDraft((d) => d && { ...d, ...patch });
  const close = (o: boolean) => {
    if (!o) setDraft(null);
    onOpenChange(o);
  };
  if (draft) {
    return (
      <Dialog wide open={open} onOpenChange={close} title={draft.id ? draft.name || tr('Вид процессов') : tr('Новый вид процессов')}>
        <form onSubmit={(e) => { e.preventDefault(); save.mutate(draft); }}>
          <div className="kind-form">
            <div className="form">
              <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus required maxLength={120} value={draft.name} onChange={(e) => set({ name: e.target.value })} /></label>
              <div className="input-field"><span>{tr('О чём эти процессы')}</span><TextField long label={tr('О чём эти процессы')} value={draft.about} onChange={(about) => set({ about })} /></div>
              <div className="input-field"><span>{tr('Цвет')}</span><ColorPicker value={draft.color} onChange={(color) => set({ color })} /></div>
            </div>
            <div className="input-field"><span>{tr('Значок')}</span><IconPicker value={draft.icon} onChange={(icon) => set({ icon })} /></div>
          </div>
          <div className="dialog-actions">
            {draft.id && <button type="button" className="btn" disabled={archive.isPending} title={draft.count ? tr('Сначала уберите из него процессы') : undefined} onClick={() => archive.mutate({ id: draft.id!, archived: true })}>{tr('Убрать в архив')}</button>}
            <button type="button" className="btn" onClick={() => setDraft(null)}>{tr('Все виды')}</button>
            <button type="submit" className="btn primary" disabled={save.isPending || !draft.name.trim()}>{draft.id ? tr('Сохранить') : tr('Создать вид')}</button>
          </div>
        </form>
        {draft.id && (
          <section className="kind-access">
            <h3>{tr('Кто работает с процессами этого вида')}</h3>
            <p className="hint">{tr('Изменение сохраняется сразу. У отдельного процесса можно задать своё.')}</p>
            <AccessTable object="kind" id={draft.id} />
          </section>
        )}
      </Dialog>
    );
  }
  const list = kinds.data ?? [];
  return (
    <Dialog open={open} onOpenChange={close} title={tr('Виды процессов')} about={tr('Вид собирает похожие процессы вместе и раздаёт на них права.')}>
      {!kinds.data ? <Loading /> : (
        <ul className="kinds">
          {list.map((k) => (
            <li key={k.id} data-off={k.archived || undefined}>
              <span className="list-icon" data-color={k.color}><Icon name={k.icon} /></span>
              <span><b>{k.name}</b><small>{k.archived ? tr('В архиве') : count(k.count, ['процесс', 'процесса', 'процессов'])}</small></span>
              {k.archived ? <button type="button" className="btn small" onClick={() => archive.mutate({ id: k.id, archived: false })}>{tr('Вернуть')}</button> : <IconButton label={tr('Изменить «{name}»', { name: k.name })} side="left" onClick={() => setDraft(k)}><Pencil size={15} /></IconButton>}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn" onClick={() => setDraft(NEW_KIND)}><Plus size={15} /> {tr('Новый вид')}</button>
    </Dialog>
  );
}

export function ProcessList() {
  const d = useDirectory();
  const may = useCan('processes');
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [kinds, setKinds] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const list = useGet<ProcessItem[]>(archived ? '/processes?archived=1' : '/processes');
  if (list.error) return <Empty title={tr('Не получилось загрузить процессы')} text={list.error.message} />;
  const items = list.data ?? [];
  const editor = may || items.some((p) => p.grant.edit);
  const groups = [
    ...d.kinds.map((k) => ({ ...k, list: items.filter((p) => p.kindId === k.id && !p.isBlock) })),
    { id: 'blocks', name: tr('Свои блоки'), icon: 'box', color: 'slate', list: items.filter((p) => p.isBlock) },
  ];
  const known = new Set(d.kinds.map((k) => k.id));
  const lost = items.filter((p) => !p.isBlock && !known.has(p.kindId));
  if (lost.length) groups.push({ id: 'lost', name: tr('Вид в архиве'), icon: 'folder-open', color: 'slate', list: lost });
  return (
    <div className="page list-page">
      <PageHead title={archived ? tr('Архив процессов') : tr('Процессы')}
        actions={may && (
          <>
            <button type="button" className="btn" onClick={() => setKinds(true)}>{tr('Виды процессов')}</button>
            <button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Создать процесс')}</button>
          </>
        )} />
      {!list.data && <Loading />}
      {list.data && !items.length && (
        archived ? <Empty title={tr('Архив пуст')} text={tr('Сюда попадают процессы, которые больше не нужны.')} />
          : may ? <Empty title={tr('Процессов пока нет')} text={tr('Возьмите готовый из каталога или соберите свой: добавьте шаги, выберите, кто за что отвечает, и опубликуйте.')} />
            : <Empty title={tr('Вам пока ничего не открыто')} text={tr('Когда администратор опубликует процесс и откроет его вашей роли, он появится здесь.')} />
      )}
      {groups.filter((g) => g.list.length).map((g) => (
        <section key={g.id}>
          <h2><span className="list-kind" data-color={g.color}><Icon name={g.icon} size={16} /></span>{g.name}</h2>
          <Rows list={g.list} onStart={setStarting} />
        </section>
      ))}
      {editor && <div className="list-foot"><Toggle on={archived} onChange={setArchived}>{tr('Показать архив')}</Toggle></div>}
      {creating && <CreateDialog open onOpenChange={setCreating} items={items} />}
      <KindsDialog open={kinds} onOpenChange={setKinds} />
      {starting && <StartDialog processId={starting} open onOpenChange={(o) => !o && setStarting(null)} />}
    </div>
  );
}
