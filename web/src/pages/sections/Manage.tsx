// Свои разделы меню: список, порядок, кто видит. Страница раздела собирается в Builder.tsx.
import { GripVertical, ArrowDown, ArrowUp, ExternalLink, Pencil, Plus, RotateCcw, Trash2, Users } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Route, Switch, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { overviewBlocks, teamsBlocks } from '@crm/shared/report-samples';
import type { Block, SectionItem } from '@crm/shared/section';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useCan } from '../../app/session';
import { Dialog, Empty, Icon, IconButton, IconPicker, Loading, PageHead, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { RolesAccess } from '../reports/RolesAccess';
import '../reports/reports.css';
import { SectionBuilder } from './Builder';
import { useDragOrder } from './drag';
import './sections.css';

const AGAIN = ['/sections', '/me', '/menu'];
const SAMPLES = (): { id: string; name: string; about: string; icon: string; blocks: Block[] }[] => [
  { id: 'blank', name: '', about: tr('Пустая страница: блоки добавите сами'), icon: 'layout-dashboard', blocks: [] },
  { id: 'teams', name: tr('Команды'), about: tr('Сколько закрыла каждая команда за неделю и месяц, лучшие люди, просрочки'), icon: 'users', blocks: teamsBlocks(tr) },
  { id: 'overview', name: tr('Обзор'), about: tr('Свои задачи, новые заявки и состояние процессов'), icon: 'layout-dashboard', blocks: overviewBlocks(tr) },
];

function CreateDialog({ onClose }: { onClose: () => void }) {
  const [, go] = useLocation();
  const [sample, setSample] = useState('blank');
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('layout-dashboard');
  const list = SAMPLES();
  const make = useSend(() => api.post<{ id: string }>('/sections', { name, icon, blocks: list.find((s) => s.id === sample)!.blocks }), { refresh: AGAIN, onDone: ({ id }) => { onClose(); go(`/settings/sections/${id}?new=1`); } });
  const pick = (id: string) => {
    const s = list.find((x) => x.id === id)!;
    if (!name || list.some((x) => x.name === name)) setName(s.name);
    setIcon(s.icon);
    setSample(id);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новый раздел')} about={tr('Своя страница из готовых блоков. Она появится в меню у тех ролей, которым вы её откроете.')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (name.trim()) make.mutate(); }}>
        <div className="sb-samples" role="radiogroup" aria-label={tr('С чего начать')}>
          {list.map((s) => <button key={s.id} type="button" role="radio" aria-checked={sample === s.id} onClick={() => pick(s.id)}><b>{s.name || tr('С пустого листа')}</b><small>{s.about}</small></button>)}
        </div>
        <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus value={name} maxLength={60} placeholder={tr('Например, Отдел продаж')} onChange={(e) => setName(e.target.value)} /></label>
        <div className="input-field"><span>{tr('Значок')}</span><IconPicker value={icon} onChange={setIcon} /></div>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={!name.trim() || make.isPending}>{tr('Создать')}</button></div>
      </form>
    </Dialog>
  );
}

function List() {
  const { data, error } = useGet<SectionItem[]>('/sections');
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const [opening, setOpening] = useState<SectionItem | null>(null);
  const live = (data ?? []).filter((s) => !s.archived);
  const order = useSend((ids: string[]) => api.put('/sections/order', { ids }), { refresh: AGAIN });
  const drag = useDragOrder(live, (next) => order.mutate(next.map((s) => s.id)));
  const restore = useSend((id: string) => api.post(`/sections/${id}/restore`), { refresh: AGAIN, done: tr('Раздел вернулся') });
  const remove = useSend((s: SectionItem) => api.del(`/sections/${s.id}`), { refresh: AGAIN, onDone: (_, s) => say(tr('Раздел «{name}» удалён', { name: s.name }), () => void api.post(`/sections/${s.id}/restore`).then(() => refresh(...AGAIN), (e: Error) => say(e.message))) });
  const list = archived ? data?.filter((s) => s.archived) : drag.list;
  return (
    <div className="page vw">
      <PageHead title={tr('Разделы')} about={tr('Свои страницы в меню: таблицы, числа, графики, задачи и формы на одном экране')} actions={<button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Создать раздел')}</button>} />
      {error ? <Empty title={tr('Разделы не загрузились')} text={error.message} /> : !list ? <Loading /> : list.length ? (
        <ul className="panel sb-manage">
          {list.map((s, i) => (
            <li key={s.id} {...(archived ? {} : drag.row(i))}>
              {!archived && <span className="sb-grip" {...drag.grip(i)} aria-hidden="true"><GripVertical size={16} /></span>}
              <Icon name={s.icon} />
              <span className="rp-name"><b>{s.name}</b><small>{s.blocks ? tr('Блоков: {n}', { n: s.blocks }) : tr('Пока пустой')}</small></span>
              {archived ? <button type="button" className="btn small" disabled={restore.isPending} onClick={() => restore.mutate(s.id)}><RotateCcw size={13} /> {tr('Вернуть')}</button> : (
                <span className="sb-acts">
                  <IconButton label={tr('Выше: {name}', { name: s.name })} disabled={!i} onClick={() => drag.move(i, i - 1)}><ArrowUp size={16} /></IconButton>
                  <IconButton label={tr('Ниже: {name}', { name: s.name })} disabled={i === list.length - 1} onClick={() => drag.move(i, i + 1)}><ArrowDown size={16} /></IconButton>
                  <IconButton label={tr('Кому открыт: {name}', { name: s.name })} onClick={() => setOpening(s)}><Users size={16} /></IconButton>
                  <Link href={`/s/${s.id}`} className="icon-btn" aria-label={tr('Открыть: {name}', { name: s.name })} title={tr('Открыть')}><ExternalLink size={16} /></Link>
                  <Link href={`/settings/sections/${s.id}`} className="icon-btn" aria-label={tr('Изменить: {name}', { name: s.name })} title={tr('Изменить')}><Pencil size={16} /></Link>
                  <IconButton label={tr('Удалить: {name}', { name: s.name })} disabled={remove.isPending} onClick={() => remove.mutate(s)}><Trash2 size={16} /></IconButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : archived ? <Empty title={tr('Удалённых разделов нет')} /> : <Empty title={tr('Своих разделов пока нет')} text={tr('Соберите страницу для отдела: доска заказов, план и факт, задачи и кнопка запуска процесса рядом.')} />}
      {(archived || data?.some((s) => s.archived)) && <div className="rp-foot"><Toggle on={archived} onChange={setArchived}>{tr('Показать удалённые')}</Toggle></div>}
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      <Dialog open={!!opening} onOpenChange={() => setOpening(null)} title={tr('Кому открыт раздел «{name}»', { name: opening?.name ?? '' })}>{opening && <RolesAccess object="section" id={opening.id} hint={tr('Блоки с данными, на которые у роли нет прав, она не увидит.')} />}</Dialog>
    </div>
  );
}

export default function Manage() {
  if (!useCan('sections')) return <Empty title={tr('Разделы собирает администратор')} text={tr('Для этого нужно право «Собирать разделы меню».')} />;
  return (
    <Switch>
      <Route path="/settings/sections/:id">{({ id }) => <SectionBuilder key={id} id={id} />}</Route>
      <Route><List /></Route>
    </Switch>
  );
}
