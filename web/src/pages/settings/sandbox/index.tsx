// «Настройки → Пробная копия»: создать, проверить, внедрить.
import { FlaskConical } from 'lucide-react';
import { useState } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import type { CopyState } from '@crm/shared/sandbox';
import { api, useGet, useSend } from '../../../app/api';
import { useCan } from '../../../app/session';
import { ConfirmButton, Empty, Loading, Segmented } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import '../config/config.css';
import { Check, useEnter } from './Check';
import { Create, ROWS } from './Create';
import { Deploy } from './Deploy';
import './sandbox.css';

function Ready({ s }: { s: CopyState }) {
  const agents = useCan('agents');
  const { enter, busy } = useEnter();
  const [again, setAgain] = useState(false);
  const drop = useSend(() => api.del('/copy'), { refresh: ['/copy'], done: tr('Копия удалена') });
  const when = s.madeAt && new Date(s.madeAt).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  if (again) {
    return (
      <section>
        <h2>{tr('Начать заново')}</h2>
        <p className="copy-warn">{tr('Нынешняя копия удалится вместе со всем, что в ней сделали и не внедрили.')}</p>
        <Create was={s.options} onCancel={() => setAgain(false)} />
      </section>
    );
  }
  return (
    <div className="copy-ready">
      <dl className="copy-facts">
        <div><dt>{tr('Создана')}</dt><dd>{[when, s.madeBy].filter(Boolean).join(', ')}</dd></div>
        {s.options && <div><dt>{tr('В базах')}</dt><dd>{tr(ROWS[s.options.rows])}{s.options.rows !== 'none' && `, ${tr('до {n} в каждой', { n: s.options.limit })}`}</dd></div>}
        <div><dt>{tr('Сейчас')}</dt><dd>{s.running ? tr('Работает') : tr('Спит. Проснётся, когда её откроют')}</dd></div>
      </dl>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={busy} onClick={() => enter(null)}><FlaskConical size={16} /> {tr('Открыть копию')}</button>
        <button type="button" className="btn" onClick={() => setAgain(true)}>{tr('Начать заново')}</button>
        <ConfirmButton title={tr('Удалить пробную копию?')} text={tr('Всё, что в ней сделали и не внедрили, пропадёт. Рабочую систему это не тронет.')} confirm={tr('Удалить')} disabled={drop.isPending} onConfirm={() => drop.mutate()}>{tr('Удалить')}</ConfirmButton>
      </div>
      {s.notes.length > 0 && <details className="copy-live" open={s.notes.length < 4}><summary><b>{tr('Что в копии не так, как в работе')}</b><span className="hint">{s.notes.length}</span></summary><ul className="cfg-lines copy-lines">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul></details>}
      {agents && <p className="hint">{tr('В копии может работать и ИИ-агент: отметьте в его подключении «Только пробная копия».')} <Link href="/settings/agents">{tr('ИИ-агенты')}</Link></p>}
    </div>
  );
}

export default function Sandbox() {
  const [path, go] = useLocation();
  const { data: s, error } = useGet<CopyState>('/copy', { refetchInterval: (q) => (q.state.data?.status === 'making' ? 1500 : false) });
  if (error) return <Empty title={tr('Не загрузилось')} text={error.message} />;
  if (!s) return <Loading />;
  if (s.status === 'making') return <div className="copy-making" role="status"><span className="spinner" /><div><b>{tr('Создаём копию')}</b><p className="hint">{s.stage}</p><p className="hint">{tr('Обычно это меньше минуты. Страницу можно закрыть.')}</p></div></div>;
  if (s.status !== 'ready') {
    return (
      <div className="copy-page">
        {s.status === 'broken' && <p className="copy-warn" role="alert">{s.error}</p>}
        <Create was={null} />
      </div>
    );
  }
  return (
    <div className="copy-page">
      <Segmented label={tr('Пробная копия')} value={path} onChange={go} options={[{ value: '/settings/sandbox', label: tr('Копия') }, { value: '/settings/sandbox/check', label: tr('Проверить') }, { value: '/settings/sandbox/deploy', label: tr('Внедрить') }]} />
      <Switch>
        <Route path="/settings/sandbox"><Ready s={s} /><div className="settings-parts copy-rules"><ChoiceGroupList group="copy" title={tr('Правила копии')} /></div></Route>
        <Route path="/settings/sandbox/check"><Check /></Route>
        <Route path="/settings/sandbox/deploy"><Deploy /></Route>
        <Route><Redirect to="/settings/sandbox" replace /></Route>
      </Switch>
    </div>
  );
}
