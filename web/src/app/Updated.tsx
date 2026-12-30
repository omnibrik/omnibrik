// CRM обновили, а вкладка открыта со старым интерфейсом. Сама страница не перезагружается: в ней может быть недописанный текст.
import { RefreshCw } from 'lucide-react';
import { tr } from '@crm/shared/i18n';
import { useGet } from './api';

export interface Installed {
  version: string;
  /** Вышла новая версия, и этому человеку о ней сообщают. */
  next: { version: string; care: boolean; fix: boolean } | null;
}
/** Перечитывается вместе со всем остальным, когда сервер вернулся после перерыва. */
export const useVersion = () => useGet<Installed>('/system/version', { staleTime: Infinity, refetchOnWindowFocus: false });

let opened: string | undefined;
export function UpdatedBar() {
  const { data } = useVersion();
  opened ??= data?.version;
  if (!data || data.version === opened) return null;
  return (
    <div className="offline-bar" role="status">
      <RefreshCw size={17} aria-hidden="true" />
      <p>{tr('CRM обновилась до версии {version}. Допишите начатое и обновите страницу', { version: data.version })}</p>
      <button type="button" onClick={() => location.reload()}>{tr('Обновить страницу')}</button>
    </div>
  );
}
