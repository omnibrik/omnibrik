// Несохранённая правка. Страница говорит useUnsaved(changed), и тогда переход по меню, ссылке, «Назад» и закрытие вкладки сначала спрашивают.
import { useEffect, useState } from 'react';
import { navigate, useBrowserLocation, type BrowserLocationHook } from 'wouter/use-browser-location';
import { tr } from '@crm/shared/i18n';
import { afterBack, afterClose, goingAhead, isReturning, stepBack, stepped } from '../ui/back';
import { Dialog } from '../ui/kit';
import { blocked, editing, forget, unsaved } from '../ui/unsaved';

export { useUnsaved } from '../ui/unsaved';
let ask: ((leave: () => void) => void) | null = null;

const move: typeof navigate = (to, options) => {
  if (!options?.replace) stepped();
  goingAhead(new URL(String(to), location.href).pathname);
  navigate(to, options);
};
const go: typeof navigate = (to, options) => {
  if (ask && blocked(new URL(String(to), location.href).pathname)) ask(() => move(to, options));
  else if (isReturning()) {
    // Отступать некуда (окно открыли по прямой ссылке): адрес страницы встаёт на место адреса окна.
    if (!stepBack()) move(to, { ...options, replace: true });
  } else afterBack(() => move(to, options));
};
/** Для <Router hook>: через него идут все ссылки и переходы. */
export const useGuardedLocation: BrowserLocationHook = (options) => [useBrowserLocation(options)[0], go];

addEventListener('beforeunload', (e) => {
  if (unsaved()) e.preventDefault();
});
// «Назад» и «Вперёд»: адрес уже сменился, а страница ещё на месте. Возвращаем адрес и спрашиваем.
addEventListener('popstate', (e) => {
  const here = editing();
  if (!here || !ask || !blocked(location.pathname)) return;
  e.stopImmediatePropagation();
  history.pushState(null, '', here);
  ask(() => history.back());
}, true);

export function LeaveDialog() {
  const [leave, setLeave] = useState<(() => void) | null>(null);
  useEffect(() => {
    ask = (fn) => setLeave(() => fn);
    return () => { ask = null; };
  }, []);
  if (!leave) return null;
  const stay = () => setLeave(null);
  return (
    <Dialog open onOpenChange={(o) => !o && stay()} title={tr('Уйти без сохранения?')} about={tr('На этой странице есть изменения, которые вы не сохранили. Если уйти, они пропадут.')}>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={stay}>{tr('Остаться')}</button>
        <button type="button" className="btn danger" onClick={() => { forget(); stay(); afterClose(leave); }}>{tr('Уйти')}</button>
      </div>
    </Dialog>
  );
}
