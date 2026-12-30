// Кнопки и страницы модулей в карточке строки, в форме строки, в заявке и в разделе. Что из них открыто смотрящему, решает сервер.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocation } from 'wouter';
import type { Json, RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PageAnswer, PluginPanel, Spots, Subject } from '@crm/shared/plugin';
import { api, ApiFail, useGet, useSend } from '../../../app/api';
import { ConfirmButton, Icon, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Blocks } from './Blocks';
import { Frame } from './Frame';
import './spots.css';

/** Меняется, только когда меняют сами модули: тогда сервер присылает событие. */
export const useSpots = (): Spots | undefined => useGet<Spots>('/modules/spots', { staleTime: 600_000 }).data;
const fits = (list: string[] | null, id: string | null | undefined): boolean => list === null || (!!id && list.includes(id));

/** Что могло измениться от работы модуля на том экране, где он стоит. */
const around = (s: Subject): string[] => (s.kind === 'request' ? [`/requests/${s.id}`, '/tasks'] : s.kind === 'row' ? [`/rows/${s.id}`, `/bases/${s.baseId}`] : []);

type Button = Spots['buttons'][number];
function One({ b, subject, values, onSet }: { b: Button; subject: Subject; values?: RowData; onSet?: (set: Record<string, Json>) => void }) {
  const [, go] = useLocation();
  const press = useSend(() => api.post<PageAnswer>(`/modules/${b.module}/buttons/${b.id}`, { subject, ...(values ? { values } : {}) }), {
    refresh: around(subject),
    onDone: (r) => {
      if (r.set) onSet?.(r.set);
      if (r.message) say(r.message);
      else if (!r.open && !(r.set && Object.keys(r.set).length)) say(tr('Готово'));
      if (r.open) go(r.open);
    },
  });
  const inside = <><Icon name={b.icon} size={14} /> {b.name}</>;
  if (b.confirm) return <ConfirmButton className="btn small" disabled={press.isPending} title={b.name} text={b.confirm} confirm={b.name} onConfirm={() => press.mutate()}>{inside}</ConfirmButton>;
  return <button type="button" className="btn small" title={b.moduleName} disabled={press.isPending} onClick={() => press.mutate()}>{inside}</button>;
}

/** of: база строки или процесс заявки. values и onSet нужны только форме: модуль предлагает значения, а сохраняет их человек. */
export function ModuleButtons({ subject, of, values, onSet }: { subject: Subject; of: string; values?: RowData; onSet?: (set: Record<string, Json>) => void }) {
  const list = useSpots()?.buttons.filter((b) => b.place === subject.kind && fits(subject.kind === 'request' ? b.processes : b.bases, of)) ?? [];
  if (!list.length) return null;
  return <div className="mp-buttons">{list.map((b) => <One key={`${b.module}:${b.id}`} b={b} subject={subject} values={values} onSet={onSet} />)}</div>;
}

/** Страница готовыми блоками. Ответ функции с blocks заменяет её целиком. */
function BlockPage({ module, panel, subject }: { module: string; panel: string; subject: Subject }) {
  const [, go] = useLocation();
  const at = `/modules/${module}/panels/${panel}`;
  const key = ['@module-page', at, subject.kind, subject.id];
  const page = useQuery<PageAnswer, ApiFail>({ queryKey: key, queryFn: () => api.post<PageAnswer>(at, { subject }), staleTime: 30_000, retry: false });
  const [done, setDone] = useState<{ n: number; blocks: PageAnswer['blocks'] }>({ n: 0, blocks: undefined });
  const act = useSend((x: { run: string; data: Json }) => api.post<PageAnswer>(at, { subject, ...x }), {
    refresh: around(subject),
    onDone: (r) => {
      if (r.message) say(r.message);
      if (r.open) return go(r.open);
      // Форма после отправки начинается заново, поэтому у страницы новый номер.
      setDone((old) => ({ n: old.n + 1, blocks: r.blocks }));
      if (!r.blocks) void page.refetch();
    },
  });
  if (page.error) return <p className="hint">{page.error.message} <button type="button" className="link" onClick={() => void page.refetch()}>{tr('Повторить')}</button></p>;
  if (!page.data) return <Loading />;
  const blocks = done.blocks ?? page.data.blocks ?? [];
  return blocks.length ? <Blocks key={done.n} blocks={blocks} busy={act.isPending} act={(run, data) => act.mutate({ run, data })} /> : <p className="hint">{tr('Здесь пока пусто')}</p>;
}

export function ModulePage({ module, panel, kind, name, height, subject }: { module: string; panel: string; kind: 'blocks' | 'html' | 'url'; name: string; height: number; subject: Subject }) {
  return kind === 'blocks' ? <BlockPage module={module} panel={panel} subject={subject} /> : <Frame key={`${module}:${panel}:${subject.id}`} module={module} panel={panel} name={name} height={height} subject={subject} />;
}

/** Панели модулей под карточкой строки или рядом с данными заявки. */
export function ModulePanels({ subject, of, className = 'mp-panel' }: { subject: Subject & { kind: PluginPanel['place'] }; of: string; className?: string }) {
  const list = useSpots()?.panels.filter((p) => p.place === subject.kind && fits(subject.kind === 'request' ? p.processes : p.bases, of)) ?? [];
  return list.map((p) => (
    <section key={`${p.module}:${p.id}`} className={className}>
      <h2 title={p.moduleName}>{p.name}</h2>
      <ModulePage module={p.module} panel={p.id} kind={p.kind} name={p.name} height={p.height} subject={subject} />
    </section>
  ));
}
