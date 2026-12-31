// Остальные вкладки кабинета: отпуск, уведомления, вход, обучение.
import { useRef, useState } from 'react';
import { Link } from 'wouter';
import type { Cabinet, Mode, Passed } from '@crm/shared/cabinet';
import { locale, tr } from '@crm/shared/i18n';
import { ALWAYS, NOTICES, type NoticeKind } from '@crm/shared/notices';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Loading, Toggle } from '../../ui/kit';
import { awayText, MyAway, useAway } from '../people/Away';
import { dayText } from '../people/data';
import { MyContacts, MyDevices, MyPassword, MyWays } from '../settings/signin/Mine';
import { LearningToggle } from '../talk/HowTo';
import { NOTICE_BLOCKS } from './slots';

export function Vacation({ mode }: { mode: Mode }) {
  const d = useDirectory();
  const { data } = useAway();
  if (mode === 'edit') return <div className="me-narrow"><MyAway /></div>;
  if (!data) return <Loading />;
  return (
    <div className="panel">
      <dl className="me-fields">
        <div><dt>{tr('Отпуск')}</dt><dd>{(data.mine && awayText(data.mine)) ?? <span className="hint">{tr('не назначен')}</span>}</dd></div>
        {data.mine?.awayLater.map((x) => <div key={x.from}><dt>{tr('Следующий отпуск')}</dt><dd>{tr('с {date} по {date2}', { date: dayText(x.from), date2: dayText(x.until) })}</dd></div>)}
        <div><dt>{tr('Заместитель')}</dt><dd>{d.user(data.mine?.substituteId)?.name ?? <span className="hint">{tr('не выбран')}</span>}</dd></div>
      </dl>
      <p className="hint me-foot">{tr('Отпуск и заместителя отмечает руководитель или отдел кадров.')}</p>
    </div>
  );
}

const KINDS = (Object.keys(NOTICES) as NoticeKind[]).filter((k) => !ALWAYS.includes(k));
export function Notices({ c }: { c: Cabinet }) {
  const [muted, setMuted] = useState(c.muted);
  const save = useSend((next: NoticeKind[]) => api.put('/cabinet/notices', { muted: next }), { refresh: ['/cabinet'] });
  // Несколько быстрых нажатий уходят по очереди, чтобы последнее не обогнало предыдущее.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const put = (next: NoticeKind[]) => {
    setMuted(next);
    line.current = line.current.then(() => save.mutateAsync(next)).catch(() => setMuted(c.muted));
  };
  return (
    <>
      {NOTICE_BLOCKS.map((B, i) => <B key={i} />)}
      <p className="hint me-over">{tr('Снимите галочку с того, о чём вам не нужно сообщать.')}</p>
      <div className="panel me-notices">
        {KINDS.filter((k) => !c.must.includes(k)).map((k) => <Toggle key={k} on={!muted.includes(k)} onChange={(on) => put(on ? muted.filter((x) => x !== k) : [...muted, k])}>{tr(NOTICES[k])}</Toggle>)}
      </div>
      {c.must.length > 0 && <p className="hint me-under">{tr('Обязательными администратор сделал: {names}.', { names: c.must.map((k) => tr(NOTICES[k]).toLowerCase()).join(', ') })}</p>}
      <p className="hint me-under">{tr('О новых входах, сбросе пароля, правах и других важных событиях система сообщает всегда.')}</p>
    </>
  );
}

export function Security() {
  return (
    <div className="me-narrow">
      <section className="signin-part"><h2>{tr('Второй шаг')}</h2><MyWays /></section>
      <MyContacts />
      <MyPassword />
      <MyDevices />
    </div>
  );
}

export function Learning() {
  const { data } = useGet<Passed[]>('/cabinet/learning');
  return (
    <>
      <div className="me-learn"><LearningToggle /></div>
      <section className="me-part">
        <h2>{tr('Что уже пройдено')}</h2>
        {!data ? <Loading /> : !data.length ? <p className="hint">{tr('Здесь появятся инструкции, которые вы прочитали и отметили перед работой.')}</p> : (
          <div className="panel">
            {data.map((x) => (
              <div key={`${x.processId}${x.step}`} className="plain-row">
                <span><b>{x.step || x.process}</b><small>{x.step ? x.process : tr('Инструкция ко всему процессу')}</small></span>
                <span className="hint">{x.old ? tr('инструкцию с тех пор изменили') : new Date(x.at).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' })}</span>
              </div>
            ))}
          </div>
        )}
        {!!data?.length && <p className="hint me-under"><Link href="/tasks">{tr('Инструкции открываются в самих задачах')}</Link></p>}
      </section>
    </>
  );
}
