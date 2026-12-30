// Удаление модуля: сначала видно, что исчезнет и что останется.
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { quoted, tr } from '@crm/shared/i18n';
import type { PluginCard, RemovePlan } from '@crm/shared/plugin';
import { api, queryClient, useGet, useSend } from '../../../app/api';
import { Dialog, Empty, Loading, Toggle } from '../../../ui/kit';
import { Note } from '../api/parts';
import { HOME, Part } from './parts';

export function Remove({ m, onClose }: { m: PluginCard; onClose: () => void }) {
  const [, go] = useLocation();
  const { data: plan, error } = useGet<RemovePlan>(`/modules/${m.id}/removal`, { staleTime: 0, gcTime: 0 });
  const [bases, setBases] = useState<string[]>([]);
  const drop = useSend(() => api.del(`/modules/${m.id}`, { bases }), {
    done: tr('Модуль «{name}» удалён', { name: m.name }),
    onDone: async () => {
      go(HOME, { replace: true });
      await queryClient.invalidateQueries({ predicate: (q) => !String(q.queryKey[0]).startsWith(`/modules/${m.id}`) });
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Удалить модуль «{name}»?', { name: m.name })}>
      {error ? <Empty title={tr('Не получилось посчитать, что исчезнет')} text={error.message} /> : !plan ? <Loading /> : (
        <div className="pm-preview">
          {plan.used.length > 0 && <Note kind="danger"><b className="pm-warn"><TriangleAlert size={16} aria-hidden="true" /> {tr('Его шаги стоят в ваших процессах')}</b><span>{tr('Заявки в этих процессах остановятся на таком шаге: {list}', { list: plan.used.join(', ') })}</span></Note>}
          {plan.gone.length > 0 && <Part title={tr('Уйдёт в архив')} hint={tr('Вернуть можно в разделе «Перенос и история»')}><ul className="pm-lines">{plan.gone.map((x) => <li key={`${x.title}${x.name}`}>{x.title} {quoted(x.name)}</li>)}</ul></Part>}
          {plan.stays.length > 0 && (
            <Part title={tr('Останется у вас')} hint={tr('Базы со строками не пропадут. Если они больше не нужны, отметьте их: база уйдёт в корзину, откуда её можно вернуть.')}>
              <ul className="panel pm-facts">
                {plan.stays.map((b) => <li key={b.path}><Toggle on={bases.includes(b.path)} onChange={(on) => setBases(on ? [...bases, b.path] : bases.filter((x) => x !== b.path))}><b>{b.name}</b><small>{tr('Строк: {n}', { n: b.rows })}</small></Toggle></li>)}
              </ul>
            </Part>
          )}
          <p className="hint">{tr('Настройки модуля, его секреты и собственные записи сотрутся. Журнал действий останется.')}</p>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
            <button type="button" className="btn danger" disabled={drop.isPending} onClick={() => drop.mutate()}>{bases.length ? tr('Удалить модуль и базы: {n}', { n: bases.length }) : tr('Удалить модуль')}</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
