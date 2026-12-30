import { ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { KeyView } from '@crm/shared/operations';
import { useGet } from '../../../app/api';
import { useDirectory, useMe } from '../../../app/session';
import { Empty, Loading, Toggle } from '../../../ui/kit';
import { KeyDialog } from './KeyDialog';
import { KeyState, Once, rightsText, when, type KeysReply } from './parts';

export function Keys() {
  const me = useMe();
  const d = useDirectory();
  const { data: all, error } = useGet<KeysReply>('/keys');
  // Подключения ИИ-агентов живут на своей вкладке: в API их ключи не работают.
  const data = all && { ...all, keys: all.keys.filter((k) => k.source !== 'agent') };
  const [open, setOpen] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [old, setOld] = useState(false);
  if (error) return <Empty title={tr('Ключи не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const button = <button type="button" className="btn primary" onClick={() => setOpen('new')}><Plus size={16} /> {tr('Создать ключ')}</button>;
  const gone = data.keys.filter((k) => k.state === 'revoked');
  const list = old ? data.keys : data.keys.filter((k) => k.state !== 'revoked');
  const who = (k: KeyView) => (k.agent ? tr('Агент {name}', { name: d.user(k.userId)?.name ?? '' }) : k.userId === me.id ? tr('От вашего имени') : tr('От имени: {name}', { name: d.user(k.userId)?.name ?? '' }));
  return (
    <>
      {data.keys.length ? (
        <>
          <div className="api-top">
            <p className="hint">{tr('По ключу с системой работает другая программа или сайт. Ключ может только то, что вы в нём разрешили.')}</p>
            {button}
          </div>
          {list.length > 0 && (
            <div className="panel">
              {list.map((k) => (
                <button key={k.id} type="button" className="plain-row api-key" onClick={() => setOpen(k.id)}>
                  <span>
                    <b>{k.name}</b> <code>{k.hint}…</code>
                    <small>{who(k)}{k.ownerId !== me.id && <>, {tr('отвечает {name}', { name: d.user(k.ownerId)?.name ?? '' })}</>}</small>
                    <small>{rightsText(k.rights, data.scopes)}</small>
                  </span>
                  <span className="api-side">
                    <KeyState k={k} />
                    <small>{k.seenAt ? tr('Последний запрос {when}', { when: when(k.seenAt) }) : tr('Запросов ещё не было')}</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          )}
          {gone.length > 0 && <div className="below"><Toggle on={old} onChange={setOld}>{tr('Показать отозванные: {n}', { n: gone.length })}</Toggle></div>}
        </>
      ) : (
        <Empty title={tr('Ключей пока нет')} text={tr('По ключу с системой работает другая программа или сайт. Ключ может только то, что вы в нём разрешите.')}>{button}</Empty>
      )}
      {open && (open === 'new' || data.keys.some((k) => k.id === open)) && (
        <KeyDialog key={open} data={data} k={data.keys.find((k) => k.id === open) ?? null} onClose={() => setOpen(null)} onToken={(t) => { setOpen(null); setToken(t); }} />
      )}
      {token && <Once title={tr('Ключ готов')} text={tr('Скопируйте его сейчас и сохраните там, где будете использовать. Больше система его не покажет.')} value={token} onClose={() => setToken(null)} />}
    </>
  );
}
