// Каждый процесс, за которым человек следит: сколько в работе, сколько застряло и где именно.
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { workText, type WatchProcess, type WatchProcesses } from '@crm/shared/watch';
import { useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Empty, Icon, IconButton, Loading } from '../../ui/kit';
import { Rules } from './Rules';

/** Во сколько раз дольше обычного, чтобы это стоило выделить. */
const SLOWER = 1.5;

/** «Контроль» открыт не всем: руководитель без права на процесс видит заявки своей команды, но не саму схему. */
function useOpens() {
  const d = useDirectory();
  return (p: WatchProcess): string => {
    const grant = d.process(p.id)?.grant;
    const step = p.worst ? `&step=${encodeURIComponent(p.worst.stepId)}` : '';
    return grant && (grant.edit || grant.watch !== 'none') ? `/processes/${p.id}?view=live${step}` : `/watch/requests?process=${p.id}`;
  };
}

function Time({ p, day }: { p: WatchProcess; day: number }) {
  const { now, usual } = p.time;
  if (now === null) return <span className="wt-none">{usual === null ? tr('мало законченных заявок') : tr('обычно {time}', { time: workText(usual, day) })}</span>;
  return (
    <span className="wt-time" data-slow={(usual !== null && now > usual * SLOWER) || undefined}>
      <b>{workText(now, day)}</b>
      {usual !== null && <small>{tr('обычно {time}', { time: workText(usual, day) })}</small>}
    </span>
  );
}

function Row({ p, day, to, onRules }: { p: WatchProcess; day: number; to: string; onRules: () => void }) {
  const list = `/watch/requests?process=${p.id}`;
  const cell = (name: string, n: number, href?: string) => (
    <td data-label={name} data-zero={!n || undefined}>{n > 0 && href ? <Link href={href} aria-label={tr('{name}: {n}. Показать заявки процесса «{process}»', { name, n, process: p.name })}>{n}</Link> : n}</td>
  );
  return (
    <tr>
      <th scope="row">
        <Link href={to} className="wt-process">
          <Icon name={p.icon} />
          <span>
            <b>{p.name}</b>
            {p.worst && <small>{p.worst.text}</small>}
          </span>
        </Link>
      </th>
      {cell(tr('В работе'), p.open)}
      {cell(tr('Застряло'), p.stuck, list)}
      {cell(tr('Просрочено'), p.late, `${list}&why=late`)}
      {cell(tr('Вернули'), p.returned)}
      {cell(tr('Упало'), p.failed, `${list}&why=error`)}
      <td className="wt-wide" data-label={tr('Время заявки')}><Time p={p} day={day} /></td>
      <td className="wt-act">{p.setup && <IconButton label={tr('Когда тревожить: {name}', { name: p.name })} onClick={onRules}><SlidersHorizontal size={17} /></IconButton>}</td>
    </tr>
  );
}

export function Processes() {
  const { data, error } = useGet<WatchProcesses>('/watch/processes', { refetchInterval: 60_000 });
  const [rules, setRules] = useState<WatchProcess | null>(null);
  const to = useOpens();
  if (error && !data) return <Empty title={tr('Процессы не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  if (!data.items.length) return <Empty title={tr('Следить пока не за чем')} text={tr('Здесь появятся процессы, за которые вы отвечаете, и те, где работает ваша команда.')} />;
  return (
    <>
      <div className="panel">
        <table className="wt-table">
          <thead>
            <tr>
              <th scope="col">{tr('Процесс')}</th><th scope="col">{tr('В работе')}</th><th scope="col">{tr('Застряло')}</th><th scope="col">{tr('Просрочено')}</th>
              <th scope="col" title={tr('Заявки, которые за неделю хотя бы раз вернули на доработку')}>{tr('Вернули')}</th><th scope="col" title={tr('Остановлены ошибкой прямо сейчас')}>{tr('Упало')}</th>
              <th scope="col" className="wt-wide" title={tr('От запуска до конца, по рабочим часам, за последнюю неделю')}>{tr('Время заявки')}</th><th />
            </tr>
          </thead>
          <tbody>{data.items.map((p) => <Row key={p.id} p={p} day={data.day} to={to(p)} onRules={() => setRules(p)} />)}</tbody>
        </table>
      </div>
      {rules && <Rules p={rules} common={data.common} day={data.day} floor={data.floor} onClose={() => setRules(null)} />}
    </>
  );
}
