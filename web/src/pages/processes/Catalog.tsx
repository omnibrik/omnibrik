// «Из каталога»: готовый процесс, вопросы о том, что в этой компании имеется в виду, и черновик в конструкторе.
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { FRESH, PROCESS_GROUPS, processTexts, type CatalogAnswers, type CatalogAsk, type CatalogField, type CatalogItem, type CatalogMade, type CatalogNeed, type CatalogPlan, type ProcessGroup } from '@crm/shared/config/catalog';
import { tr } from '@crm/shared/i18n';
import { ApiFail, api, queryClient, useGet, useSend } from '../../app/api';
import { mainCurrency } from '@crm/shared/money';
import { Empty, Icon, Loading, NumberField, Select } from '../../ui/kit';
import { useSettled } from '../../ui/picks';
import { Shelf, ShelfRow, type ShelfPlace } from '../../ui/Shelf';
import { ChangeList, Warnings } from '../settings/config/PlanView';
import './catalog.css';

const groups = () => (Object.keys(PROCESS_GROUPS) as ProcessGroup[]).map((key) => ({ key, ...PROCESS_GROUPS[key] }));
export function ProcessCatalog({ place, onPlace, onOpen }: { place: ShelfPlace; onPlace: (p: ShelfPlace) => void; onOpen: (x: CatalogItem) => void }) {
  const { data, error } = useGet<CatalogItem[]>('/catalog', { staleTime: Infinity });
  if (error) return <Empty title={tr('Каталог не открылся')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <Shelf groups={groups()} items={data} groupOf={(x) => x.group} place={place} onPlace={onPlace}
      row={(x) => <ShelfRow icon={x.icon} name={x.name} about={x.about} onClick={() => onOpen(x)} />}
      weigh={processTexts}
      label={tr('Найти процесс')} hint={tr('Например, отпуск, оплата или склад')} none={tr('Такого процесса пока нет. Попробуйте другое слово или начните с пустого листа.')} />
  );
}

/** Пустое значение список не принимает, поэтому «оставить пустым» здесь отдельное слово. */
const NONE = 'none';
function Pick({ label, value, options, may, must, fresh, onChange }: { label: string; value: string; options: { value: string; label: string }[]; may: boolean; must?: boolean; fresh: string; onChange: (v: string) => void }) {
  return (
    <Select label={label} value={value || NONE} onChange={(v) => onChange(v === NONE ? '' : v)}
      options={[...options, ...(may || value === FRESH ? [{ value: FRESH, label: fresh }] : []), ...(must ? [] : [{ value: NONE, label: tr('Оставить пустым') }])]} />
  );
}

function Fields({ need, onChange }: { need: CatalogNeed; onChange: (f: CatalogField, v: string) => void }) {
  const list = need.fields ?? [];
  const fresh = list.filter((f) => f.value === FRESH);
  const gaps = list.filter((f) => !f.value);
  const added = list.filter((f) => f.added.length);
  if (!list.length) return null;
  return (
    <details className="pc-fields" open={gaps.length > 0 || undefined}>
      <summary>
        <span>{gaps.length ? tr('Не хватает полей: {n}', { n: gaps.length }) : fresh.length ? tr('Добавятся поля: {list}', { list: fresh.map((f) => f.name).join(', ') }) : added.length ? tr('В списки добавятся варианты') : tr('Все нужные поля нашлись')}</span>
        <ChevronRight size={15} className="cfg-arrow" aria-hidden="true" />
      </summary>
      <div className="pc-grid">
        {list.map((f) => (
          <div key={f.key} className="input-field">
            <span>{f.name}</span>
            <Pick label={tr('Поле «{name}»', { name: f.name })} value={f.value} options={f.options} may={need.may} fresh={tr('Создать такое поле')} onChange={(v) => onChange(f, v)} />
            {f.added.length > 0 && <small className="hint">{tr('Добавятся варианты: {list}', { list: f.added.join(', ') })}</small>}
          </div>
        ))}
      </div>
    </details>
  );
}

