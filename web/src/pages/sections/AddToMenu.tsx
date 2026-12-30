import { Plus } from 'lucide-react';
import { tr } from '@crm/shared/i18n';
import type { LinkKind } from '@crm/shared/menu';
import { api, useSend } from '../../app/api';
import { useMe } from '../../app/session';

/** Поставить только что созданное в боковое меню одним нажатием. */
export function AddToMenu({ kind, id }: { kind: Exclude<LinkKind, 'page' | 'url'>; id: string }) {
  const { menu } = useMe();
  const add = useSend(() => api.post('/menu/add', { kind, id }), { refresh: ['/me', '/menu'], done: tr('Добавлено в меню') });
  const path = kind === 'section' ? `/s/${id}` : `/${kind}s/${id}`;
  if (menu.some((e) => e.path === path || e.items?.some((x) => x.path === path))) return <span className="hint">{tr('Уже в меню')}</span>;
  return <button type="button" className="btn small" disabled={add.isPending} onClick={() => add.mutate()}><Plus size={14} /> {tr('Добавить в меню')}</button>;
}
