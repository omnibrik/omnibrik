// Общие части страницы «Модули»: состояние, права, скачивание файла.
import type { ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import type { HostView, PluginItem, PluginRules, RightView } from '@crm/shared/plugin';
import { Pill } from '../../../ui/kit';

export const HOME = '/settings/modules';
export const FRESH = ['/modules'];

/** GET /modules */
export interface ModulesReply {
  items: PluginItem[];
  rules: PluginRules;
}

export function ModuleState({ m }: { m: PluginItem }) {
  if (m.stopped) return <span className="status" data-bad>{tr('Остановлен')}</span>;
  if (m.state !== 'on') return <span className="status">{tr('Выключен')}</span>;
  if (m.unset) return <span className="status" data-bad>{tr('Нужно настроить')}</span>;
  return <span className="status" data-on>{tr('Работает')}</span>;
}

export const Part = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <section className="pm-part">
    <h2>{title}</h2>
    {hint && <p className="hint">{hint}</p>}
    {children}
  </section>
);

/** Что разрешено и куда уходят данные. marks: выделить то, чего раньше не одобряли. asks: модуль ещё только просит. */
export function Access({ rights, hosts, marks, asks }: { rights: RightView[]; hosts: HostView[]; marks?: boolean; asks?: boolean }) {
  const list = (items: { text: string; why: string; fresh: boolean }[]) => (
    <ul className="panel pm-facts">
      {items.map((x) => <li key={x.text}><span><b>{x.text}</b>{x.why && <small>{x.why}</small>}</span>{marks && x.fresh && <Pill color="blue">{tr('Новое')}</Pill>}</li>)}
    </ul>
  );
  return (
    <>
      <Part title={asks ? tr('Что он просит разрешить') : tr('Что ему разрешено')}>{rights.length ? list(rights) : <p className="hint">{tr('Ничего: к данным системы модуль не обращается.')}</p>}</Part>
      <Part title={tr('Куда уходят данные')}>{hosts.length ? list(hosts.map((h) => ({ text: h.host, why: h.why, fresh: h.fresh }))) : <p className="hint">{tr('Никуда: модуль работает только внутри вашей CRM.')}</p>}</Part>
    </>
  );
}

export function saveFile(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
