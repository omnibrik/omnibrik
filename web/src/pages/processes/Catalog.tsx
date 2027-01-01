// «Из каталога»: готовый процесс, вопросы о том, что в этой компании имеется в виду, и черновик в конструкторе.
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { EVERYONE, FRESH, PROCESS_GROUPS, processTexts, type CatalogAnswers, type CatalogAsk, type CatalogField, type CatalogItem, type CatalogMade, type CatalogNeed, type CatalogPlan, type CatalogStart, type Opens, type ProcessGroup } from '@crm/shared/config/catalog';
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

/** Роль уже есть, а прав на новый процесс у неё нет: без этого сотрудник не увидит, где он запускается и что с заявкой. */
function Opening({ need: n, open, onChange }: { need: CatalogNeed; open: Opens[] | undefined; onChange: (v: Opens[]) => void }) {
  const o = n.opens;
  if (!o) return null;
  // Ответ виден сразу, не дожидаясь нового плана.
  const now = open ?? o.now;
  const role = n.options.find((x) => x.value === n.value)?.label ?? n.name;
  const list = o.bases.map((name) => tr('«{name}»', { name })).join(', ');
  if (!o.may) return <small className="hint pc-gap">{o.process ? tr('Роль «{role}» этого процесса не увидит. Открыть его может тот, кто меняет права ролей', { role }) : tr('От роли «{role}» закрыто то, что нужно процессу: {list}. Открыть может тот, кто меняет права ролей', { role, list })}</small>;
  const set = (x: Opens, on: boolean) => onChange(on ? [...now, x] : now.filter((y) => y !== x));
  return (
    <>
      {o.process && <label className="check"><input type="checkbox" checked={now.includes('process')} onChange={(e) => set('process', e.target.checked)} /> {tr('Открыть этот процесс роли «{role}»', { role })}</label>}
      {o.process && !now.includes('process') && <small className="hint pc-gap">{tr('Без этого сотрудники с этой ролью не увидят процесс и не смогут его запустить')}</small>}
      {o.bases.length > 0 && <label className="check"><input type="checkbox" checked={now.includes('bases')} onChange={(e) => set('bases', e.target.checked)} /> {tr('Открыть ей и базы, которые нужны процессу: {list}', { list })}</label>}
    </>
  );
}

function Need({ need: n, open, onUse, onField, onOpen }: { need: CatalogNeed; open: Opens[] | undefined; onUse: (v: string) => void; onField: (f: CatalogField, v: string) => void; onOpen: (v: Opens[]) => void }) {
  const title = tr('{title} «{name}»', { title: n.title, name: n.name });
  return (
    <li className="input-field">
      <span>{title}</span>
      {(n.why.length > 0 || n.about) && <small className="hint">{n.why.length ? n.why.join('. ') : n.about}</small>}
      <Pick label={title} value={n.value} options={n.options} may={n.may} must={n.must} fresh={tr('Создать «{name}»', { name: n.name })} onChange={onUse} />
      {n.maybe && <small className="hint">{n.part === 'roles' ? tr('Похожа ваша роль «{name}». Если это одно и то же, выберите её.', { name: n.maybe }) : tr('Похожа ваша база «{name}». Если это одно и то же, выберите её.', { name: n.maybe })}</small>}
      {!n.value && <small className="hint pc-gap">{n.may ? tr('Место останется пустым. В черновике к нему приведёт кнопка «Проверить».') : tr('Подходящего нет, а создать такое у вас нет права. Место останется пустым, в черновике к нему приведёт кнопка «Проверить».')}</small>}
      {n.value === FRESH && !!n.whole?.length && <small className="hint">{tr('Поля: {list}', { list: n.whole.join(', ') })}</small>}
      <Fields need={n} onChange={onField} />
      <Opening need={n} open={open} onChange={onOpen} />
    </li>
  );
}

