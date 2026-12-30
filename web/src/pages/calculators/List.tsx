import { Archive, ArchiveRestore, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import type { CalculatorItem } from '@crm/shared/calculator';
import { CALCULATOR_SAMPLES } from '@crm/shared/calculator-samples';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, Empty, Icon, IconButton, Loading, PageHead, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import './calculators.css';
import { useBuilds } from './View';

function CreateDialog({ onClose }: { onClose: () => void }) {
  const [, go] = useLocation();
  const start = (sample: string) => {
    onClose();
    go(`/calculators/new${sample && `?sample=${sample}`}`);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новый калькулятор')} about={tr('Пример можно переделать под себя: поменять поля, формулы и названия.')}>
      <div className="calc-starts">
        <button type="button" onClick={() => start('')}>
          <span className="calc-icon"><Plus size={18} /></span>
          <span><b>{tr('С пустого листа')}</b><small>{tr('Свои поля и свои формулы')}</small></span>
        </button>
        {CALCULATOR_SAMPLES.map((s) => (
          <button key={s.id} type="button" onClick={() => start(s.id)}>
            <span className="calc-icon"><Icon name={s.icon} /></span>
            <span><b>{tr(s.name)}</b><small>{tr(s.about)}</small></span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

function Item({ c, builds }: { c: CalculatorItem; builds: boolean }) {
  const again = ['/calculators'];
  const restore = useSend(() => api.post(`/calculators/${c.id}/restore`), { refresh: again, done: tr('Калькулятор вернулся из архива') });
  const archive = useSend(() => api.post(`/calculators/${c.id}/archive`), {
    refresh: again, onDone: () => say(tr('Калькулятор «{name}» в архиве', { name: c.name }), () => restore.mutate()),
  });
  return (
    <li>
      <Link href={`/calculators/${c.id}`} className="calc-open">
        <span className="calc-icon"><Icon name={c.icon} /></span>
        <span><b>{c.name}</b><small>{c.about || tr('Без описания')}</small></span>
      </Link>
      {builds && (
        <span className="calc-acts">
          {c.archived ? <button type="button" className="btn small" disabled={restore.isPending} onClick={() => restore.mutate()}><ArchiveRestore size={13} /> {tr('Вернуть')}</button> : (
            <>
              <Link href={`/calculators/${c.id}/edit`} className="icon-btn" aria-label={tr('Изменить «{name}»', { name: c.name })} title={tr('Изменить')}><Pencil size={15} /></Link>
              <IconButton label={tr('Убрать «{name}» в архив', { name: c.name })} side="left" disabled={archive.isPending} onClick={() => archive.mutate()}><Archive size={15} /></IconButton>
            </>
          )}
        </span>
      )}
    </li>
  );
}

export function CalculatorList() {
  const builds = useBuilds();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const list = useGet<CalculatorItem[]>(archived ? '/calculators?archived=1' : '/calculators');
  if (list.error) return <Empty title={tr('Калькуляторы не загрузились')} text={list.error.message} />;
  return (
    <div className="page calc-page">
      <PageHead title={archived ? tr('Архив калькуляторов') : tr('Калькуляторы')} about={tr('Считают сделки, комиссии и обмен по вашим формулам')}
        actions={builds && !archived && <button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Создать калькулятор')}</button>} />
      {!list.data ? <Loading /> : list.data.length ? (
        <ul className="calc-list">{list.data.map((c) => <Item key={c.id} c={c} builds={builds} />)}</ul>
      ) : archived ? <Empty title={tr('Архив пуст')} text={tr('Сюда попадают калькуляторы, которые больше не нужны.')} />
        : builds ? <Empty title={tr('Калькуляторов пока нет')} text={tr('Начните с готового примера: обмен валюты, комиссия сотрудника или прибыль со сделки.')}><button type="button" className="btn primary" onClick={() => setCreating(true)}>{tr('Создать калькулятор')}</button></Empty>
          : <Empty title={tr('Вам пока ничего не открыто')} text={tr('Когда администратор откроет калькулятор вашей роли, он появится здесь.')} />}
      {builds && <div className="calc-foot"><Toggle on={archived} onChange={setArchived}>{tr('Показать архив')}</Toggle></div>}
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
