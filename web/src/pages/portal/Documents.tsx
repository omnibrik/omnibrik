// Документы клиента. Согласие он даёт на той же странице, что и по ссылке из письма: второго способа нет.
import { CircleCheck, CircleX, Download, FileText } from 'lucide-react';
import { tr } from '@crm/shared/i18n';
import type { PortalDocument } from '@crm/shared/portal';
import { useGet } from '../../app/api';
import { Loading } from '../../ui/kit';
import { day } from './Home';

const url = (id: string) => `/api/portal/files/${id}`;
export function Documents({ list }: { list: PortalDocument[] }) {
  return (
    <ul className="panel portal-docs">
      {list.map((d) => (
        <li key={d.id}>
          <FileText size={18} aria-hidden="true" />
          <div>
            <b>{d.title}</b>
            <small className="hint">{d.number && !d.title.includes(d.number) ? tr('№ {no} от {date}', { no: d.number, date: day(d.at) }) : day(d.at)}</small>
            {d.agreed && <small className="portal-agreed" data-no={d.agreed === 'refused' || undefined}>{d.agreed === 'agreed' ? <CircleCheck size={14} aria-hidden="true" /> : <CircleX size={14} aria-hidden="true" />} {d.agreed === 'agreed' ? tr('Вы согласились') : tr('Вы отказались')}{d.sheet && <> <a href={url(d.sheet)} target="_blank" rel="noreferrer">{tr('Лист с отметкой')}</a></>}</small>}
          </div>
          <div className="portal-acts">
            {d.agree && <a className="btn primary small" href={d.agree} target="_blank" rel="noreferrer">{tr('Прочитать и ответить')}</a>}
            {d.pdf && <a className="btn small" href={url(d.pdf)} target="_blank" rel="noreferrer">{tr('Открыть')}</a>}
            {d.word && <a className="btn small" href={url(d.word)} aria-label={tr('Скачать «{name}» в Word', { name: d.title })}><Download size={14} /> Word</a>}
          </div>
        </li>
      ))}
    </ul>
  );
}
export function DocumentsPage() {
  // Ответ на просьбу о согласии дают в соседней вкладке: вернувшись, человек видит его сразу.
  const { data, error } = useGet<PortalDocument[]>('/portal/documents', { staleTime: 0 });
  return (
    <section>
      <h1>{tr('Документы')}</h1>
      {error && !data ? <p className="portal-none">{error.message}</p> : !data ? <Loading /> : data.length ? <Documents list={data} /> : <p className="portal-none">{tr('Документов пока нет. Когда мы их подготовим, они появятся здесь.')}</p>}
    </section>
  );
}
