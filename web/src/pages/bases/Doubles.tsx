// Похожие строки базы: по каким полям искать, что нашлось и объединение, по одной группе или сразу всех точных совпадений.
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Combine } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { isCovered, isEmpty, kindOf, type FieldType } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { doubleFields, MATCH_TYPES } from '@crm/shared/match';
import { revealsAll } from '@crm/shared/rights';
import { api, ApiFail, refresh, useSend } from '../../app/api';
import { FieldValue, type Labels } from '../../ui/fields';
import { Chips, Dialog, Empty, Loading, Segmented } from '../../ui/kit';
import { say } from '../../ui/toast';
import { LimitBar } from './Limit';
import { MergeDialog, type Double } from './Merge';
import { RowCard } from './RowCard';
import { titleField, useBase, type BaseInfo } from './data';

interface Group { rows: Double[]; more: number; exact: boolean }
interface Reply { groups: Group[]; total: number; labels: Labels; limit?: { text: string } }
const PAGE = 20;
/** По самому значению не понять, что это: рядом нужно название поля. */
const NAMED: FieldType[] = ['number', 'money', 'date', 'datetime', 'bool'];
/** Столько групп объединяется за одно нажатие: каждую сервер проверяет заново. */
const AT_ONCE = 100;

const load = (baseId: string, body: object) => ({ queryKey: [`/data/bases/${baseId}/doubles`, body], queryFn: () => api.post<Reply>(`/data/bases/${baseId}/doubles`, body), gcTime: 30_000, retry: false });

