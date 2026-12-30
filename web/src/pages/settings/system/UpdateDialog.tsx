// Окно «Обновить»: откуда взять новую версию и когда начать. Открывается из меню, из уведомления и со страницы «Обновления и копии».
import './system.css';
import { CircleCheck, Download } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import type { Hours } from '@crm/shared/choices';
import { tr } from '@crm/shared/i18n';
import type { SystemView } from '@crm/shared/upgrade/system';
import { api, useGet, useSend } from '../../../app/api';
import { Dialog, Loading, Radios } from '../../../ui/kit';
import { useChoices } from '../Choices';
import { Line, ReleaseNews } from './News';
import { UploadRelease } from './upload';
import { size } from './words';

type From = 'online' | 'file';
type Start = 'now' | 'night';

function Body({ s, onClose }: { s: SystemView; onClose: () => void }) {
  const r = s.release!;
  const [, go] = useLocation();
  const { data: choices } = useChoices();
  const hours = choices?.values.updateHours as Hours | undefined;
  const [from, setFrom] = useState<From>('online');
  const [start, setStart] = useState<Start>('now');
  const ask = useSend(() => api.post('/system/asks', { kind: 'update', version: r.version, night: start === 'night' }), { refresh: ['/system'], onDone: () => { onClose(); go('/settings/system'); } });
  const todo = r.news.flatMap((n) => n.parts.filter((p) => p.kind === 'todo').flatMap((p) => p.items));
  const busy = (!!s.job && !s.job.result) || s.asks.some((a) => a.state !== 'done' && a.kind !== 'forget');
  // Скачать сама система может только то, о чём узнала по адресу.
  const missing = !r.ready && (from === 'file' || !r.url);
  return (
    <>
      {todo.length > 0 && <div className="sys-todo"><b>{tr('Нужно сделать')}</b><ul>{todo.map((x) => <li key={x}><Line>{x}</Line></li>)}</ul></div>}
      <details className="sys-what"><summary>{tr('Что нового')}</summary><ReleaseNews r={r} /></details>

      <section>
        <h3 id="sys-from">{tr('Откуда взять новую версию')}</h3>
        {r.ready ? <p className="sys-ok"><CircleCheck size={18} aria-hidden="true" /> {tr('Файл версии {version} уже на сервере, подпись верна', { version: r.version })}</p> : (
          <Radios<From> label={tr('Откуда взять новую версию')} value={from} onChange={setFrom}
            options={[
              { value: 'online', label: s.repo ? tr('Онлайн, с GitHub') : tr('Онлайн, по адресу выпусков'), hint: tr('CRM сама скачает файл ({size}) и проверит его подпись', { size: size(r.bytes) }) },
              { value: 'file', label: tr('Файлом⟨с компьютера⟩'), hint: tr('Если сервер не выходит в интернет: файл скачает этот компьютер') },
            ]}
            extra={{ file: (
              <ol className="sys-steps">
                {r.url && <li><a className="btn" href={r.url} target="_blank" rel="noopener noreferrer"><Download size={16} aria-hidden="true" /> {tr('Скачать {name}', { name: r.url.split('/').at(-1)! })}</a></li>}
                <li><UploadRelease>{tr('Загрузить его на сервер')}</UploadRelease></li>
              </ol>
            ) }} />
        )}
      </section>
      <section>
        <h3>{tr('Когда начать')}</h3>
        <Radios<Start> label={tr('Когда начать')} value={start} onChange={setStart}
          options={[
            { value: 'now', label: tr('Сейчас'), hint: tr('Вход закроется на несколько минут, страница откроется сама') },
            { value: 'night', label: tr('Ночью'), hint: hours ? tr('Между {from} и {to} по времени компании. До начала можно отменить', { from: hours.from, to: hours.to }) : undefined },
          ]} />
      </section>
      <p className="hint">{tr('Сначала система сделает полную копию и отрепетирует обновление на ней, люди в это время работают. Если что-то не сойдётся, она сама вернёт версию {version}.', { version: s.version })}</p>
      {s.asleep ? <p className="form-error" role="alert">{tr('Служба обновлений давно не отвечает: копии не делаются, обновить нельзя. Попросите хозяина сервера выполнить команду «crm check», а в Docker перезапустить CRM.')}</p>
        : busy && <p className="form-error" role="alert">{tr('Служба сейчас занята другой работой. Дождитесь её.')}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>{tr('Не сейчас')}</button>
        <button type="button" className="btn primary" disabled={busy || s.asleep || missing || ask.isPending} onClick={() => ask.mutate()}>{start === 'night' ? tr('Обновить ночью') : tr('Обновить⟨до новой версии⟩')}</button>
      </div>
    </>
  );
}

export function UpdateDialog({ onClose }: { onClose: () => void }) {
  const { data: s, error } = useGet<SystemView>('/system');
  const title = s?.release ? tr('Обновить CRM до версии {version}', { version: s.release.version }) : tr('Обновить CRM');
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()} title={title}>
      <div className="sys sys-update">
        {error && !s ? <p className="form-error">{error.message}</p> : !s ? <Loading /> : s.release ? <Body s={s} onClose={onClose} /> : <p className="hint">{tr('Стоит последняя версия, {version}.', { version: s.version })}</p>}
      </div>
    </Dialog>
  );
}
