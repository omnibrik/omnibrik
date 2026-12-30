import { CalendarClock, ChartColumn, Plus, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { VIEWS, type ReportItem } from '@crm/shared/report';
import { api, useGet, useSend } from '../../app/api';
import { useCan, useDirectory } from '../../app/session';
import { Dialog, Empty, Loading, PageHead, Toggle } from '../../ui/kit';
import { readySamples } from './data';

/** С чего начать: с пустого или с готового отчёта. */
export function StartDialogReports({ onClose }: { onClose: () => void }) {
  const [, go] = useLocation();
  const d = useDirectory();
  const start = (id: string) => { onClose(); go(`/reports/new${id && `?sample=${id}`}`); };
  return (
    <Dialog wide open onOpenChange={(o) => !o && onClose()} title={tr('Новый отчёт')} about={tr('Готовый отчёт сразу посчитается по вашим данным. Дальше в нём можно поменять всё.')}>
      <div className="rp-gallery">
        <button type="button" onClick={() => start('')}><b><Plus size={16} aria-hidden="true" /> {tr('С пустого листа')}</b><small>{tr('Свой источник, показатели и вид')}</small></button>
        {readySamples(d).map((s) => <button key={s.id} type="button" onClick={() => start(s.id)}><b>{s.name}</b><small>{s.about}</small></button>)}
      </div>
    </Dialog>
  );
}

export function ReportList() {
  const builds = useCan('reports');
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const { data, error } = useGet<ReportItem[]>('/reports');
  const restore = useSend((id: string) => api.post(`/reports/${id}/restore`), { refresh: ['/reports'], done: tr('Отчёт вернулся') });
  if (error) return <Empty title={tr('Отчёты не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const list = data.filter((r) => r.archived === archived);
  return (
    <div className="page vw">
      <PageHead title={tr('Отчёты')} about={tr('Каждый видит в отчёте только те данные, которые ему открыты')} actions={builds && <button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Создать отчёт')}</button>} />
      {list.length ? (
        <ul className="panel rp-list">
          {list.map((r) => (
            <li key={r.id}>
              <Link href={`/reports/${r.id}`}>
                <ChartColumn size={18} aria-hidden="true" />
                <span><b>{r.name}</b><small>{r.about || r.source || tr('Источник вам не открыт')}</small></span>
                {r.schedule && <CalendarClock size={15} aria-label={tr('Приходит по расписанию')} />}
                <small className="hint">{tr(VIEWS[r.view].name)}</small>
              </Link>
              {r.archived && <button type="button" className="btn small" disabled={restore.isPending} onClick={() => restore.mutate(r.id)}><RotateCcw size={13} /> {tr('Вернуть')}</button>}
            </li>
          ))}
        </ul>
      ) : archived ? <Empty title={tr('Удалённых отчётов нет')} />
        : builds ? <Empty title={tr('Отчётов пока нет')} text={tr('Начните с готового: работа сотрудников, процессы, движение денег или сравнение команд.')} />
          : <Empty title={tr('Вам пока не открыли ни одного отчёта')} text={tr('Когда администратор откроет отчёт вашей роли, он появится здесь.')} />}
      {builds && (archived || data.some((r) => r.archived)) && <div className="rp-foot"><Toggle on={archived} onChange={setArchived}>{tr('Показать удалённые')}</Toggle></div>}
      {creating && <StartDialogReports onClose={() => setCreating(false)} />}
    </div>
  );
}
