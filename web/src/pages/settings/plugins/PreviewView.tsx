// Что сделает установка, обновление или возврат версии. Поставить можно только то, что здесь показано: сервер сверяет отпечаток.
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { Preview } from '@crm/shared/plugin';
import { api, ApiFail, queryClient, useSend } from '../../../app/api';
import { Empty, Icon, Loading, Toggle } from '../../../ui/kit';
import { Note } from '../api/parts';
import { ChangeList } from '../config/PlanView';
import { Access, Part } from './parts';

/** Файл, адрес, обновление, которое ждёт согласия, или прошлая версия. */
export type Target = { file: string } | { url: string } | { pending: string } | { revert: string; version: string };

const show = async (t: Target, take: string[]): Promise<Preview> =>
  'revert' in t ? (await api.post<{ preview: Preview }>(`/modules/${t.revert}/revert`, { version: t.version, dry: true, take })).preview : api.post<Preview>('/modules/preview', { ...t, take });
const apply = (t: Target, body: object) => ('revert' in t ? api.post(`/modules/${t.revert}/revert`, { version: t.version, ...body }) : api.post('/modules', { ...t, ...body }));

function Adds({ p }: { p: Preview }) {
  const lines = [
    [tr('Шаги для процессов'), p.adds.steps], [tr('Кнопки'), p.adds.buttons], [tr('Страницы и панели'), p.adds.panels], [tr('Каналы переписки'), p.adds.channels],
  ].filter(([, list]) => list.length) as [string, string[]][];
  const works = [
    p.adds.events.length > 0 && tr('реагирует на события системы'), p.adds.schedule > 0 && tr('работает по расписанию'), p.adds.hooks > 0 && tr('принимает запросы от других сервисов'),
  ].filter(Boolean) as string[];
  if (!lines.length && !works.length) return null;
  return (
    <Part title={tr('Что добавит')}>
      <dl className="cfg-contents">
        {lines.map(([name, list]) => <div key={name}><dt>{name}</dt><dd>{list.join(', ')}</dd></div>)}
        {works.length > 0 && <div><dt>{tr('Сам')}</dt><dd>{works.join(', ')}</dd></div>}
      </dl>
    </Part>
  );
}

function Signature({ p }: { p: Preview }) {
  return <><Trust p={p} />{p.key && <p className="hint pm-key">{tr('Ключ автора:')} <code>{p.key}</code></p>}</>;
}
function Trust({ p }: { p: Preview }) {
  if (p.sign === 'none') return <Note kind="warn">{tr('У файла нет подписи автора: проверить, кто его написал и не поменял ли его кто-то по дороге, нельзя. Ставьте, только если доверяете тому, от кого он.')}</Note>;
  if (p.from && p.sameAuthor) return <p className="hint">{tr('Подписан тем же автором, что и стоящая версия.')}</p>;
  return <p className="hint">{tr('Файл подписан и после подписи не менялся. Следующие обновления система примет только от этого автора.')}</p>;
}

export function PreviewView({ target, onDone, onCancel }: { target: Target; onDone: (p: Preview) => void; onCancel: () => void }) {
  const [take, setTake] = useState<string[]>([]);
  const [agreed, setAgreed] = useState(false);
  const { data: p, error, isFetching, refetch } = useQuery<Preview, ApiFail>({
    queryKey: ['@module-preview', JSON.stringify(target), take.join()], queryFn: () => show(target, take), staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, placeholderData: (old) => old,
  });
  const put = useSend(() => apply(target, { take, stamp: p!.stamp, consent: agreed }), {
    onDone: async () => {
      onDone(p!);
      // Модуль приносит базы, процессы, разделы и права, поэтому устареть могло всё.
      await queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== '@module-preview' });
    },
  });
  if (error) return <Empty title={tr('Этот модуль поставить нельзя')} text={error.message}><button type="button" className="btn" onClick={onCancel}>{tr('Назад')}</button></Empty>;
  if (!p) return <Loading />;
  const back = 'revert' in target;
  const busy = isFetching || put.isPending;
  return (
    <div className="pm-preview" aria-busy={busy}>
      <header className="pm-head">
        <span className="pm-icon"><Icon name={p.icon} size={22} /></span>
        <div>
          <h2>{p.name}</h2>
          <small>{[p.from ? tr('Версия {from} → {to}', { from: p.from, to: p.version }) : tr('Версия {version}', { version: p.version }), p.author].join(' · ')}</small>
        </div>
      </header>
      <p>{p.about}</p>
      <Signature p={p} />
      {p.problems.length > 0 && (
        <div className="cfg-problems" role="alert">
          <b><CircleAlert size={17} aria-hidden="true" /> {tr('Поставить нельзя, пока не исправлено')}</b>
          <ul>{p.problems.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      <Access asks marks={!!p.from} rights={p.rights} hosts={p.hosts} />
      {p.dropped.length > 0 && <Part title={tr('Больше не просит')}><ul className="pm-lines">{p.dropped.map((x) => <li key={x}>{x}</li>)}</ul></Part>}
      <Adds p={p} />
      {p.changes.length > 0 && <Part title={p.from ? tr('Что изменится в системе') : tr('Что появится в системе')}><div className="panel"><ChangeList changes={p.changes.map((c) => ({ ...c, part: '' }))} /></div></Part>}
      {p.kept.length > 0 && (
        <Part title={tr('Ваши правки останутся')} hint={tr('Это вы меняли сами, поэтому обновление их не трогает. Отметьте то, где хотите взять вариант автора.')}>
          <ul className="panel pm-facts">
            {p.kept.map((k) => (
              <li key={k.path}>
                <Toggle on={take.includes(k.path)} onChange={(on) => setTake(on ? [...take, k.path] : take.filter((x) => x !== k.path))}><b>{k.title}</b>{k.lines.map((l) => <small key={l}>{l}</small>)}</Toggle>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {p.warnings.length > 0 && <Note kind="warn"><b className="pm-warn"><TriangleAlert size={16} aria-hidden="true" /> {tr('Обратите внимание')}</b><ul className="pm-lines">{p.warnings.map((x) => <li key={x}>{x}</li>)}</ul></Note>}
      {p.consent && !p.problems.length && <div className="pm-consent"><Toggle on={agreed} onChange={setAgreed}>{p.from ? tr('Разрешаю модулю новые права и адреса, которые перечислены выше') : tr('Разрешаю модулю всё, что перечислено выше')}</Toggle></div>}
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={put.isPending} onClick={onCancel}>{tr('Отмена')}</button>
        <button type="button" className="btn primary" disabled={busy || p.problems.length > 0 || (p.consent && !agreed)} onClick={() => put.mutate(undefined, { onError: (e) => e.status === 409 && void refetch() })}>
          {put.isPending ? tr('Ставим…') : back ? tr('Вернуть версию {version}', { version: p.version }) : p.from ? tr('Обновить⟨до новой версии⟩') : tr('Поставить модуль')}
        </button>
      </div>
    </div>
  );
}
