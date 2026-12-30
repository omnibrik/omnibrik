// Список шаблонов документов и выбор, с чего начать новый.
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Copy, FileUp, MoreHorizontal, Plus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { PAPER_SAMPLES } from '@crm/shared/paper-samples';
import type { PaperItem, PaperSource } from '@crm/shared/papers';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, Icon, Loading, PageHead, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { freshBox, SourcePick } from './Edit';
import './papers.css';

/** Открывает новый шаблон с начала, даже если такую же заготовку недавно бросили недописанной. */
function useFresh() {
  const [, go] = useLocation();
  return (query: string) => {
    sessionStorage.removeItem(freshBox(`?${query}`));
    go(`/papers/new?${query}`);
  };
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const open = useFresh();
  const d = useDirectory();
  const [source, setSource] = useState<PaperSource>({ kind: 'base', baseId: d.bases.length === 1 ? d.bases[0].id : null });
  const [asked, setAsked] = useState(false);
  const about = source.kind === 'base' ? source.baseId && `base=${source.baseId}` : source.processId && `process=${source.processId}`;
  const start = (more: string) => {
    if (!about) return setAsked(true);
    onClose();
    open([about, more].filter(Boolean).join('&'));
  };
  const option = (key: string, icon: ReactNode, name: string, text: string) => (
    <button key={key} type="button" onClick={() => start(key)}><span className="paper-icon">{icon}</span><span><b>{name}</b><small>{text}</small></span></button>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новый шаблон документа')} about={tr('Поля готового примера подставятся сами, а текст, таблицы и вид вы поменяете как нужно.')}>
      <SourcePick source={source} onChange={(s) => { setSource(s); setAsked(false); }} />
      {asked && <p className="form-error" role="alert">{source.kind === 'base' ? tr('Выберите базу: из её строк документ возьмёт данные') : tr('Выберите процесс: из его заявок документ возьмёт данные')}</p>}
      <div className="paper-starts">
        {PAPER_SAMPLES.map((s) => option(`sample=${s.id}`, <Icon name={s.icon} />, tr(s.name), tr(s.about)))}
        {option('', <Plus size={18} />, tr('С пустого листа'), tr('Соберите документ из блоков'))}
        {option('word=1', <FileUp size={18} />, tr('Свой файл Word'), tr('Документ .docx с метками на местах, куда встанут данные'))}
      </div>
    </Dialog>
  );
}

function Item({ p, list }: { p: PaperItem; list: PaperItem[] }) {
  const d = useDirectory();
  const open = useFresh();
  const again = ['/papers'];
  const restore = useSend(() => api.post(`/papers/${p.id}/restore`), { refresh: again, done: tr('Шаблон вернулся из архива') });
  const archive = useSend(() => api.post(`/papers/${p.id}/archive`), { refresh: again, onDone: () => say(tr('Шаблон «{name}» в архиве', { name: p.name }), () => restore.mutate()) });
  const order = useSend((ids: string[]) => api.put('/papers/order', { ids }), { refresh: again });
  const i = list.indexOf(p);
  const move = (by: -1 | 1) => {
    const ids = list.map((x) => x.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    order.mutate(ids);
  };
  const { source } = p.def;
  const from = source.kind === 'base' ? tr('Строка базы «{name}»', { name: d.base(source.baseId)?.name ?? tr('удалённая база') }) : tr('Заявка процесса «{name}»', { name: d.process(source.processId)?.name ?? tr('удалённый процесс') });
  const face = (
    <>
      <span className="paper-icon"><Icon name={p.icon} /></span>
      <span>
        <b>{p.name}</b>
        <small>{p.about ? `${from}. ${p.about}` : from}</small>
        {!!p.problems?.length && <small className="paper-broken">{p.problems[0]}</small>}
      </span>
    </>
  );
  return (
    <li>
      {p.archived ? <span className="paper-row">{face}</span> : <Link href={`/papers/${p.id}`} className="paper-row">{face}</Link>}
      <span className="paper-count">{p.made ? <>{tr('{n} {n|документ|документа|документов}', { n: p.made })}{p.last && <small>{tr('последний {no}', { no: p.last })}</small>}</> : tr('Ещё не создавали')}</span>
      {p.archived ? <button type="button" className="btn small" disabled={restore.isPending} onClick={() => restore.mutate()}><ArchiveRestore size={13} /> {tr('Вернуть')}</button> : (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Действия с шаблоном «{name}»', { name: p.name })}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
              <DropdownMenu.Item className="menu-item" onSelect={() => open(`copy=${p.id}`)}><Copy size={16} /> {tr('Сделать копию')}</DropdownMenu.Item>
              {i > 0 && <DropdownMenu.Item className="menu-item" onSelect={() => move(-1)}><ArrowUp size={16} /> {tr('Поднять выше')}</DropdownMenu.Item>}
              {i < list.length - 1 && <DropdownMenu.Item className="menu-item" onSelect={() => move(1)}><ArrowDown size={16} /> {tr('Опустить ниже')}</DropdownMenu.Item>}
              <DropdownMenu.Item className="menu-item" onSelect={() => archive.mutate()}><Archive size={16} /> {tr('Убрать в архив')}</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </li>
  );
}

export function PaperList() {
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const { data, error } = useGet<PaperItem[]>(archived ? '/papers?archived=1' : '/papers');
  if (error && !data) return <Empty title={tr('Шаблоны не загрузились')} text={error.message} />;
  return (
    <div className="page paper-page">
      <PageHead title={archived ? tr('Архив шаблонов') : tr('Документы')} about={tr('Счета, акты, договоры и этикетки по вашим шаблонам, в PDF и Word')}
        actions={!archived && <button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Создать шаблон')}</button>} />
      {!data ? <Loading /> : data.length ? <ul className="paper-list">{data.map((p) => <Item key={p.id} p={p} list={data} />)}</ul>
        : archived ? <Empty title={tr('Архив пуст')} text={tr('Сюда попадают шаблоны, которые больше не нужны. Созданные по ним документы остаются на месте.')} />
          : <Empty title={tr('Шаблонов пока нет')} text={tr('Создайте счёт или договор: дальше он будет заполняться сам, кнопкой в карточке строки, в заявке или шагом процесса.')}><button type="button" className="btn primary" onClick={() => setCreating(true)}>{tr('Создать шаблон')}</button></Empty>}
      <div className="paper-foot"><Toggle on={archived} onChange={setArchived}>{tr('Показать архив')}</Toggle></div>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