function Need({ need: n, onUse, onField }: { need: CatalogNeed; onUse: (v: string) => void; onField: (f: CatalogField, v: string) => void }) {
  const title = tr('{title} «{name}»', { title: n.title, name: n.name });
  return (
    <li className="input-field">
      <span>{title}</span>
      {(n.why.length > 0 || n.about) && <small className="hint">{n.why.length ? n.why.join('. ') : n.about}</small>}
      <Pick label={title} value={n.value} options={n.options} may={n.may} must={n.must} fresh={tr('Создать «{name}»', { name: n.name })} onChange={onUse} />
      {n.maybe && <small className="hint">{tr('Похожа ваша база «{name}». Если это одно и то же, выберите её.', { name: n.maybe })}</small>}
      {!n.value && <small className="hint pc-gap">{n.may ? tr('Место останется пустым. В черновике к нему приведёт кнопка «Проверить».') : tr('Подходящего нет, а создать такое у вас нет права. Место останется пустым, в черновике к нему приведёт кнопка «Проверить».')}</small>}
      {n.value === FRESH && !!n.whole?.length && <small className="hint">{tr('Поля: {list}', { list: n.whole.join(', ') })}</small>}
      <Fields need={n} onChange={onField} />
    </li>
  );
}

function Asked({ ask: a, value, onChange }: { ask: CatalogAsk; value: number | string; onChange: (v: number | string) => void }) {
  const label = a.kind === 'money' && mainCurrency() ? tr('{name}, {currency}', { name: a.name, currency: mainCurrency()! }) : a.name;
  return (
    <li className="input-field">
      <span>{label}</span>
      {a.kind === 'time' ? <input className="input num" type="time" aria-label={label} value={value} onChange={(e) => e.target.value && onChange(e.target.value)} /> : <NumberField label={label} min={a.min} max={a.max} value={value as number} onChange={onChange} />}
      {a.hint && <small className="hint">{a.hint}</small>}
    </li>
  );
}

