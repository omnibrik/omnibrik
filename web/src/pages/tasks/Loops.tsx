// Шаг «Для каждой строки» в заявке: сколько строк обработано, с какими не вышло, кнопка остановки.
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { LoopView, RequestDetail } from '@crm/shared/runtime';
import { api, useSend } from '../../app/api';
import { ConfirmButton, Pill } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Block } from './parts';

function Loop({ loop, request }: { loop: LoopView; request: RequestDetail }) {
  const { total, done, failed, skipped, running } = loop;
  const passed = done + failed + skipped;
  const stop = useSend(() => api.post<{ skipped: number }>(`/requests/${request.id}/rows/stop`), {
    refresh: ['/requests', '/tasks'], onDone: (r) => say(tr('Остановлено. Пропущено {n} {n|строка|строки|строк}', { n: r.skipped })),
  });
  return (
    <li>
      <div>
        <b>{loop.name}</b>
        <small>{loop.base}</small>
      </div>
      {running ? request.can.stop && (
        <ConfirmButton className="btn small" title={tr('Остановить обработку строк?')} text={tr('Уже обработанные строки останутся как есть, остальные будут пропущены. Заявка пойдёт дальше.')} confirm={tr('Остановить')} onConfirm={() => stop.mutate()}>{tr('Остановить')}</ConfirmButton>
      ) : <Pill color={loop.stopped ? 'slate' : failed ? 'orange' : 'green'}>{loop.stopped ? tr('Остановлено') : tr('Закончено')}</Pill>}
      <div className="tk-loop" aria-live="polite">
        <progress max={Math.max(total, 1)} value={total ? passed : 1} aria-label={loop.name} />
        <p>
          {total ? tr('Обработано {done} из {total}', { done: passed, total }) : tr('Подходящих строк не нашлось')}
          {total > 0 && <small>{[tr('вышло: {n}', { n: done }), failed ? tr('с ошибкой: {n}', { n: failed }) : '', skipped ? tr('пропущено: {n}', { n: skipped }) : ''].filter(Boolean).join(', ')}</small>}
        </p>
        {loop.errors.length > 0 && (
          <details>
            <summary>{tr('Строки, с которыми не вышло')}</summary>
            <ul>
              {loop.errors.map((e, i) => <li key={e.rowId ?? i}>{e.rowId ? <Link href={`/bases/${loop.baseId}?row=${e.rowId}`}>{e.title || tr('Без названия')}</Link> : <span>{e.title || tr('Строка вам не открыта')}</span>}<small>{e.error}</small></li>)}
            </ul>
            {failed > loop.errors.length && <p className="hint">{tr('Показаны первые {n}', { n: loop.errors.length })}</p>}
          </details>
        )}
      </div>
    </li>
  );
}

export function Loops({ request }: { request: RequestDetail }) {
  if (!request.loops.length) return null;
  return (
    <Block title={tr('Обработка строк')}>
      <ul className="tk-loops">{request.loops.map((l) => <Loop key={l.id} loop={l} request={request} />)}</ul>
    </Block>
  );
}
