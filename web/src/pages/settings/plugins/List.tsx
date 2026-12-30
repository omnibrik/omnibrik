// Поставленные модули.
import { ChevronRight, Plus } from 'lucide-react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { useGet } from '../../../app/api';
import { useCan } from '../../../app/session';
import { Empty, Icon, Loading } from '../../../ui/kit';
import { Install } from './Install';
import { HOME, ModuleState, type ModulesReply } from './parts';

export function List({ adding }: { adding: boolean }) {
  const [, go] = useLocation();
  const keeper = useCan('modules');
  const { data, error } = useGet<ModulesReply>('/modules');
  if (error) return <Empty title={tr('Модули не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const button = keeper && <button type="button" className="btn primary" onClick={() => go(`${HOME}/new`)}><Plus size={16} /> {tr('Поставить модуль')}</button>;
  return (
    <>
      {data.items.length ? (
        <>
          <div className="api-top">
            <p className="hint">{tr('Модуль видит и делает только то, что разрешил администратор. Выключить или убрать его можно в любой момент, ваши данные останутся.')}</p>
            {button}
          </div>
          <div className="panel">
            {data.items.map((m) => (
              <button key={m.id} type="button" className="plain-row api-key pm-row" onClick={() => go(`${HOME}/${m.id}`)}>
                <span className="pm-icon"><Icon name={m.icon} /></span>
                <span>
                  <b>{m.name}</b>
                  <small>{m.about}</small>
                  {m.stopped && <small className="api-bad">{m.stopped}</small>}
                </span>
                <span className="api-side">
                  <ModuleState m={m} />
                  <small>{tr('Версия {version}', { version: m.version })}</small>
                  {m.pending && <small className="api-bad">{tr('Обновление ждёт вашего решения')}</small>}
                  {m.errors > 0 && <small className="api-bad">{tr('Ошибок за сутки: {n}', { n: m.errors })}</small>}
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          </div>
        </>
      ) : (
        <Empty title={tr('Модулей пока нет')} text={keeper ? tr('Модуль добавляет в систему готовое: базы, процессы, кнопки, страницы, новый канал переписки. Ставится за минуту из файла или по адресу.') : tr('Модуль добавляет в систему готовое: базы, процессы, кнопки, страницы, новый канал переписки. Ставит его администратор.')}>{button}</Empty>
      )}
      {adding && keeper && <Install start={null} onClose={() => go(HOME)} onDone={(id) => go(`${HOME}/${id}`, { replace: true })} />}
    </>
  );
}
