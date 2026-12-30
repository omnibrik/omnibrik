// «Настройки», «Сервисы»: чужие серверы MCP, чьи инструменты становятся шагами процессов.
import { ChevronRight, Plus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { ConnectionView } from '@crm/shared/service';
import { api, useGet, useSend } from '../../../app/api';
import { Empty, Loading } from '../../../ui/kit';
import '../api/api.css';
import { when } from '../api/parts';
import { ConnectionDialog } from './ConnectionDialog';
import './connections.css';
import { Permits } from './Permits';

export interface ConnectionsReply {
  list: ConnectionView[];
  /** Адрес, на который сервис возвращает человека после входа. */
  back: string;
  inner: string[];
}
const HOME = '/settings/connections';

export function ConnectionState({ c }: { c: ConnectionView }) {
  const text = { new: tr('Не проверен'), login: tr('Нужно войти'), ok: tr('Работает'), error: tr('Не отвечает') }[c.status];
  return <span className="status" data-on={c.status === 'ok' || undefined} data-bad={c.status === 'error' || c.status === 'login' || undefined}>{text}</span>;
}

/** Сюда сервис возвращает человека после входа: обменять ответ на доступ и показать сам сервис. */
function Back() {
  const search = useSearch();
  const [, go] = useLocation();
  const sent = useRef(false);
  const finish = useSend(() => {
    const q = new URLSearchParams(search);
    const get = (k: string) => q.get(k) ?? undefined;
    return api.post<ConnectionView>('/connections/back', { state: q.get('state') ?? '', code: get('code'), iss: get('iss'), error: get('error') });
  }, { refresh: ['/connections'], onDone: (c) => go(`${HOME}/${c.id}`, { replace: true }) });
  useEffect(() => {
    // Код от сервиса одноразовый: второй запрос с ним уже ошибка.
    if (!sent.current) finish.mutate();
    sent.current = true;
  }, []);
  if (!finish.error) return <Loading />;
  return <Empty title={tr('Войти не получилось')} text={finish.error.message}><button type="button" className="btn primary" onClick={() => go(HOME, { replace: true })}>{tr('К списку сервисов')}</button></Empty>;
}

const newsOf = (c: ConnectionView) => c.tools.filter((t) => t.fresh || (t.allowed && t.gone) || t.news.length > 0).length;

function List({ open }: { open: string | null }) {
  const [, go] = useLocation();
  const { data, error } = useGet<ConnectionsReply>('/connections');
  if (error) return <Empty title={tr('Сервисы не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const button = <button type="button" className="btn primary" onClick={() => go(`${HOME}/new`)}><Plus size={16} /> {tr('Подключить сервис')}</button>;
  const current = data.list.find((c) => c.id === open);
  return (
    <div className="api">
      {data.list.length ? (
        <>
          <div className="api-top">
            <p className="hint">{tr('Разрешённые инструменты сервиса появляются в конструкторе как шаг «Инструмент сервиса».')}</p>
            {button}
          </div>
          <div className="panel">
            {data.list.map((c) => {
              const allowed = c.tools.filter((t) => t.allowed && !t.gone).length;
              const all = c.tools.filter((t) => !t.gone).length;
              const news = newsOf(c);
              return (
                <button key={c.id} type="button" className="plain-row api-key" onClick={() => go(`${HOME}/${c.id}`)}>
                  <span>
                    <b>{c.name}</b>
                    <small className="api-url">{c.url}</small>
                    {c.error && <small className="api-bad">{c.error}</small>}
                    {c.usedIn.length > 0 && <small>{tr('Используют: {list}', { list: c.usedIn.join(', ') })}</small>}
                  </span>
                  <span className="api-side">
                    <ConnectionState c={c} />
                    {all > 0 && <small>{tr('Разрешено инструментов: {n} из {all}', { n: allowed, all })}</small>}
                    {news > 0 && <small className="api-bad">{tr('Инструменты ждут решения: {n}', { n: news })}</small>}
                    {c.checkedAt && <small>{tr('Проверен {when}', { when: when(c.checkedAt) })}</small>}
                  </span>
                  <ChevronRight size={16} />
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <Empty title={tr('Сервисов пока нет')} text={tr('Таблицы, почта, доставка, бухгалтерия: у многих сервисов есть адрес для подключения по MCP. Вставьте его, и действия сервиса станут шагами процессов.')}>{button}</Empty>
      )}
      <Permits only="services" />
      {(open === 'new' || current) && <ConnectionDialog key={open} c={current ?? null} back={data.back} inner={data.inner} onClose={() => go(HOME)} onMade={(id) => go(`${HOME}/${id}`, { replace: true })} />}
    </div>
  );
}

export default function Connections() {
  const [path] = useLocation();
  const rest = path.slice(HOME.length + 1);
  return rest === 'back' ? <Back /> : <List open={rest || null} />;
}
