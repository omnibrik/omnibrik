// Правила комиссий: список фразами и конструктор, где фраза складывается на глазах.
import { Archive, ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { exprError } from '@crm/shared/expr';
import type { FieldDef, Filter } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { formatMoney, mainCurrency } from '@crm/shared/money';
import { minding } from '@crm/shared/flow';
import { commissionPhrase, HOW, paidRefusals, RATE_REF, refusalText, twiceText, WHO, type CheckReply, type How, type LinesReply, type RuleOptions, type RuleRow, type Who } from '@crm/shared/motivation';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { FilterEditor } from '../../ui/FilterEditor';
import { FieldInput } from '../../ui/fields';
import { Empty, IconButton, Loading, Pill, Picker, Radios, Segmented, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { addMonths, monthName, thisMonth } from '../finance/data';
import { AmountInput, CurrencyPick, Labeled, MonthNav, Note, Pick, Sum } from '../finance/parts';
import { ChoiceGroupList, useChoices } from '../settings/Choices';
import { defOf, draftOf, fieldsOf, isMoney, MOT, namesOf, processesOf, stepsOf, type RuleDraft } from './data';
import { Head, OverPick } from './parts';

const RULES = '/motivation/commissions';

// ——— Список ———

export function RulesPage() {
  const { data, error } = useGet<RuleRow[]>('/motivation/rules');
  const [archived, setArchived] = useState(false);
  // Порядок что-то решает, только если платят по первому подходящему правилу.
  const byOrder = useChoices().data?.values.commissionMany === 'first';
  const order = useSend((ids: string[]) => api.put('/motivation/rules/order', { ids }), { refresh: MOT, done: tr('Порядок сохранён') });
  const act = useSend(({ id, to }: { id: string; to: 'on' | 'off' | 'archive' | 'restore' }) => api.post(`/motivation/rules/${id}/${to}`), {
    refresh: MOT, onDone: (_, x) => say(x.to === 'on' ? tr('Правило включено: комиссии начислятся по заявкам, закрытым с этого момента') : x.to === 'off' ? tr('Правило выключено, начисленное останется') : x.to === 'archive' ? tr('Правило в архиве, начисленное останется') : tr('Правило вернулось выключенным'), x.to === 'archive' ? () => act.mutate({ id: x.id, to: 'restore' }) : undefined),
  });
  if (error) return <Empty title={tr('Правила не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const list = data.filter((r) => archived || !r.archived);
  const live = data.filter((r) => !r.archived).map((r) => r.id);
  const move = (id: string, by: number) => {
    const at = live.indexOf(id);
    const next = [...live];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    order.mutate(next);
  };
  const problems = data.reduce((s, r) => s + r.problems, 0);
  return (
    <div className="page fin mot">
      <Head title={tr('Правила комиссий')} about={tr('За что, кому и сколько начислять, когда заявка закрыта успешно.')} actions={<Link href={`${RULES}/new`} className="btn primary as-link"><Plus size={16} /> {tr('Создать правило')}</Link>} />
      {problems > 0 && <Note><span>{tr('Не посчитано комиссий: {n}. Обычно не хватает курса или заполненного поля.', { n: problems })}</span><span className="note-actions"><Link href="/motivation/accrued?problem=1" className="btn small as-link">{tr('Посмотреть')}</Link></span></Note>}
      {!list.length ? <Empty title={tr('Правил пока нет')} text={tr('Соберите первое: выберите процесс, кому платить и сколько. До включения правило можно проверить на прошлом месяце.')} /> : (
        <div className="panel">
          {list.map((r) => (
            <div key={r.id} className="plain-row mot-rule" data-off={r.archived || undefined}>
              <span>
                <b>{r.archived ? r.name : <Link href={`${RULES}/${r.id}`}>{r.name}</Link>}</b><small>{r.text}</small>
                {(r.broken ?? r.warn) && !r.archived && <small className="over">{r.broken ?? r.warn}</small>}
                {r.rateless && !r.archived && <small>{tr('Ставки ещё нет, и никому ничего не начисляется. Платите за это? Откройте правило, впишите ставку и включите.')}</small>}
                {!r.archived && (r.accrued > 0 || r.problems > 0) && <small>{tr('За этот месяц {sum}', { sum: formatMoney(r.accrued, mainCurrency()) })}{r.problems > 0 && `, ${tr('не посчитано: {n}', { n: r.problems })}`}</small>}
              </span>
              <span className="row-tools">
                {r.archived ? <IconButton label={tr('Вернуть: {name}', { name: r.name })} onClick={() => act.mutate({ id: r.id, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                  {byOrder && live.length > 1 && <>
                    <IconButton label={tr('Выше: {name}', { name: r.name })} disabled={r.id === live[0] || order.isPending} onClick={() => move(r.id, -1)}><ArrowUp size={16} /></IconButton>
                    <IconButton label={tr('Ниже: {name}', { name: r.name })} disabled={r.id === live.at(-1) || order.isPending} onClick={() => move(r.id, 1)}><ArrowDown size={16} /></IconButton>
                  </>}
                  <Toggle on={r.active} onChange={(on) => act.mutate({ id: r.id, to: on ? 'on' : 'off' })}><span className="mot-state">{r.active ? tr('Включено') : tr('Выключено')}</span></Toggle>
                  <Link href={`${RULES}/${r.id}`} className="icon-btn" aria-label={tr('Изменить: {name}', { name: r.name })}><Pencil size={16} /></Link>
                  <IconButton label={tr('В архив: {name}', { name: r.name })} onClick={() => act.mutate({ id: r.id, to: 'archive' })}><Archive size={16} /></IconButton>
                </>}
              </span>
            </div>
          ))}
        </div>
      )}
      {data.some((r) => r.archived) && <button type="button" className="btn mot-foot" onClick={() => setArchived(!archived)}>{archived ? tr('Скрыть архив') : tr('Показать архив')}</button>}
      <div className="fin-section"><ChoiceGroupList group="money" only={(id) => id === 'commissionMany' || id === 'commissionPaid'} title={tr('Для всех правил')} /></div>
    </div>
  );
}

// ——— Формула ———

/** Человек видит названия полей, хранятся ссылки. */
function Formula({ value, onChange, fields, error }: { value: string; onChange: (v: string) => void; fields: FieldDef[]; error?: string }) {
  const known = useMemo(() => [{ id: RATE_REF, name: tr('ставка') }, ...fields], [fields]);
  const shown = value.replace(/\{([^{}]+)\}/g, (_, ref: string) => `{${known.find((f) => f.id === ref.trim())?.name ?? ref}}`);
  const store = (text: string) => onChange(text.replace(/\{([^{}]+)\}/g, (whole, name: string) => { const f = known.find((x) => x.name === name); return f ? `{${f.id}}` : whole; }));
  const wrong = value.trim() ? exprError(value) : null;
  return (
    <Labeled name={tr('Формула')} error={error ?? wrong ?? undefined} hint={tr('Например, ({Сумма сделки} − 1000) * {ставка} / 100. Суммы считаются в основных единицах, «ставка» берётся по уровню')}>
      <textarea className="input formula" rows={2} aria-label={tr('Формула')} spellCheck={false} value={shown} onChange={(e) => store(e.target.value)} />
      <Picker required label={tr('Вставить значение')} placeholder={tr('Вставить значение')} value={[]} options={known.map((f) => ({ value: f.id, label: f.name }))} onChange={([id]) => id && onChange(`${value}{${id}}`)} />
    </Labeled>
  );
}

// ——— Проверка на прошлом месяце ———

const MONTHS_BACK = () => addMonths(thisMonth(), -1);
function Check({ draft, options, ready }: { draft: RuleDraft; options: RuleOptions; ready: boolean }) {
  const [month, setMonth] = useState(MONTHS_BACK);
  const def = defOf(draft, options);
  const key = JSON.stringify([def, month]);
  const [done, setDone] = useState<{ key: string; reply: CheckReply } | null>(null);
  const run = useSend(() => api.post<CheckReply>('/motivation/check', { def, month }), { onDone: (reply) => setDone({ key, reply }) });
  const r = done?.reply;
  const fields = Object.values(run.error?.fields ?? {});
  return (
    <section className="panel mot-check">
      <h2>{tr('Проверить на прошлом месяце')}</h2>
      <p className="hint">{tr('Покажет, кому и сколько вышло бы. Ничего не начисляет.')}</p>
      <div className="mot-check-run"><MonthNav value={month} onChange={setMonth} /><button type="button" className="btn" disabled={!ready || run.isPending} onClick={() => run.mutate()}>{run.isPending ? tr('Считаем…') : tr('Проверить')}</button></div>
      {fields.length > 0 && <p className="form-error" role="alert">{fields[0]}</p>}
      {r && (
        <div data-old={done.key !== key || undefined} aria-live="polite">
          {done.key !== key && <p className="hint">{tr('Правило или месяц изменились, проверьте ещё раз.')}</p>}
          <p className="mot-total"><span>{tr('Итого за {month}', { month: monthName(r.month) })}</span>{r.total !== null ? <Sum v={r.total} c={r.main} strong /> : <b>{r.totals.map((x) => formatMoney(x.amount, x.currency)).join(' + ')}</b>}</p>
          <p className="hint">{tr('Подошло {matched} из {n} {n|закрытой заявки|закрытых заявок|закрытых заявок}', { matched: r.matched, n: r.requests })}</p>
          {r.problems.map((p) => <Note key={p.text}>{tr('{text} (не посчитано: {n})', { text: p.text, n: p.count })}</Note>)}
          {r.people.length > 0 && (
            <ul className="mot-people">
              {r.people.slice(0, 100).map((p) => (
                <li key={p.user.id}><span><b>{p.user.name}</b><small>{[p.grade, tr('{n} {n|заявка|заявки|заявок}', { n: p.requests }), p.cut && tr('упёрся в предел')].filter(Boolean).join(' · ')}</small></span><span className="num-text">{p.amounts.map((x) => formatMoney(x.amount, x.currency)).join(' + ') || formatMoney(0, r.main)}</span></li>
              ))}
            </ul>
          )}
          {r.people.length > 100 && <p className="hint">{tr('Показаны первые {n}.', { n: 100 })}</p>}
          {r.requests === 0 && <p className="hint">{tr('В этом месяце таких заявок не закрывали. Выберите другой месяц.')}</p>}
        </div>
      )}
    </section>
  );
}

// ——— Конструктор ———

const WHO_HINT: Record<Who, string> = {
  doers: mark('Кто сделал в заявке хотя бы одну задачу. Подтверждения не считаются'), starter: mark('Даже если задачи делали другие'), step: mark('Если шагов несколько, получает тот, кто сделал последний'), lead: mark('Руководитель команды, в которой идёт заявка'),
};
function Editor({ row, options, lines }: { row: RuleRow | null; options: RuleOptions; lines: LinesReply }) {
  const [, go] = useLocation();
  const [d, setD] = useState(() => draftOf(row ?? undefined));
  const set = (patch: Partial<RuleDraft>) => setD((old) => ({ ...old, ...patch }));
  const main = mainCurrency();
  const fields = useMemo(() => fieldsOf(options, d), [options, d.processes, d.kinds]);
  const steps = stepsOf(options, d);
  const live = lines.lines.filter((l) => !l.archived);
  const grades = live.find((l) => l.id === d.lineId)?.grades.filter((g) => !g.archived) ?? [];
  const names = useMemo(() => namesOf(options, lines.lines.flatMap((l) => l.grades)), [options, lines]);
  const def = defOf(d, options);
  const phrase = commissionPhrase(def, names, main);
  const picked = d.processes.length + d.kinds.length > 0;
  const [first] = useState(d);
  const saved = useUnsaved(d !== first && JSON.stringify(d) !== JSON.stringify(first));
  /** Кто из процессов уже начисляет деньги за то же самое. */
  const paid = [...new Set(processesOf(options, d).flatMap((p) => p.paid ?? []))];
  const save = useSend(async () => {
    const body = { name: d.name, def, ready: d.active };
    const id = row ? row.id : (await api.post<{ id: string }>('/motivation/rules', body)).id;
    if (row) await api.patch(`/motivation/rules/${id}`, body);
    if (d.active !== (row?.active ?? false)) await api.post(`/motivation/rules/${id}/${d.active ? 'on' : 'off'}`);
  }, { refresh: MOT, done: tr('Правило сохранено'), onDone: () => { saved(); go(RULES); } });
  const e = save.error?.fields ?? {};
  const unit = d.how === 'percent' ? '%' : d.how === 'fixed' ? (d.currency ?? main) : null;
  const rate = (label: string, value: string, change: (v: string) => void, invalid?: boolean) => (d.how === 'fixed' ? <AmountInput label={label} value={value} onChange={change} code={unit} invalid={invalid} /> : <span className="money-input"><input className="input" inputMode="decimal" autoComplete="off" aria-label={label} aria-invalid={invalid || undefined} value={value} onChange={(x) => change(x.target.value)} />{unit && <span>{unit}</span>}</span>);
  return (
    <form className="mot-editor" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
      <div className="mot-form">
        <Labeled name={tr('Название')} error={e.name} hint={tr('Сотрудник увидит его в «Моём росте» и в расчётном листке')}><input className="input" aria-label={tr('Название')} autoFocus={!row} placeholder={tr('Например, Комиссия за сделки')} value={d.name} onChange={(x) => set({ name: x.target.value })} /></Labeled>

        <h2>{tr('За что')}</h2>
        <Labeled name={tr('Процессы')} error={e.processes} hint={tr('Комиссия начисляется, когда заявка закрыта успешно')}><OverPick options={options} value={d} onChange={set} label={tr('Процессы')} placeholder={tr('Выберите процессы или виды')} /></Labeled>
        {picked && <Labeled name={tr('Только если')} error={e.filter}><FilterEditor filter={d.filter} fields={fields} onChange={(filter: Filter) => set({ filter })} empty={tr('Условий нет: подходит любая успешно закрытая заявка')} dyn={[]} /></Labeled>}
        {paid.map((name) => <Note key={name}><span>{twiceText(name)}.</span></Note>)}
        {paidRefusals(d, options).map((r) => (
          <Note key={`${r.process} ${r.step} ${r.kind}`}>
            <span>{refusalText(r)}.</span>
            <span className="note-actions"><button type="button" className="btn small" onClick={() => set({ filter: minding(d.filter, r) })}>{tr('Не платить за отказ')}</button></span>
          </Note>
        ))}

        <h2>{tr('Кому')}</h2>
        <Radios label={tr('Кому')} value={d.who} onChange={(who) => set({ who })} options={(Object.keys(WHO) as Who[]).map((w) => ({ value: w, label: tr(WHO[w]), hint: tr(WHO_HINT[w]) }))}
          extra={{ step: <Labeled name={tr('Шаг')} error={e.steps}><Picker multiple label={tr('Шаг')} placeholder={picked ? tr('Выберите шаг') : tr('Сначала выберите процесс')} value={d.steps} options={steps} onChange={(v) => set({ steps: v })} /></Labeled> }} />

        <h2>{tr('Сколько')}</h2>
        <Segmented label={tr('Сколько')} value={d.how} onChange={(how) => set({ how })} options={(Object.keys(HOW) as How[]).map((h) => ({ value: h, label: tr(HOW[h]) }))} />
        {d.how === 'percent' && <Labeled name={tr('От какой суммы')} error={e.of} hint={d.of.length > 1 ? tr('Берётся первое заполненное поле') : undefined}><Picker multiple label={tr('От какой суммы')} placeholder={picked ? tr('Выберите поле «Деньги»') : tr('Сначала выберите процесс')} value={d.of} options={fields.filter(isMoney).map((f) => ({ value: f.id, label: f.name }))} onChange={(of) => set({ of })} /></Labeled>}
        {d.how === 'formula' && <Formula value={d.expr} onChange={(expr) => set({ expr })} fields={fields} error={e.expr} />}
        <div className="pair-fields">
          <Labeled name={d.how === 'percent' ? tr('Процент') : d.how === 'fixed' ? tr('Сумма') : tr('Ставка для формулы')} error={e.rate} hint={d.active ? undefined : tr('Пока пусто, ничего не начисляется. Выключенное правило можно сохранить и так')}>{rate(tr('Ставка'), d.rate, (v) => set({ rate: v }), !!e.rate)}</Labeled>
          <Labeled name={tr('Валюта комиссии')} error={e.currency} hint={d.currency ? tr('Пересчёт по курсу на момент закрытия') : undefined}>
            <span className="mot-with-clear">{d.currency ? <CurrencyPick label={tr('Валюта комиссии')} value={d.currency} onChange={(currency) => set({ currency })} /> : <button type="button" className="input select" onClick={() => set({ currency: main })}><span>{d.how === 'percent' ? tr('Как у поля') : tr('Основная')}</span><ChevronDown size={16} className="select-arrow" /></button>}
              {d.currency && <button type="button" className="btn" onClick={() => set({ currency: null })}>{d.how === 'percent' ? tr('Как у поля') : tr('Основная')}</button>}</span>
          </Labeled>
        </div>
        {live.length > 0 && <Labeled name={tr('Своя ставка на каждом уровне')} error={e.lineId} hint={d.lineId ? tr('Пусто: действует общая ставка') : undefined}>
          <Pick label={tr('Линейка уровней')} value={d.lineId} onChange={(lineId) => set({ lineId, rates: lineId === d.lineId ? d.rates : {} })} options={live} placeholder={tr('Ставка одна для всех')} />
          {grades.length > 0 && <div className="mot-rates">{grades.map((g) => <div key={g.id}><span><i className="dot" data-color={g.color} /> {g.name}</span>{rate(tr('Ставка на уровне «{name}»', { name: g.name }), d.rates[g.id] ?? '', (v) => set({ rates: { ...d.rates, [g.id]: v } }))}</div>)}</div>}
        </Labeled>}

        <details className="more-fields" open={!!row && !!(row.def.limit || row.def.from || row.def.to) || undefined}>
          <summary>{tr('Ограничения: предел за месяц и срок')}</summary>
          <div className="form">
            <Labeled name={tr('Не больше за месяц на человека')} error={e.limit}><div className="quick-sum"><AmountInput label={tr('Не больше за месяц на человека')} value={d.limit} onChange={(limit) => set({ limit })} code={null} invalid={!!e.limit} /><CurrencyPick label={tr('Валюта предела')} value={d.limitCurrency ?? main} onChange={(c) => set({ limitCurrency: c === main ? null : c })} /></div></Labeled>
            <div className="pair-fields">
              <Labeled name={tr('Действует с')} error={e.from}><FieldInput field={{ id: 'from', name: tr('Действует с'), type: 'date' }} value={d.from} onChange={(v) => set({ from: (v as string) || null })} /></Labeled>
              <Labeled name={tr('По, включительно')} error={e.to}><FieldInput field={{ id: 'to', name: tr('По, включительно'), type: 'date' }} value={d.to} onChange={(v) => set({ to: (v as string) || null })} /></Labeled>
            </div>
          </div>
        </details>
      </div>
      <aside className="mot-side">
        <section className="panel mot-phrase" aria-live="polite"><p>{phrase.endsWith('…') ? phrase : `${phrase}.`}</p></section>
        <Check draft={d} options={options} ready={picked} />
        <section className="panel mot-save">
          <Toggle on={d.active} onChange={(active) => set({ active })}>{tr('Начислять комиссии по этому правилу')}</Toggle>
          <p className="hint">{!d.active ? tr('Правило сохранится выключенным.') : row?.active ? tr('Новые условия действуют на заявки, начатые после сохранения. Уже начатые идут по прежним.') : tr('Деньги начислятся по заявкам, закрытым после сохранения.')}</p>
          <button className="btn primary" disabled={!d.name.trim() || !picked || save.isPending}>{tr('Сохранить')}</button>
        </section>
      </aside>
    </form>
  );
}

export function RuleEditor({ id }: { id: string }) {
  const rules = useGet<RuleRow[]>('/motivation/rules');
  const options = useGet<RuleOptions>('/motivation/options');
  const lines = useGet<LinesReply>('/motivation/lines');
  const error = rules.error ?? options.error ?? lines.error;
  if (error) return <Empty title={tr('Правило не загрузилось')} text={error.message} />;
  if (!rules.data || !options.data || !lines.data) return <Loading />;
  const row = id === 'new' ? null : rules.data.find((r) => r.id === id && !r.archived);
  if (row === undefined) return <Empty title={tr('Такого правила нет')} text={tr('Возможно, его убрали в архив.')}><Link href={RULES} className="btn as-link">{tr('К правилам')}</Link></Empty>;
  if (!options.data.processes.length) return <Empty title={tr('Сначала нужен процесс')} text={tr('Комиссия начисляется за закрытую заявку. Соберите процесс, и здесь появится, из чего выбрать.')}><Link href="/processes" className="btn as-link">{tr('К процессам')}</Link></Empty>;
  return (
    <div className="page fin mot mot-wide">
      <Link href={RULES} className="link mot-back"><ArrowLeft size={15} /> {tr('Правила комиссий')}</Link>
      <header className="page-head"><div><h1>{row ? row.name : tr('Новое правило')}</h1></div>{row && <Pill color={row.active ? 'green' : 'slate'}>{row.active ? tr('Включено') : tr('Выключено')}</Pill>}</header>
      <Editor key={row?.id ?? 'new'} row={row} options={options.data} lines={lines.data} />
    </div>
  );
}
