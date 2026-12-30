// Показ посчитанного отчёта. Один и тот же на странице отчёта, в блоке раздела и на главной.
import { ArrowDown, ArrowRight, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import { lazy, Suspense, useState, type CSSProperties, type ReactNode } from 'react';
import { live, locale, tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import { rangeText, stepLabel, type Cell, type ReportResult, type ResultRow } from '@crm/shared/report';
import type { ApiFail } from '../../app/api';
import { Empty, Loading, Segmented } from '../../ui/kit';
import type { Point, Series } from './Charts';
import { codesOf, deltaOf, one, percent, plot, show, unitOf, type MeasureInfo } from './data';

const Charts = lazy(() => import('./Charts'));
/** Порядок проверен на различимость при нарушениях цветного зрения. Седьмого цвета нет: лишнее сервер складывает в «Остальные». */
const COLORS = ['var(--c-blue)', 'var(--c-gold)', 'var(--c-indigo)', 'var(--c-orange)', 'var(--c-violet)', 'var(--c-green)'];
const OTHER = 'var(--c-slate)';
const PAST = 'var(--line-2)';
export const REST = '*rest';
const colorAt = (i: number, key: string | null) => (key === REST || key === null ? OTHER : COLORS[i % COLORS.length]);

/** Что открыть по нажатию: ключи групп, показатель или этап воронки. undefined в ключах: любая группа. */
export interface Pick {
  keys?: (string | null | undefined)[];
  measure?: string;
  stage?: string;
  title: string;
}
interface Props {
  r: ReportResult;
  onPick?: (p: Pick) => void;
  /** Блок раздела: меньше места и без лишних пояснений. */
  small?: boolean;
}

/** Число, по которому можно нажать. */
function Num({ children, onClick, label }: { children: ReactNode; onClick?: () => void; label?: string }) {
  return onClick ? <button type="button" className="rp-num" onClick={onClick} aria-label={label}>{children}</button> : <span className="num-text">{children}</span>;
}
function Change({ now, was, m, words }: { now: Cell | undefined; was: Cell | undefined; m: MeasureInfo; words?: boolean }) {
  const d = deltaOf(now, was, m);
  if (!d) return null;
  const I = d.tone === 'same' ? ArrowRight : d.up ? ArrowUp : ArrowDown;
  const text = d.tone === 'same' ? tr('без изменений') : d.percent === null ? tr('раньше было пусто') : percent(d.percent);
  return (
    <span className="rp-delta" data-tone={d.tone} title={tr('Было {value}', { value: show(was, m) })}>
      <I size={14} aria-hidden="true" /> {text}
      {words && d.percent !== null && d.tone !== 'same' && <> {d.up ? tr('больше, чем раньше') : tr('меньше, чем раньше')}</>}
      {!words && <span className="sr">{d.up ? tr('больше') : tr('меньше')}</span>}
    </span>
  );
}
function GoalBar({ cell, goal, m, words }: { cell: Cell | undefined; goal: number; m: MeasureInfo; words?: boolean }) {
  const now = cell?.[0]?.v ?? 0;
  const code = cell?.[0]?.c ?? null;
  const say = (v: number) => (code ? formatMoney(Math.round(v), code) : one({ c: null, v: Math.round(v * 10) / 10 }, m));
  const part = goal ? now / goal : 1;
  const left = goal - now;
  return (
    <span className="rp-goal">
      <span className="rp-track" role="img" aria-label={tr('Сделано {n} от цели', { n: percent(part * 100) })}><i data-done={part >= 1 || undefined} style={{ width: `${Math.min(100, Math.max(0, part * 100))}%` }} /></span>
      <small>{words ? `${tr('{part} от цели {goal}.', { part: percent(part * 100), goal: say(goal) })} ` : `${percent(part * 100)} · `}{left > 0 ? tr('Осталось {n}', { n: say(left) }) : left < 0 ? tr('Сверх цели {n}', { n: say(-left) }) : tr('Цель выполнена')}</small>
    </span>
  );
}

function BigNumber({ r, onPick, small }: Props) {
  return (
    <div className="rp-numbers" data-many={r.measures.length > 1 || undefined}>
      {r.measures.map((m, i) => (
        <div key={m.id}>
          {(r.measures.length > 1 || !small) && <p className="hint">{m.name}</p>}
          <p className="rp-big"><Num onClick={onPick && (() => onPick({ measure: m.id, title: m.name }))}>{show(r.total[i], m)}</Num></p>
          {r.prevTotal && <Change now={r.total[i]} was={r.prevTotal[i]} m={m} words={!small} />}
          {i === 0 && r.goal !== null && r.total[0].length < 2 && <GoalBar cell={r.total[0]} goal={r.goal} m={m} words />}
        </div>
      ))}
    </div>
  );
}

/** Полосы: имена слева читаются целиком, сколько бы их ни было. */
function BarList({ r, onPick }: Props) {
  const m = r.measures[0];
  const list = [...r.rows, ...(r.rest ? [r.rest] : [])];
  const parts = r.groups.length === 2;
  const more = parts ? [] : r.measures.slice(1).filter((x) => unitOf(x) === unitOf(m)).slice(0, 5);
  const shown = [m, ...more];
  const cell = (x: ResultRow, i: number) => x.cells[r.measures.indexOf(shown[i])];
  const codes = codesOf(list.flatMap((x) => shown.map((_, i) => cell(x, i))));
  return (
    <>
      {(parts || shown.length > 1) && (
        <ul className="rp-legend">
          {(parts ? r.columns.map((c, i) => ({ id: c.key ?? '', name: c.label, color: colorAt(i, c.key) })) : shown.map((x, i) => ({ id: x.id, name: x.name, color: COLORS[i] }))).map((x) => <li key={x.id}><i style={{ background: x.color }} /> {x.name}</li>)}
        </ul>
      )}
      {codes.map((code) => {
        const value = (x: ResultRow, i: number) => plot(cell(x, i), code) ?? 0;
        const max = Math.max(...list.flatMap((x) => shown.map((_, i) => Math.abs(value(x, i)))), 0) || 1;
        return (
          <ul key={code} className="rp-bars">
            {list.map((x) => (
              <li key={x.key ?? ''}>
                <span className="rp-name" title={x.label}>{x.label}</span>
                <span className="rp-lines">
                  {shown.map((s, i) => {
                    const own = cell(x, i)?.filter((a) => a.c === code);
                    const go = onPick && x.key !== REST ? () => onPick({ keys: [x.key], measure: s.id, title: `${x.label}. ${s.name}` }) : undefined;
                    return (
                      <span key={s.id} className="rp-line">
                        <span className="rp-bar" onClick={go}>
                          {parts ? r.columns.map((c, k) => { const v = plot(x.parts?.[c.key ?? '']?.[0], code) ?? 0; return v > 0 && <i key={c.key ?? ''} title={`${c.label}: ${show(x.parts?.[c.key ?? '']?.[0], m)}`} style={{ width: `${(v / max) * 100}%`, background: colorAt(k, c.key) }} />; })
                            : <i data-minus={value(x, i) < 0 || undefined} style={{ width: `${(Math.abs(value(x, i)) / max) * 100}%`, background: COLORS[i] }} />}
                        </span>
                        <Num onClick={go} label={`${x.label}. ${s.name}: ${show(own, s)}`}>{show(own, s)}</Num>
                        {i === 0 && x.prev && <Change now={own} was={x.prev[0]?.filter((a) => a.c === code)} m={s} />}
                      </span>
                    );
                  })}
                </span>
              </li>
            ))}
          </ul>
        );
      })}
    </>
  );
}

/** Столбцы и линия по датам. */
function ByDate({ r, onPick, small }: Props) {
  const m = r.measures[0];
  const parts = r.groups.length === 2;
  const more = parts ? [] : r.measures.filter((x) => unitOf(x) === unitOf(m)).slice(0, 6);
  const step = r.groups[0].step!;
  const compare = !parts && more.length === 1 && !!r.prevRange && r.rows.some((x) => x.prev);
  const series: Series[] = parts ? r.columns.map((c, i) => ({ id: c.key ?? '', name: c.label, color: colorAt(i, c.key) })) : more.map((x, i) => ({ id: x.id, name: compare ? tr('Этот период') : x.name, color: COLORS[i] }));
  if (compare) series.push({ id: '*past', name: tr('Прошлый период'), color: r.view === 'line' ? 'var(--ink-3)' : PAST, past: true });
  const spots = parts ? [0] : more.map((x) => r.measures.indexOf(x));
  const codes = codesOf(r.rows.flatMap((x) => spots.flatMap((i) => [x.cells[i], x.prev?.[i]])));
  const full = (key: string | null) => (key === null ? tr('Дата не заполнена') : step === 'day' ? new Date(`${key}T00:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : stepLabel(key, step));
  const sums = (fn: string) => fn === 'count' || fn === 'sum';
  // На оси месяцы одного года пишутся коротко, иначе половина подписей не помещается.
  const oneYear = step === 'month' && new Set(r.rows.map((x) => x.key?.slice(0, 4))).size === 1;
  const short = (key: string) => (oneYear ? new Date(key).toLocaleDateString(locale(), { month: 'short', timeZone: 'UTC' }) : stepLabel(key, step));
  return (
    <>
      {series.length > 1 && <ul className="rp-legend">{series.map((s) => <li key={s.id}><i style={{ background: s.color }} /> {s.name}</li>)}</ul>}
      {codes.map((code) => (
        <div key={code} className="rp-chart">
          {codes.length > 1 && <p className="hint">{code}</p>}
          <Suspense fallback={<Loading />}>
            <Charts kind={r.view === 'line' ? 'line' : 'bars'} height={small ? 210 : 290} stacked={parts && sums(m.fn)} goal={null}
              onPick={(key, id) => { const s = series.find((x) => x.id === id); if (onPick && !s?.past && id !== REST) onPick({ keys: parts && r.view !== 'line' ? [key, id || null] : [key], measure: parts ? m.id : id, title: full(key) }); }}
              series={series} points={r.rows.map((x): Point => {
                const cell = (id: string) => (id === '*past' ? x.prev?.[0] : parts ? x.parts?.[id]?.[0] : x.cells[r.measures.findIndex((y) => y.id === id)]);
                // Будущие дни пустые, а не нулевые: линия на них обрывается.
                const value = (s: Series) => (x.future && !s.past ? null : (plot(cell(s.id), code) ?? (sums(m.fn) ? 0 : null)));
                return {
                  key: x.key, label: x.key === null ? '?' : short(x.key), full: full(x.key), values: Object.fromEntries(series.map((s) => [s.id, value(s)])),
                  texts: Object.fromEntries(series.filter((s) => value(s) !== null).map((s) => [s.id, show(cell(s.id)?.filter((a) => a.c === code), more.find((y) => y.id === s.id) ?? m)])),
                };
              })} />
          </Suspense>
        </div>
      ))}
    </>
  );
}

function Shares({ r, onPick }: Props) {
  const m = r.measures[0];
  const list = [...r.rows, ...(r.rest ? [r.rest] : [])];
  // Седьмая и дальше части сливаются в одну: больше шести цветов глаз не различает.
  return (
    <>
      {codesOf(list.map((x) => x.cells[0])).map((code) => {
        const all = list.map((x, i) => ({ x, v: plot(x.cells[0], code) ?? 0, color: i < COLORS.length && x.key !== null && x.key !== REST ? COLORS[i] : OTHER })).filter((p) => p.v > 0);
        const total = all.reduce((sum, p) => sum + p.v, 0);
        if (!total) return null;
        return (
          <div key={code} className="rp-shares">
            <div className="rp-share-bar" aria-hidden="true">{all.map((p) => <i key={p.x.key ?? ''} style={{ width: `${(p.v / total) * 100}%`, background: p.color }} title={`${p.x.label}: ${percent((p.v / total) * 100)}`} />)}</div>
            <ul>
              {all.map((p) => (
                <li key={p.x.key ?? ''}>
                  <i style={{ background: p.color }} /><span className="rp-name">{p.x.label}</span>
                  <Num onClick={onPick && p.x.key !== REST ? () => onPick({ keys: [p.x.key], measure: m.id, title: p.x.label }) : undefined}>{show(p.x.cells[0].filter((a) => a.c === code), m)}</Num>
                  <b className="num-text">{percent((p.v / total) * 100)}</b>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

/** Когда в пустом отчёте что-то появится: новичок не должен гадать, сломалось ли у него. */
const WHEN: Record<string, string> = live({
  requests: 'Появятся, когда по процессам пойдут первые заявки', tasks: 'Появятся, когда сотрудники начнут выполнять задачи', issued: 'Появятся, когда сотрудникам выдадут первые строки',
  base: 'Появятся, когда в базе будут подходящие строки', operations: 'Появятся, когда запишут первую операцию', accruals: 'Появятся, когда кому-то начислят комиссию, премию или зарплату',
  worktime: 'Появятся, когда сотрудники начнут отмечать время', growth: 'Появятся, когда начислят первую комиссию',
});
const Nothing = ({ r }: { r: ReportResult }) => <p className="hint rp-none">{tr('За это время данных нет')}{WHEN[r.source] && <><br />{WHEN[r.source]}</>}</p>;
function Rating({ r, onPick }: Props) {
  const m = r.measures[0];
  const code = codesOf(r.rows.map((x) => x.cells[0]))[0];
  const max = Math.max(...r.rows.map((x) => plot(x.cells[0], code) ?? 0), 0) || 1;
  if (!r.rows.length) return <Nothing r={r} />;
  return (
    <ol className="rp-rating">
      {r.rows.map((x) => (
        <li key={x.key ?? ''}>
          {x.place !== null && x.place !== undefined && <span className="rp-place" data-top={x.place <= 3 || undefined}>{x.place}</span>}
          <div className="rp-who">
            <p><b className="rp-name">{x.label}</b><Num onClick={onPick && (() => onPick({ keys: [x.key], measure: m.id, title: `${x.label}. ${m.name}` }))} label={`${x.label}. ${m.name}: ${show(x.cells[0], m)}`}><b>{show(x.cells[0], m)}</b></Num>{x.prev && <Change now={x.cells[0]} was={x.prev[0]} m={m} />}</p>
            {x.goal !== null && x.goal !== undefined ? <GoalBar cell={x.cells[0]} goal={x.goal} m={m} /> : <span className="rp-track" aria-hidden="true"><i style={{ width: `${((plot(x.cells[0], code) ?? 0) / max) * 100}%` }} /></span>}
            {r.measures.length > 1 && (
              <p className="rp-more">
                {r.measures.slice(1).map((y, i) => (
                  <span key={y.id}>{y.name}: <Num onClick={onPick && x.cells[i + 1].length ? () => onPick({ keys: [x.key], measure: y.id, title: `${x.label}. ${y.name}` }) : undefined}>{show(x.cells[i + 1], y)}</Num>{x.prev && y.fn !== 'share' && <Change now={x.cells[i + 1]} was={x.prev[i + 1]} m={y} />}</span>
                ))}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Table({ r, onPick }: Props) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const nested = r.groups.length === 2;
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  const cells = (list: Cell[], keys: (string | null | undefined)[], label: string, prev?: Cell[]) =>
    r.measures.map((m, i) => (
      <td key={m.id} className="r">
        <Num onClick={onPick && !keys.includes(REST) && list[i]?.length && !(m.fn === 'count' && !list[i][0].v) ? () => onPick({ keys, measure: m.id, title: `${label}. ${m.name}` }) : undefined}>{show(list[i], m)}</Num>
        {prev && <Change now={list[i]} was={prev[i]} m={m} />}
      </td>
    ));
  return (
    <div className="rp-wrap">
      <table className="rp-table">
        <thead><tr><th>{r.groups.map((g) => g.field.name).join(', ')}</th>{r.measures.map((m) => <th key={m.id} className="r">{m.name}</th>)}</tr></thead>
        <tbody>
          {[...r.rows, ...(r.rest ? [r.rest] : [])].map((x) => {
            const k = x.key ?? '';
            const inner = nested ? r.columns.filter((c) => x.parts?.[c.key ?? '']) : [];
            return [
              <tr key={k} data-rest={x.key === REST || undefined}>
                <th scope="row">{inner.length > 0 ? <button type="button" className="rp-fold" aria-expanded={open.has(k)} onClick={() => toggle(k)}>{open.has(k) ? <ChevronDown size={15} /> : <ChevronRight size={15} />} {x.label}</button> : x.label}</th>
                {cells(x.cells, [x.key], x.label, x.prev)}
              </tr>,
              ...(open.has(k) ? inner.map((c) => <tr key={`${k}:${c.key}`} className="rp-inner"><th scope="row">{c.label}</th>{cells(x.parts![c.key ?? ''], [x.key, c.key], `${x.label}, ${c.label}`)}</tr>) : []),
            ];
          })}
        </tbody>
        {(!r.groups.length || r.rows.length > 1) && <tfoot><tr><th scope="row">{tr('Всего')}</th>{cells(r.total, [], tr('Всего'), r.prevTotal ?? undefined)}</tr></tfoot>}
      </table>
    </div>
  );
}

function Pivot({ r, onPick }: Props) {
  const m = r.measures[0];
  const top = Math.max(...r.rows.flatMap((x) => Object.values(x.parts ?? {}).map((c) => c[0]?.[0]?.v ?? 0)), 0) || 1;
  return (
    <div className="rp-wrap">
      <table className="rp-table rp-pivot">
        <thead><tr><th>{r.groups[0].field.name}</th>{r.columns.map((c) => <th key={c.key ?? ''} className="r">{c.label}</th>)}<th className="r">{tr('Всего')}</th></tr></thead>
        <tbody>
          {[...r.rows, ...(r.rest ? [r.rest] : [])].map((x) => (
            <tr key={x.key ?? ''}>
              <th scope="row">{x.label}</th>
              {r.columns.map((c) => {
                const cell = x.parts?.[c.key ?? '']?.[0];
                const go = onPick && cell?.length && x.key !== REST && c.key !== REST ? () => onPick({ keys: [x.key, c.key], measure: m.id, title: `${x.label}, ${c.label}` }) : undefined;
                return <td key={c.key ?? ''} className="r" style={cell?.length === 1 ? ({ '--heat': `${Math.round(Math.max(0, cell[0].v / top) * 22)}%` } as CSSProperties) : undefined}>{cell?.length ? <Num onClick={go}>{show(cell, m)}</Num> : ''}</td>;
              })}
              <td className="r"><b><Num onClick={onPick && x.key !== REST ? () => onPick({ keys: [x.key], measure: m.id, title: x.label }) : undefined}>{show(x.cells[0], m)}</Num></b></td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th scope="row">{tr('Всего')}</th>{r.columns.map((c) => <td key={c.key ?? ''} className="r">{show(c.cells[0], m)}</td>)}<td className="r">{show(r.total[0], m)}</td></tr></tfoot>
      </table>
    </div>
  );
}

function Funnel({ r, onPick }: Props) {
  const list = r.funnel!;
  const first = list[0]?.count || 1;
  return (
    <ol className="rp-funnel">
      {list.map((s, i) => {
        const before = i ? list[i - 1].count : null;
        const lost = before === null ? 0 : before - s.count;
        return (
          <li key={s.key ?? ''}>
            {before !== null && <p className="rp-step"><ArrowDown size={13} aria-hidden="true" /> {before ? tr('{n} прошли дальше', { n: percent((s.count / before) * 100) }) : tr('Никто не дошёл')}{lost > 0 && <span className="rp-lost">{tr('потеряно {n}', { n: lost })}</span>}</p>}
            <p className="rp-stage"><span className="rp-name">{s.label}</span><Num onClick={onPick && s.count ? () => onPick({ stage: s.key!, title: s.label }) : undefined}><b>{s.count.toLocaleString(locale())}</b></Num><small>{percent((s.count / first) * 100)}</small></p>
            <span className="rp-bar"><i style={{ width: `${(s.count / first) * 100}%`, background: COLORS[0] }} /></span>
            {s.now > 0 && i < list.length - 1 && <small className="hint">{tr('Сейчас здесь: {n}', { n: s.now })}</small>}
          </li>
        );
      })}
    </ol>
  );
}

/** По какому курсу посчитано и что не вошло. */
function Notes({ r, small }: { r: ReportResult; small?: boolean }) {
  const { rates, missing } = r;
  return (
    <>
      {missing && <p className="rp-warn">{missing.codes.length ? tr('Не вошло строк: {n}. Нет курса для {codes}', { n: missing.count, codes: missing.codes.join(', ') }) : tr('Не вошло операций: {n}. На их день не было курса', { n: missing.count })}</p>}
      {r.partial && (!small || r.view === 'rating') && <p className="hint rp-rates">{tr('Посчитано только по записям, которые открыты вам')}</p>}
      {r.limit && <p className="rp-warn">{tr('Показаны не все подписи. {why}', { why: r.limit })}</p>}
      {r.hidden > 0 && <p className="rp-warn">{tr('Часть показателей скрыта: у вас нет прав на их данные')}</p>}
      {rates && (
        <p className="hint rp-rates">
          {rates.fixed ? tr('В {to} по курсу на день операции.', { to: rates.to }) : tr('В {to} по текущему курсу, набор «{set}».', { to: rates.to, set: rates.set })}
          {rates.list.length > 0 && <> {rates.list.map((x) => `1 ${x.from} = ${x.rate.toLocaleString(locale(), { maximumSignificantDigits: 6 })} ${rates.to}`).join('; ')}</>}
        </p>
      )}
    </>
  );
}

export function Result({ r, onPick, small }: Props) {
  const [mode, setMode] = useState<'chart' | 'table'>('chart');
  const chart = r.view === 'bars' || r.view === 'line' || r.view === 'shares';
  const empty = r.count === 0 && r.view !== 'number' && r.view !== 'rating';
  const body = () => {
    if (empty) return <Nothing r={r} />;
    if (r.view === 'number') return <BigNumber r={r} onPick={onPick} small={small} />;
    if (r.view === 'funnel') return <Funnel r={r} onPick={onPick} />;
    if (r.view === 'rating') return <Rating r={r} onPick={onPick} />;
    if (r.view === 'pivot') return <Pivot r={r} onPick={onPick} />;
    if (r.view === 'table' || mode === 'table') return <Table r={r} onPick={onPick} />;
    if (r.view === 'shares') return <Shares r={r} onPick={onPick} />;
    return r.groups[0]?.step ? <ByDate r={r} onPick={onPick} small={small} /> : <BarList r={r} onPick={onPick} />;
  };
  return (
    <div className="rp-result" data-small={small || undefined}>
      {chart && !small && !empty && <Segmented label={tr('Как показать')} value={mode} onChange={setMode} options={[{ value: 'chart', label: tr('Графиком') }, { value: 'table', label: tr('Таблицей') }]} />}
      {body()}
      <Notes r={r} small={small} />
    </div>
  );
}
/** Период словами, вместе с тем, с чем сравнивается. */
export const periodText = (r: ReportResult): string => (!r.range ? tr('За всё время') : r.prevRange ? tr('{now}. Сравнение: {past}', { now: rangeText(r.range), past: rangeText(r.prevRange) }) : rangeText(r.range));

/** Загрузка и ошибка одинаковы везде. */
export function ReportBody({ q, onPick, small }: { q: { data?: ReportResult; error: ApiFail | null; isPlaceholderData: boolean; refetch: () => unknown }; onPick?: Props['onPick']; small?: boolean }) {
  if (q.data && !q.error) return <div data-old={q.isPlaceholderData || undefined} className="rp-body"><Result r={q.data} onPick={onPick} small={small} /></div>;
  if (!q.error) return <Loading />;
  if (small) return <p className="rp-none hint">{q.error.message}</p>;
  return <Empty title={tr('Отчёт не посчитался')} text={q.error.message}><button type="button" className="btn" onClick={() => void q.refetch()}>{tr('Повторить')}</button></Empty>;
}
