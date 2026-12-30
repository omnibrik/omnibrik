// Страница по ссылке «Отписаться» из письма. Открывается без входа, поэтому useMe и useDirectory вызывать нельзя.
import { useEffect, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../app/api';
import { Loading } from '../../../ui/kit';
import './mail.css';

export default function Unsubscribe() {
  const [path] = useLocation();
  const url = `/mail/unsubscribe/${path.split('/')[2] ?? ''}`;
  // Ссылка помнит ящик, если компания решила, что отписываются от каждого отдельно.
  const box = new URLSearchParams(useSearch()).get('b');
  const from = box ? `?${new URLSearchParams({ b: box })}` : '';
  const { data, error } = useGet<{ address: string; off: boolean; box?: string }>(`${url}/about${from}`, { retry: false });
  const [off, setOff] = useState<'box' | 'all' | false | null>(null);
  const leave = useSend((what: 'box' | 'all') => api.post(what === 'box' ? url + from : url), { onDone: (_, what) => setOff(what) });
  const back = useSend(() => api.post(`${url}/back`), { onDone: () => setOff(false) });
  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const set = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
    set();
    dark.addEventListener('change', set);
    return () => dark.removeEventListener('change', set);
  }, []);
  const done = off ?? data?.off;
  const partly = !!data?.box && (off === 'box' || off === null);
  const fail = leave.error ?? back.error;
  return (
    <main className="gate">
      <div className="mail-gate" role="status">
        {error ? <><h1>{tr('Ссылка не подошла')}</h1><p>{tr('Возможно, она скопирована не целиком. Откройте её прямо из письма или ответьте на письмо и попросите больше не писать.')}</p></>
          : !data ? <Loading /> : done ? (
            <>
              <h1>{tr('Вы отписаны')}</h1>
              <p>{partly ? tr('С ящика {box} рассылки на адрес {address} больше не придут. С других наших ящиков они ещё могут приходить.', { address: data.address, box: data.box! }) : tr('На адрес {address} рассылки больше не придут. Письма о ваших заявках и ответы сотрудников останутся.', { address: data.address })}</p>
              {partly && <button type="button" className="btn primary" disabled={leave.isPending} onClick={() => leave.mutate('all')}>{tr('Не присылать никаких рассылок')}</button>}
              <button type="button" className="btn" disabled={back.isPending} onClick={() => back.mutate()}>{tr('Нажали случайно? Вернуть')}</button>
            </>
          ) : (
            <>
              <h1>{tr('Отписаться от рассылок?')}</h1>
              <p>{tr('На адрес {address} перестанут приходить новости и предложения. Письма о ваших заявках и ответы сотрудников останутся.', { address: data.address })}</p>
              <button type="button" className="btn primary" disabled={leave.isPending} onClick={() => leave.mutate('all')}>{data.box ? tr('Отписаться от всех рассылок') : tr('Отписаться')}</button>
              {data.box && <button type="button" className="btn" disabled={leave.isPending} onClick={() => leave.mutate('box')}>{tr('Только от писем с {box}', { box: data.box })}</button>}
            </>
          )}
        {fail && <p className="form-error" role="alert">{fail.message}</p>}
      </div>
    </main>
  );
}