/** Кнопку запуска видят только те роли, которым открыли процесс. Без этого вопроса его запускал бы один администратор. */
function Starters({ start: s, value, onChange }: { start: CatalogStart; value: string[]; onChange: (v: string[]) => void }) {
  const all = value.includes(EVERYONE);
  const list = s.ready.join(', ');
  return (
    <section>
      <h3>{tr('Кто запускает')}</h3>
      <p className={s.ready.length || value.length ? 'hint' : 'hint pc-gap'}>{s.ready.length ? tr('Уже смогут: {list}', { list }) : value.length ? tr('Администратор может всегда') : tr('Пока запускать его сможет только администратор')}</p>
      {!s.may ? <small className="hint">{tr('Открыть его другим ролям может тот, кто меняет права ролей')}</small> : (
        <div className="pc-who">
          <label className="check"><input type="checkbox" checked={all} onChange={(e) => onChange(e.target.checked ? [EVERYONE] : [])} /> {tr('Все сотрудники')}</label>
          {!all && s.options.map((o) => <label key={o.value} className="check"><input type="checkbox" checked={value.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))} /> {o.label}</label>)}
        </div>
      )}
    </section>
  );
}

const Todo = ({ list }: { list: string[] }) => <ol className="pc-steps pc-todo">{list.map((x) => <li key={x}>{x}</li>)}</ol>;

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
  const [made, setMade] = useState<CatalogMade | null>(null);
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
    onDone: async (x) => {
      // Осталось что-то сделать руками: сначала скажем это, а черновик откроется кнопкой.
      if (x.todo.length) setMade(x);
      else {
        onDone();
        go(`/processes/${x.id}`);
      }
      // Вместе с процессом могли появиться базы, роли и статьи.
      await queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== '/catalog/plan' });
    },
  });
  const p = plan.data;
  const busy = create.isPending || plan.isFetching || now !== settled;
  const shown = p?.item ?? item;
  /** Другая база: ответы о полях прежней больше ничего не значат. */
  const use = (n: CatalogNeed, v: string) => setA({ ...a, use: { ...a.use, [n.ref]: v }, fields: Object.fromEntries(Object.entries(a.fields ?? {}).filter(([k]) => !n.fields?.some((f) => f.key === k))), open: Object.fromEntries(Object.entries(a.open ?? {}).filter(([k]) => k !== n.ref)) });
  if (made) {
    return (
      <div className="pc">
        <header className="sc-head"><Icon name={item.icon} size={22} /><div><h2>{made.name}</h2><p className="hint">{tr('Черновик создан. Чтобы процесс заработал, осталось сделать:')}</p></div></header>
        <Todo list={made.todo} />
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onDone}>{tr('Закрыть')}</button>
          <button type="button" className="btn primary" onClick={() => { onDone(); go(`/processes/${made.id}`); }}>{tr('Открыть черновик')}</button>
        </div>
      </div>
    );
  }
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
          {p.twin && <p className="pc-twin">{p.twin.published ? tr('Такой процесс у вас уже есть и работает.') : tr('Такой процесс у вас уже есть, это черновик.')} <Link href={`/processes/${p.twin.id}`} onClick={onDone}>{tr('Открыть «{name}»', { name: p.twin.name })}</Link></p>}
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
              {p.needs.map((n) => <Need key={n.ref} need={n} open={a.open?.[n.ref]} onUse={(v) => use(n, v)} onField={(f, v) => setA({ ...a, fields: { ...a.fields, [f.key]: v } })} onOpen={(v) => setA({ ...a, open: { ...a.open, [n.ref]: v } })} />)}
              <li className="input-field"><span>{tr('Название процесса')}</span><input className="input" aria-label={tr('Название процесса')} maxLength={120} placeholder={p.name} value={name ?? ''} onChange={(e) => setName(e.target.value)} /></li>
            </ul>
          </section>
          {p.start && (p.start.options.length > 0 || !p.start.ready.length) && <Starters start={p.start} value={a.start ?? p.start.value} onChange={(start) => setA({ ...a, start })} />}
          {p.todo.length > 0 && <section><h3>{tr('Что сделать после создания')}</h3><Todo list={p.todo} /></section>}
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
