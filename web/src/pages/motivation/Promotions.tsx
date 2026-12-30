// Условия повышения: что нужно сделать на уровне, чтобы система предложила следующий.
import { Archive, ArrowRight, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { listAnd, listOr, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { conditionText, GROWTH_PERIODS, isShare, METRICS, type GrowthPeriod, type LinesReply, type Metric, type PromotionItem, type PromotionRow, type RuleOptions } from '@crm/shared/motivation';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, IconButton, Loading, Picker, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { AmountInput, Labeled, Note, Pick } from '../finance/parts';
import { fieldsOf, isMoney, MOT, namesOf, num, typed } from './data';
import { Head, OverPick } from './parts';

type ItemDraft = Omit<PromotionItem, 'value'> & { key: number; value: string };
let counter = 0;
const newItem = (metric: Metric = 'closed'): ItemDraft => ({ key: ++counter, metric, value: '', as: 'doer', processes: [], kinds: [], of: [] });

function ItemRow({ x, options, onChange, onRemove }: { x: ItemDraft; options: RuleOptions; onChange: (x: ItemDraft) => void; onRemove: () => void }) {
  const set = (patch: Partial<ItemDraft>) => onChange({ ...x, ...patch });
  const work = x.metric === 'closed' || x.metric === 'sum';
  const money = x.metric === 'sum' ? fieldsOf(options, x).filter(isMoney) : [];
  return (
    <div className="rule mot-item">
      <div className="rule-row">
        <Select label={tr('Показатель')} value={x.metric} onChange={(metric) => set({ metric })} options={(Object.keys(METRICS) as Metric[]).map((m) => ({ value: m, label: tr(METRICS[m].name) }))} />
        <IconButton label={tr('Убрать условие')} side="left" onClick={onRemove}><X size={15} /></IconButton>
      </div>
      <div className="mot-value"><span>{isShare(x.metric) ? tr('не больше') : tr('не меньше')}</span><AmountInput label={tr(METRICS[x.metric].name)} value={x.value} onChange={(value) => set({ value })} code={isShare(x.metric) ? '%' : x.metric === 'sum' ? mainCurrency() : null} />{x.metric === 'days' && <span>{tr('дней')}</span>}</div>
      {x.metric !== 'days' && <OverPick options={options} value={x} onChange={(v) => set({ ...v, of: [] })} label={tr('В каких процессах')} placeholder={tr('В любых процессах')} />}
      {work && <Select label={tr('Чьи заявки')} value={x.as} onChange={(as) => set({ as })} options={[{ value: 'doer', label: tr('Где сотрудник выполнял задачи') }, { value: 'starter', label: tr('Которые сотрудник запустил') }]} />}
      {money.length > 1 && <Picker multiple label={tr('Какая сумма')} placeholder={tr('Первое поле «Деньги» в заявке')} value={x.of} options={money.map((f) => ({ value: f.id, label: f.name }))} onChange={(of) => set({ of })} />}
    </div>
  );
}

function PromotionDialog({ row, options, lines, onClose }: { row: PromotionRow | null; options: RuleOptions; lines: LinesReply; onClose: () => void }) {
  const live = lines.lines.filter((l) => !l.archived);
  const grades = live.flatMap((l) => l.grades.filter((g) => !g.archived).map((g) => ({ ...g, line: l })));
  const fit = options.processes.filter((p) => p.promotes);
  const [v, setV] = useState({
    fromId: row?.fromId ?? null, toId: row?.toId ?? null, match: row?.match ?? ('all' as const), period: row?.period ?? ('days30' as GrowthPeriod), processId: (row?.processId ?? fit.find((p) => p.key === 'promotion')?.id ?? fit[0]?.id ?? null) as string | null, waitDays: String(row?.waitDays ?? 30),
    items: row ? row.items.map((x): ItemDraft => ({ ...x, key: ++counter, value: typed(x.value) })) : [newItem()], active: row?.active ?? true,
  });
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  const from = grades.find((g) => g.id === v.fromId);
  const near = from ? grades.filter((g) => g.line.id === from.line.id && g.id !== from.id) : [];
  const pickFrom = (fromId: string | null) => {
    const g = grades.find((x) => x.id === fromId);
    const list = g ? grades.filter((x) => x.line.id === g.line.id) : [];
    // Обычно повышают на следующий по порядку.
    set({ fromId, toId: list[list.findIndex((x) => x.id === fromId) + 1]?.id ?? null });
  };
  const items = v.items.map(({ key: _, ...x }) => ({ ...x, value: num(x.value) }));
  const save = useSend(async () => {
    const body = { fromId: v.fromId, toId: v.toId, match: v.match, period: v.period, items, processId: v.processId, waitDays: v.waitDays.trim() || 0 };
    const id = row ? row.id : (await api.post<{ id: string }>('/motivation/promotions', body)).id;
    if (row) await api.patch(`/motivation/promotions/${id}`, body);
    if (v.active !== (row?.active ?? false)) await api.post(`/motivation/promotions/${id}/${v.active ? 'on' : 'off'}`);
  }, { refresh: MOT, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  const names = namesOf(options, grades);
  const label = (g: (typeof grades)[number]) => ({ id: g.id, name: g.name, hint: live.length > 1 ? g.line.name : undefined });
  const text = items.filter((x) => x.value > 0 || isShare(x.metric)).map((x) => conditionText(x, names, mainCurrency()));
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={row ? tr('Условия повышения') : tr('Новые условия повышения')}>
      <form className="fin-dialog mot" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <div className="pair-fields">
          <Labeled name={tr('С уровня')} error={e.fromId}><Pick label={tr('С уровня')} value={v.fromId} onChange={pickFrom} options={grades.map(label)} placeholder={tr('Выберите')} /></Labeled>
          <Labeled name={tr('На уровень')} error={e.toId}><Pick label={tr('На уровень')} value={v.toId} onChange={(toId) => set({ toId })} options={near.map(label)} placeholder={from ? tr('Выберите') : tr('Сначала выберите, с какого')} /></Labeled>
        </div>
        <div className="pair-fields">
          <Labeled name={tr('За какое время считать')}><Select label={tr('За какое время считать')} value={v.period} onChange={(period) => set({ period })} options={(Object.keys(GROWTH_PERIODS) as GrowthPeriod[]).map((p) => ({ value: p, label: tr(GROWTH_PERIODS[p]) }))} /></Labeled>
          {v.items.length > 1 && <Labeled name={tr('Как сочетать условия')}><Select label={tr('Как сочетать условия')} value={v.match} onChange={(match) => set({ match })} options={[{ value: 'all', label: tr('Нужны все') }, { value: 'any', label: tr('Хватит любого') }]} /></Labeled>}
        </div>
        <Labeled name={tr('Условия')} error={e.items}>
          <div className="filter">
            {v.items.map((x) => <ItemRow key={x.key} x={x} options={options} onChange={(y) => set({ items: v.items.map((z) => (z.key === x.key ? y : z)) })} onRemove={() => set({ items: v.items.filter((z) => z.key !== x.key) })} />)}
            <button type="button" className="add" onClick={() => set({ items: [...v.items, newItem(v.items.some((x) => x.metric === 'closed') ? 'days' : 'closed')] })}><Plus size={15} /> {tr('Условие')}</button>
          </div>
        </Labeled>
        {text.length > 0 && from && <p className="mot-phrase-line">{tr('С уровня «{name}» предложим повысить, когда {text}.', { name: from.name, text: v.match === 'all' ? listAnd(text) : listOr(text) })}</p>}
        <div className="pair-fields">
          <Labeled name={tr('Кто решает')} error={e.processId} hint={tr('Процесс, который запустится сам. В готовом «Повышении» решает руководитель команды сотрудника')}><Pick label={tr('Кто решает')} value={v.processId} onChange={(processId) => set({ processId })} options={fit} placeholder={tr('Выберите процесс')} /></Labeled>
          <Labeled name={tr('После отказа предложить снова через')} error={e.waitDays}><AmountInput label={tr('После отказа предложить снова через')} value={v.waitDays} onChange={(waitDays) => set({ waitDays: waitDays.replace(/\D/g, '').slice(0, 4) })} code={tr('дней')} /></Labeled>
        </div>
        <div className="dialog-actions spread"><Toggle on={v.active} onChange={(active) => set({ active })}>{tr('Предлагать повышение')}</Toggle><button className="btn primary" disabled={!v.fromId || !v.toId || !v.items.length || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

export function PromotionsPage() {
  const d = useDirectory();
  const rows = useGet<PromotionRow[]>('/motivation/promotions');
  const options = useGet<RuleOptions>('/motivation/options');
  const lines = useGet<LinesReply>('/motivation/lines');
  const [edit, setEdit] = useState<PromotionRow | 'new' | null>(null);
  const [archived, setArchived] = useState(false);
  const act = useSend(({ id, to }: { id: string; to: 'on' | 'off' | 'archive' | 'restore' }) => api.post(`/motivation/promotions/${id}/${to}`), { refresh: MOT, onDone: (_, x) => (x.to === 'archive' ? say(tr('Условия в архиве'), () => act.mutate({ id: x.id, to: 'restore' })) : undefined) });
  const add = useSend(() => api.post('/motivation/process'), { refresh: ['/motivation', '/processes', '/directory'], done: tr('Процесс «Повышение» готов') });
  const error = rows.error ?? options.error ?? lines.error;
  if (error) return <Empty title={tr('Условия не загрузились')} text={error.message} />;
  if (!rows.data || !options.data || !lines.data) return <Loading />;
  const list = rows.data.filter((r) => archived || !r.archived);
  const all = lines.data.lines.flatMap((l) => l.grades.map((g) => ({ ...g, line: l.name })));
  const grade = (id: string) => all.find((g) => g.id === id)?.name ?? tr('уже удалено');
  const enough = lines.data.lines.some((l) => !l.archived && l.grades.filter((g) => !g.archived).length > 1);
  const ready = options.data.processes.some((p) => p.promotes);
  return (
    <div className="page fin mot">
      <Head title={tr('Повышения')} about={tr('Когда сотрудник выполнит условия, система сама предложит следующий уровень. Решает человек.')} actions={enough && ready && <button type="button" className="btn primary" onClick={() => setEdit('new')}><Plus size={16} /> {tr('Добавить условия')}</button>} />
      {!ready && <Note><span>{options.data.canAddProcess ? tr('Чтобы предлагать повышения, нужен процесс, в котором руководитель решает.') : tr('Чтобы предлагать повышения, нужен опубликованный процесс «Повышение». Попросите администратора проверить его в разделе «Процессы».')}</span>{options.data.canAddProcess && <span className="note-actions"><button type="button" className="btn small" disabled={add.isPending} onClick={() => add.mutate()}>{tr('Создать «Повышение»')}</button></span>}</Note>}
      {!enough ? (
        <Empty title={tr('Сначала нужны уровни')} text={tr('Условия связывают два уровня одной линейки. Добавьте хотя бы два.')}><Link href="/motivation/levels" className="btn as-link">{tr('К уровням')}</Link></Empty>
      ) : !list.length ? (
        <Empty title={tr('Условий пока нет')} text={tr('Например: с «Джун 1» на «Джун 2», когда за 30 дней закрыто 50 процессов и просрочено не больше 5% задач.')} />
      ) : (
        <div className="panel">
          {list.map((r) => (
            <div key={r.id} className="plain-row mot-rule" data-off={r.archived || undefined}>
              <span>
                <b className="mot-grade">{grade(r.fromId)} <ArrowRight size={15} aria-label={tr('на уровень')} /> {grade(r.toId)}</b>
                <small>{[tr(GROWTH_PERIODS[r.period]), r.text, tr('решает процесс «{name}»', { name: d.process(r.processId)?.name ?? tr('уже удалено') })].join(' · ')}</small>
                {r.broken && !r.archived && <small className="over">{r.broken}</small>}
              </span>
              <span className="row-tools">
                {r.archived ? <IconButton label={tr('Вернуть условия')} onClick={() => act.mutate({ id: r.id, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                  <Toggle on={r.active} onChange={(on) => act.mutate({ id: r.id, to: on ? 'on' : 'off' })}><span className="mot-state">{r.active ? tr('Включено') : tr('Выключено')}</span></Toggle>
                  <IconButton label={tr('Изменить: {name}', { name: grade(r.fromId) })} onClick={() => setEdit(r)}><Pencil size={16} /></IconButton>
                  <IconButton label={tr('В архив: {name}', { name: grade(r.fromId) })} onClick={() => act.mutate({ id: r.id, to: 'archive' })}><Archive size={16} /></IconButton>
                </>}
              </span>
            </div>
          ))}
        </div>
      )}
      {rows.data.some((r) => r.archived) && <button type="button" className="btn mot-foot" onClick={() => setArchived(!archived)}>{archived ? tr('Скрыть архив') : tr('Показать архив')}</button>}
      {edit && <PromotionDialog row={edit === 'new' ? null : edit} options={options.data} lines={lines.data} onClose={() => setEdit(null)} />}
    </div>
  );
}
