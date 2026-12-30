// Каталог: перечень модулей по адресу из настроек. Адреса нет: система никого ни о чём не спрашивает.
import { useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { CatalogItem } from '@crm/shared/plugin';
import { api, useGet, useSend } from '../../../app/api';
import { useCan } from '../../../app/session';
import { Empty, Icon, Loading } from '../../../ui/kit';
import { Install } from './Install';
import { HOME, type ModulesReply } from './parts';

function Address({ now, onClose }: { now: string | null; onClose?: () => void }) {
  const [url, setUrl] = useState(now ?? '');
  const save = useSend((catalog: string | null) => api.put('/modules/rules', { catalog }), { refresh: ['/modules'], done: tr('Адрес каталога сохранён'), onDone: onClose });
  return (
    <form className="form pm-settings" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(url.trim() || null); }}>
      <label className="input-field">
        <span>{tr('Адрес каталога')}</span>
        <input className="input" type="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        <small className="hint">{tr('Файл JSON с перечнем модулей: его даёт тот, кто их выпускает, или ведёт ваша компания. Система открывает его, только когда вы смотрите каталог.')}</small>
      </label>
      <div className="row">
        <button className="btn primary" disabled={save.isPending || url.trim() === (now ?? '')}>{tr('Сохранить')}</button>
        {now && <button type="button" className="btn" disabled={save.isPending} onClick={() => save.mutate(null)}>{tr('Убрать каталог')}</button>}
      </div>
    </form>
  );
}

export function Catalog() {
  const [, go] = useLocation();
  const keeper = useCan('modules');
  const mine = useGet<ModulesReply>('/modules');
  const list = useGet<{ items: CatalogItem[] }>(keeper && mine.data?.rules.catalog ? '/modules/catalog' : null, { staleTime: 60_000, refetchOnWindowFocus: false });
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  if (mine.error) return <Empty title={tr('Каталог не открылся')} text={mine.error.message} />;
  if (!mine.data) return <Loading />;
  if (!keeper) return <Empty title={tr('Каталог смотрит тот, кто ставит модули')} text={tr('Это администратор и роли, которым он это доверил.')} />;
  const { catalog } = mine.data.rules;
  if (!catalog) {
    return (
      <>
        <p className="hint pm-about">{tr('Каталог не подключён, и сама система никуда за модулями не обращается. Без каталога модуль ставят из файла или по его адресу.')}</p>
        <Address now={null} />
      </>
    );
  }
  return (
    <>
      <div className="api-top">
        <p className="hint api-url">{catalog}</p>
        <button type="button" className="btn" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? tr('Закрыть') : tr('Изменить адрес')}</button>
      </div>
      {editing && <Address now={catalog} onClose={() => setEditing(false)} />}
      {list.error ? <Empty title={tr('Каталог не открылся')} text={list.error.message}><button type="button" className="btn" onClick={() => void list.refetch()}>{tr('Повторить')}</button></Empty>
        : !list.data ? <Loading /> : !list.data.items.length ? <Empty title={tr('В каталоге пусто')} text={tr('По этому адресу каталог есть, но модулей в нём нет.')} /> : (
          <ul className="panel pm-facts pm-catalog">
            {list.data.items.map((m) => (
              <li key={m.id}>
                <span className="pm-icon"><Icon name={m.icon} /></span>
                <span><b>{m.name}</b><small>{m.about}</small><small>{[m.author, tr('Версия {version}', { version: m.version })].filter(Boolean).join(' · ')}</small></span>
                {m.installed && !m.newer ? <button type="button" className="btn" onClick={() => go(`${HOME}/${m.id}`)}>{tr('Уже стоит')}</button>
                  : <button type="button" className={m.newer ? 'btn' : 'btn primary'} onClick={() => setUrl(m.url)}>{m.newer ? tr('Обновить⟨до новой версии⟩') : tr('Посмотреть и поставить')}</button>}
              </li>
            ))}
          </ul>
        )}
      {url && <Install start={{ url }} onClose={() => setUrl(null)} onDone={(id) => go(`${HOME}/${id}`)} />}
    </>
  );
}
