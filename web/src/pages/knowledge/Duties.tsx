// «Нужно прочитать»: статьи, которые мне назначили. Показывается в базе знаний и на главной.
import './knowledge.css';
import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, type KbDuty } from '@crm/shared/knowledge';
import { useGet } from '../../app/api';
import { dayText } from './data';

export const dueText = (d: KbDuty) => (d.late ? tr('Срок прошёл {date}', { date: dayText(d.dueOn) }) : tr('До {date}', { date: dayText(d.dueOn) }));
export function Duties({ className }: { className?: string }) {
  const { data } = useGet<KbDuty[]>('/knowledge/mine');
  if (!data?.length) return null;
  return (
    <section className={className ?? 'kb-duties'}>
      <h2>{tr('Нужно прочитать')} <span>{data.length}</span></h2>
      <ul className="panel kb-duty-list">
        {data.map((x) => (
          <li key={x.articleId}>
            <Link href={articleUrl(x.articleId)}>
              <span><b>{x.title}</b><small data-late={x.late || undefined}>{dueText(x)}{x.again && `. ${tr('Статья изменилась, прочитайте снова')}`}</small></span>
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
