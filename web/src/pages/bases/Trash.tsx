import { RotateCcw, Trash2 } from 'lucide-react';
import { FIELD_TYPES, type FieldType } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { ChoiceGroupList } from '../settings/Choices';
import { ConfirmButton, Dialog, Loading } from '../../ui/kit';

interface TrashReply {
  /** Сколько дней удалённое лежит в корзине. */
  days: number;
  /** Можно ли стереть строку раньше срока. */
  erase: boolean;
  rows: { id: string; no: number; title: string; deletedAt: string; deletedBy: string | null; reason: string | null; mergedNo: number | null }[];
  fields: { id: string; name: string; type: FieldType; deletedAt: string }[];
}
const day = (at: string) => new Date(at).toLocaleDateString(locale());

export function TrashList({ baseId }: { baseId: string }) {
  const d = useDirectory();
  const { data, error } = useGet<TrashReply>(`/bases/${baseId}/trash`);
  const back = { refresh: [`/bases/${baseId}`, '/directory'] };
  const row = useSend((id: string) => api.post(`/rows/${id}/restore`), { ...back, done: tr('Строка возвращена') });
  const erase = useSend((id: string) => api.post(`/rows/${id}/erase`), { ...back, done: tr('Строка стёрта насовсем') });
  const field = useSend((id: string) => api.post(`/fields/${id}/restore`), { ...back, done: tr('Поле возвращено') });
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  if (!data.rows.length && !data.fields.length) return <p className="hint">{tr('Корзина пуста. Удалённое хранится здесь {n} {n|день|дня|дней}.', { n: data.days })}</p>;
  return (
    <div className="trash">
      <p className="hint">{tr('Через {n} {n|день|дня|дней} после удаления всё стирается совсем.', { n: data.days })}</p>
      {data.fields.length > 0 && (
        <div className="panel">
          {data.fields.map((f) => (
            <div key={f.id} className="trash-item">
              <span><b>{tr('Поле «{name}»', { name: f.name })}</b><small>{tr('{FIELD_TYPES}, удалено {deletedAt}', { FIELD_TYPES: FIELD_TYPES[f.type], deletedAt: day(f.deletedAt) })}</small></span>
              <button type="button" className="btn small" onClick={() => field.mutate(f.id)}><RotateCcw size={14} /> {tr('Вернуть')}</button>
            </div>
          ))}
        </div>
      )}
      {data.rows.length > 0 && (
        <div className="panel">
          {data.rows.map((r) => (
            <div key={r.id} className="trash-item">
              <span><b>{r.title}</b><small>{r.mergedNo ? tr('№ {no}, объединена со строкой № {main} {date}', { no: r.no, main: r.mergedNo, date: day(r.deletedAt) }) : tr('№ {no}, удалена {date}', { no: r.no, date: day(r.deletedAt) })}{r.deletedBy && `, ${d.user(r.deletedBy)?.name ?? ''}`}</small>{r.reason && <small>{tr('Почему: {reason}', { reason: r.reason })}</small>}</span>
              {data.erase && (
                <ConfirmButton className="btn small" title={tr('Стереть строку «{title}» насовсем?', { title: r.title })} text={tr('Вместе с ней исчезнут её история и обсуждение. Вернуть её можно будет только из резервной копии всей системы. Заявки по этой строке останутся, а с ними и то, что в них записано.')} confirm={tr('Стереть')} onConfirm={() => erase.mutate(r.id)} disabled={erase.isPending}>
                  <Trash2 size={14} /> {tr('Стереть')}
                </ConfirmButton>
              )}
              <button type="button" className="btn small" onClick={() => row.mutate(r.id)}><RotateCcw size={14} /> {r.mergedNo ? tr('Разъединить') : tr('Вернуть')}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
/** Правила корзины одни на все базы. */
export const TrashRules = () => <div className="settings-parts base-rules"><ChoiceGroupList group="bases" only={(id) => id === 'rowReason' || id === 'rowErase'} title={tr('Правила для всех баз')} /></div>;
export const TrashDialog = ({ baseId, onClose }: { baseId: string; onClose: () => void }) => (
  <Dialog open wide onOpenChange={onClose} title={tr('Корзина')}><TrashList baseId={baseId} /></Dialog>
);
