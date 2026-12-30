// «Обновить до …» в меню у тех, кому компания сообщает о новых версиях. Не всплывает и не мешает: стоит, пока не обновят.
import { CircleArrowUp } from 'lucide-react';
import { Suspense, useState } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { SystemView } from '@crm/shared/upgrade/system';
import { part } from '../ui/part';
import { api } from './api';
import { useVersion } from './Updated';

const UpdateDialog = part(() => import('../pages/settings/system/UpdateDialog'), 'UpdateDialog');

export function UpdateItem() {
  const { data } = useVersion();
  const [open, setOpen] = useState(false);
  const [, go] = useLocation();
  if (!data?.next) return null;
  const name = tr('Обновить до {version}', { version: data.next.version });
  // Без службы обновлений и там, где файл собран для другой системы, кнопкой не обновиться: страница объясняет, как это сделать руками.
  const start = () => void api.get<SystemView>('/system').then((s) => (s.managed && !s.release?.other ? setOpen(true) : go('/settings/system')), () => go('/settings/system'));
  return (
    <>
      <button type="button" className="nav-item nav-update" title={name} onClick={start}><CircleArrowUp size={18} /><span>{name}</span></button>
      {open && <Suspense fallback={null}><UpdateDialog onClose={() => setOpen(false)} /></Suspense>}
    </>
  );
}
