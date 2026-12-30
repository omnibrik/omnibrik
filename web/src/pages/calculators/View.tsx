// Калькулятор в работе: отдельная страница и блок для раздела меню.
import { ArrowLeft, Pencil, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { calcDefaults, type CalculatorItem } from '@crm/shared/calculator';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { buildsCalculators } from '@crm/shared/rights';
import { api, useGet } from '../../app/api';
import { useMe } from '../../app/session';
import { FieldsForm } from '../../ui/fields';
import { Empty, Loading, PageHead } from '../../ui/kit';
import { Results, useCalculated, type Answer } from './calc';

export const useBuilds = () => buildsCalculators(useMe().access);

function Calculator({ item }: { item: CalculatorItem }) {
  const [data, setData] = useState<RowData>(() => calcDefaults(item.def));
  const state = useCalculated(item.def, data, (clean) => api.post<Answer>(`/calculators/${item.id}/run`, { data: clean }));
  const touched = JSON.stringify(data) !== JSON.stringify(calcDefaults(item.def));
  return (
    <div className="calc-board">
      {item.def.fields.length > 0 && (
        <section className="calc-panel" aria-label={tr('Данные для расчёта')}>
          <FieldsForm fields={item.def.fields} values={data} errors={state.wrong} onChange={setData} />
          {touched && <button type="button" className="btn" onClick={() => setData(calcDefaults(item.def))}><RotateCcw size={14} /> {tr('Очистить')}</button>}
        </section>
      )}
      <section className="calc-panel" aria-label={tr('Результат')}>
        <Results def={item.def} state={state} />
        {item.def.note && <p className="calc-note">{item.def.note}</p>}
      </section>
    </div>
  );
}

/** Готовый блок: его вставляет раздел меню. Доступ проверяет сервер. */
export function CalculatorBlock({ id }: { id: string }) {
  const { data, error } = useGet<CalculatorItem>(`/calculators/${id}`);
  if (error) return <Empty title={tr('Калькулятор недоступен')} text={error.message} />;
  // Новая версия может спрашивать другое, поэтому начинается с чистых полей.
  return data ? <Calculator key={data.version} item={data} /> : <Loading />;
}

export function CalculatorPage({ id }: { id: string }) {
  const builds = useBuilds();
  const { data, error } = useGet<CalculatorItem>(`/calculators/${id}`);
  if (error) return <Empty title={tr('Калькулятор недоступен')} text={error.message}><Link href="/calculators" className="btn">{tr('Все калькуляторы')}</Link></Empty>;
  if (!data) return <Loading />;
  return (
    <div className="page calc-page">
      <PageHead title={data.name} about={data.about}
        actions={(
          <>
            <Link href="/calculators" className="btn"><ArrowLeft size={15} /> {tr('Все калькуляторы')}</Link>
            {builds && !data.archived && <Link href={`/calculators/${id}/edit`} className="btn"><Pencil size={14} /> {tr('Изменить')}</Link>}
          </>
        )} />
      <Calculator key={data.version} item={data} />
    </div>
  );
}