export function FromCatalog({ item, onBack, onDone }: { item: CatalogItem; onBack: () => void; onDone: () => void }) {
  const [, go] = useLocation();
  const [a, setA] = useState<CatalogAnswers>({});
  const [name, setName] = useState<string | null>(null);
  const [numbers, setNumbers] = useState<Record<string, number | string>>({});
  // Пока человек печатает, сервер не спрашиваем.
  const now = JSON.stringify({ name: name ?? '', numbers });
  const settled = useSettled(now);
  const typed = JSON.parse(settled) as { name: string; numbers: typeof numbers };
  const body: CatalogAnswers = { ...a, ...(typed.name.trim() ? { name: typed.name.trim() } : {}), ...(Object.keys(typed.numbers).length ? { numbers: typed.numbers } : {}) };
  const plan = useQuery<CatalogPlan, ApiFail>({
    queryKey: ['/catalog/plan', item.id, JSON.stringify(body)], queryFn: () => api.post<CatalogPlan>(`/catalog/${item.id}/plan`, body), staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, placeholderData: (old) => old,
  });
  const create = useSend(() => api.post<CatalogMade>(`/catalog/${item.id}/create`, { ...body, stamp: plan.data?.plan.stamp }), {
    done: tr('Черновик создан'),
    onDone: async ({ id }) => {
      onDone();
      go(`/processes/${id}`);
      // Вместе с процессом могли появиться базы, роли и статьи.
      await queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== '/catalog/plan' });
    },
  });
  const p = plan.data;
  const busy = create.isPending || plan.isFetching || now !== settled;
  const shown = p?.item ?? item;
  /** Другая база: ответы о полях прежней больше ничего не значат. */
  const use = (n: CatalogNeed, v: string) => setA({ ...a, use: { ...a.use, [n.ref]: v }, fields: Object.fromEntries(Object.entries(a.fields ?? {}).filter(([k]) => !n.fields?.some((f) => f.key === k))) });
  return (
    <form className="pc" onSubmit={(e) => { e.preventDefault(); if (!busy && p && !p.plan.problems.length) create.mutate(undefined, { onError: (x) => x.status === 409 && void plan.refetch() }); }}>
      <button type="button" className="link" onClick={onBack}><ArrowLeft size={15} /> {tr('Весь каталог')}</button>
      <header className="sc-head"><Icon name={item.icon} size={22} /><div><h2>{item.name}</h2><p className="hint">{item.about}</p></div></header>
      <section>
        <h3>{tr('Что будет происходить')}</h3>
        <ol className="pc-steps">
          <li data-start>{tr('Запуск: {start}', { start: shown.start })}</li>
          {shown.steps.map((s, i) => <li key={i} data-level={Math.min(s.level, 4) || undefined}>{s.text}</li>)}
        </ol>
        {item.from.length > 0 && <p className="hint">{tr('Такой процесс есть в шаблоне: {list}', { list: item.from.join(', ') })}</p>}
      </section>
      {plan.error ? <Empty title={tr('Каталог не открылся')} text={plan.error.message}><button type="button" className="btn" onClick={() => { setA({}); setNumbers({}); }}>{tr('Начать заново')}</button></Empty> : !p ? <Loading /> : (
        <>
          {p.asks.length > 0 && (
            <section>
              <h3>{tr('Подогнать под себя')}</h3>
              <p className="hint">{tr('Обычные ответы уже стоят. Потом всё это можно поправить в черновике.')}</p>
              <ul className="pc-needs">{p.asks.map((x) => <Asked key={x.key} ask={x} value={numbers[x.key] ?? x.value} onChange={(v) => setNumbers({ ...numbers, [x.key]: v })} />)}</ul>
            </section>
          )}
          <section>
            <h3>{tr('Что взять из вашей системы')}</h3>
            <p className="hint">{tr('Похожее уже подставлено. Проверьте и поправьте, если имеется в виду другое.')}</p>
            <ul className="pc-needs">
              {p.needs.map((n) => <Need key={n.ref} need={n} onUse={(v) => use(n, v)} onField={(f, v) => setA({ ...a, fields: { ...a.fields, [f.key]: v } })} />)}
              <li className="input-field"><span>{tr('Название процесса')}</span><input className="input" aria-label={tr('Название процесса')} maxLength={120} placeholder={p.name} value={name ?? ''} onChange={(e) => setName(e.target.value)} /></li>
            </ul>
          </section>
          {p.blanks.length > 0 && <p className="hint pc-gap">{tr('Останется незаполненным: {list}. До публикации это исправляют в черновике.', { list: p.blanks.join(', ') })}</p>}
          <Warnings list={[...p.notes.map((text) => ({ kind: 'note' as const, text })), ...p.plan.warnings.filter((w) => w.kind !== 'note')]} />
          {p.plan.problems.length > 0 && <div className="cfg-problems" role="alert"><b><CircleAlert size={17} aria-hidden="true" /> {tr('Создать пока нельзя')}</b><ul>{p.plan.problems.map((x, i) => <li key={i}>{x.text}</li>)}</ul></div>}
          {p.plan.changes.length > 0 && (
            <details className="panel cfg-part"><summary><b>{tr('Что появится в системе')}</b><span className="hint">{p.plan.changes.length}</span><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /></summary><ChangeList changes={p.plan.changes} /></details>
          )}
        </>
      )}
      <p className="hint">{tr('Получится черновик. Он ничего не делает, пока вы его не опубликуете.')}</p>
      <div className="dialog-actions">
        {busy && !!p && <span className="spinner" role="status" aria-label={tr('Загружаем…')} />}
        <button type="button" className="btn" disabled={create.isPending} onClick={onDone}>{tr('Отмена')}</button>
        <button type="submit" className="btn primary" disabled={busy || !p || p.plan.problems.length > 0}>{create.isPending ? tr('Создаём…') : tr('Создать черновик')}</button>
      </div>
    </form>
  );
}
