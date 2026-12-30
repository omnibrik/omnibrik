// Нет связи. Полоса сверху, пока человек работает, и отдельная страница, если CRM открыли уже без связи.
import { CloudOff, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { tr } from '@crm/shared/i18n';
import { queryClient } from './api';
import { checkNow, missed, onReturn, useLost } from './net';

onReturn(() => void queryClient.invalidateQueries({ refetchType: 'active' }));

export function OfflineBar() {
  const { lost, updating } = useLost();
  if (!lost) return null;
  return (
    <div className="offline-bar" role="status">
      {updating ? <RefreshCw size={17} aria-hidden="true" /> : <CloudOff size={17} aria-hidden="true" />}
      <p>{updating ? tr('CRM обновляется, это займёт несколько минут. Введённое останется на экране') : tr('Нет связи. Введённое останется на экране, отправьте его, когда связь вернётся')}</p>
      <button type="button" onClick={checkNow}>{tr('Проверить')}</button>
    </div>
  );
}

const RELOADED = 'crm-reloaded';
/** Открыть страницу заново, но не чаще раза в минуту: иначе она перезагружалась бы без конца. */
export function reloadOnce(): void {
  if (Date.now() - Number(sessionStorage.getItem(RELOADED)) < 60_000) return;
  sessionStorage.setItem(RELOADED, String(Date.now()));
  location.reload();
}

/** whole: не загрузился сам раздел, а не данные, поэтому открывать нужно всю страницу. */
export function OfflinePage({ whole }: { whole?: boolean }) {
  const { lost, updating } = useLost();
  const waited = useRef(false);
  // Сама открывается, как только сервер ответит.
  useEffect(() => missed(), []);
  useEffect(() => {
    if (lost) waited.current = true;
    else if (waited.current && whole) reloadOnce();
  }, [lost, whole]);
  return (
    <main className="offline">
      {updating ? <RefreshCw size={34} aria-hidden="true" /> : <CloudOff size={34} aria-hidden="true" />}
      <h1>{updating ? tr('CRM обновляется') : tr('Нет связи')}</h1>
      <p>{updating ? tr('Обычно это занимает несколько минут. Страница откроется сама.') : tr('Проверьте интернет. Страница откроется сама, как только связь вернётся.')}</p>
      <p className="hint">{tr('Начатые задачи, заявки и сообщения сохранены: продолжите с того же места.')}</p>
      <button type="button" className="btn primary" onClick={() => location.reload()}>{tr('Повторить')}</button>
    </main>
  );
}