/** Точные совпадения: расходиться нечему, поэтому главной становится самая старая строка группы. */
function ExactDialog({ base, look, onClose }: { base: BaseInfo; look: object; onClose: () => void }) {
  const { data, error } = useQuery(load(base.id, { ...look, exact: true, limit: AT_ONCE }));
  const [off, setOff] = useState<string[]>([]);
  const groups = (data?.groups ?? []).filter((g) => !g.more);
  const chosen = groups.filter((g) => !off.includes(g.rows[0].id));
  const merge = useSend(() => api.post<{ done: number; failed: number; errors: { message: string }[] }>(`/data/bases/${base.id}/merge`, { groups: chosen.map((g) => g.rows.map((r) => r.id)) }), {
    onDone: async (r) => {
      await refresh(`/bases/${base.id}`, '/rows', `/data/bases/${base.id}`);
      say(r.failed ? tr('Объединено групп: {n}. Остались как были: {failed}. {why}', { n: r.done, failed: r.failed, why: r.errors[0].message }) : tr('Объединено групп: {n}. Вернуть любую можно из корзины базы', { n: r.done }));
      onClose();
    },
  });
  return (
    <Dialog open wide onOpenChange={onClose} title={tr('Объединить точные совпадения')} about={tr('В этих группах ни одно значение не расходится. Останется самая старая строка, пустые поля дополнятся из остальных, а те уйдут в корзину. Вернуть можно 30 дней.')}>
      {error ? <Empty title={tr('Не получилось найти')} text={error.message} /> : !data ? <Loading /> : !groups.length ? <Empty title={tr('Точных совпадений нет')} text={tr('В каждой группе значения где-то расходятся, поэтому решать нужно человеку: откройте группу и сравните.')} /> : (
        <>
          <ul className="exact-list">
            {groups.map((g) => {
              const on = !off.includes(g.rows[0].id);
              return (
                <li key={g.rows[0].id}>
                  <label>
                    <input type="checkbox" checked={on} onChange={() => setOff(on ? [...off, g.rows[0].id] : off.filter((x) => x !== g.rows[0].id))} />
                    <span><b>{g.rows[0].title}</b><small>{tr('останется № {no}, в корзину: {others}', { no: g.rows[0].no, others: g.rows.slice(1).map((r) => tr('№ {no}', { no: r.no })).join(', ') })}</small></span>
                  </label>
                </li>
              );
            })}
          </ul>
          {data.total > groups.length && <p className="hint">{tr('Показаны первые {n} из {total}. Остальные появятся после этих.', { n: groups.length, total: data.total })}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
            <button type="button" className="btn primary" disabled={!chosen.length || merge.isPending} onClick={() => merge.mutate()}><Combine size={15} /> {merge.isPending ? tr('Объединяем…') : tr('Объединить {n} {n|группу|группы|групп}', { n: chosen.length })}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function Found({ base }: { base: BaseInfo }) {
  const fields = base.fields.filter((f) => MATCH_TYPES.includes(f.type) && (!isCovered(f) || revealsAll(base.grant)));
  const [chosen, setChosen] = useState(() => {
    const usual = doubleFields(fields, base.doubles?.length ? base.doubles : null);
    const name = titleField(base);
    return (usual.length ? usual : fields.filter((f) => f.id === name?.id)).slice(0, 5).map((f) => f.id);
  });
  const [match, setMatch] = useState<'any' | 'all'>('any');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Group | null>(null);
  const [exact, setExact] = useState(false);
  const [rowId, setRowId] = useState<string | null>(null);
  const look = { fields: chosen, match };
  const { data, error, isFetching } = useQuery({ ...load(base.id, { ...look, limit: PAGE, offset: page * PAGE }), enabled: chosen.length > 0, placeholderData: (old) => old });
  const merges = base.grant.edit !== 'none' && base.grant.remove !== 'none';
  if (!fields.length) return <Empty title={tr('Искать пока не по чему')} text={tr('Похожие строки находятся по тексту, телефону, почте, числу или дате, а таких полей в базе нет.')} />;
  const title = titleField(base);
  const facts = base.fields.filter((f) => f.id !== title?.id && (chosen.includes(f.id) || !isEmpty(data?.groups.flatMap((g) => g.rows).find((r) => !isEmpty(r.data[f.id]))?.data[f.id]))).sort((x, y) => Number(chosen.includes(y.id)) - Number(chosen.includes(x.id))).slice(0, 5);
  return (
    <>
      <div className="doubles-look">
        <div className="input-field">
          <span>{tr('По каким полям искать')}</span>
          <Chips options={fields.map((f) => ({ value: f.id, label: f.name }))} value={chosen} onChange={(next) => { setChosen(next.slice(-5)); setPage(0); }} />
          <small className="hint">{tr('Телефон, почта и текст сравниваются без учёта записи: скобки, регистр и лишние пробелы не мешают. Чтобы совпадали и местные номера без плюса, выберите страну в «Настройках», «Правила».')}</small>
        </div>
        {chosen.length > 1 && <Segmented label={tr('Когда строки похожи')} value={match} onChange={(m) => { setMatch(m); setPage(0); }} options={[{ value: 'any', label: tr('Совпало любое') }, { value: 'all', label: tr('Совпали все') }]} />}
      </div>
      {!chosen.length ? <Empty title={tr('Выберите хотя бы одно поле')} /> : error ? <Empty title={error instanceof ApiFail && error.code === 'limit' ? tr('Предел просмотров') : tr('Не получилось найти')} text={error.message} /> : !data ? <Loading /> : !data.total ? (
        <Empty title={tr('Похожих строк нет')} text={tr('По выбранным полям все строки разные.')} />
      ) : (
        <>
          <div className="doubles-head" aria-busy={isFetching}>
            <h2>{tr('{n|Нашлась|Нашлись|Нашлось} {n} {n|группа|группы|групп}', { n: data.total })}</h2>
            {merges && <button type="button" className="btn" onClick={() => setExact(true)}><Combine size={15} /> {tr('Объединить точные совпадения')}</button>}
          </div>
          <LimitBar text={data.limit?.text ?? null} />
          <ul className="doubles">
            {data.groups.map((g) => (
              <li key={g.rows[0].id} className="panel">
                {g.rows.map((r) => (
                  <button key={r.id} type="button" className="similar-item" onClick={() => setRowId(r.id)}>
                    <span><b>{r.title}</b><small>{tr('№ {no}', { no: r.no })}</small></span>
                    <span className="row-facts">{facts.filter((f) => !isEmpty(r.data[f.id])).map((f) => <span key={f.id} title={f.name}>{NAMED.includes(kindOf(f)) && <small>{f.name} </small>}<FieldValue plain field={f} value={r.data[f.id]} labels={data.labels} data={r.data} /></span>)}</span>
                  </button>
                ))}
                <footer>
                  <span className="hint">{g.more > 0 ? tr('И ещё {n} {n|строка|строки|строк}: похоже, это заглушка, а не настоящий дубль', { n: g.more }) : g.exact ? tr('Точное совпадение') : tr('Есть расхождения')}</span>
                  {merges && g.rows.filter((r) => r.can).length > 1 && <button type="button" className="btn small" onClick={() => setOpen(g)}>{tr('Сравнить и объединить')}</button>}
                </footer>
              </li>
            ))}
          </ul>
          {data.total > PAGE && (
            <div className="doubles-pages">
              <button type="button" className="btn small" disabled={!page} onClick={() => setPage(page - 1)}>{tr('Назад')}</button>
              <span className="hint">{tr('Страница {n} из {total}', { n: page + 1, total: Math.ceil(data.total / PAGE) })}</span>
              <button type="button" className="btn small" disabled={(page + 1) * PAGE >= data.total} onClick={() => setPage(page + 1)}>{tr('Дальше')}</button>
            </div>
          )}
        </>
      )}
      {open && data && <MergeDialog base={base} rows={open.rows} labels={data.labels} onClose={() => setOpen(null)} onDone={() => setOpen(null)} />}
      {exact && <ExactDialog base={base} look={look} onClose={() => setExact(false)} />}
      {rowId && <RowCard key={rowId} id={rowId} base={base} onClose={() => setRowId(null)} />}
    </>
  );
}

export function Doubles({ id }: { id: string }) {
  const base = useBase(id);
  if (base.error) return <Empty title={tr('База недоступна')} text={base.error.message} />;
  if (!base.data) return <Loading />;
  return (
    <div className="page doubles-page">
      <Link href={`/bases/${id}`} className="link back"><ArrowLeft size={15} /> {tr('К строкам')}</Link>
      <h1>{tr('Похожие строки: {base}', { base: base.data.name })}</h1>
      {base.data.grant.view === 'none' ? <Empty title={tr('Строки вам не открыты')} /> : <Found base={base.data} />}
    </div>
  );
}
