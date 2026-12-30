// «Посмотреть глазами»: карточка заявки, какой её увидит выбранный участник. Правило то же, что на сервере, значения придуманы.
import { Eye, EyeOff, Lock, LockOpen, MinusCircle } from 'lucide-react';
import { useMemo } from 'react';
import { choicesOf } from '@crm/shared/choices';
import { coverValue, isCovered, toHuman, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyOf, formatMoney } from '@crm/shared/money';
import { fillText, type Step } from '@crm/shared/process';
import { blindEyes, cellChoices, cellShow, clientShow, commonField, eyesOf, openOf, ruled, sampleOf, seenField, seeOf, SHOW_IDS, showOf, usualNewFields, viewersOf, viewOf, widest, withCurrency, type Eyes, type NewFields, type Show, type Viewer } from '@crm/shared/sight';
import { allSteps, fieldsOfStep, formOf } from '@crm/shared/tree';
import { FieldValue } from '../../../../ui/fields';
import { useChoices } from '../../../settings/Choices';
import type { Ctx } from '../../model/context';
import { describe, joinParts } from '../../model/text';
import { toNames } from '../../model/tokens';
import { useCtx } from '../context';

export const SHOW_ICON = { full: Eye, dots: Lock, filled: LockOpen, none: EyeOff } as const satisfies Record<Show, typeof Eye>;

/** Участник, чьими глазами смотрят. admin: администратор, у него нет своего столбца. */
export type Look = Viewer | 'admin';

export function useSight() {
  const { ctx, editable } = useCtx();
  const values = useChoices().data?.values;
  return useMemo(() => {
    const names = { role: (id: string) => ctx.d.role(id)?.name ?? '', step: (s: Step) => joinParts(describe(s, ctx).title), person: (id: string) => ctx.d.user(id)?.name ?? '' };
    const c = choicesOf(values);
    const rules: NewFields = ctx.world.sight?.rules ?? usualNewFields();
    // Право на личные данные у каждой роли своё, поэтому таблица показывает правило процесса, а о праве говорит отметка у поля.
    const eyes: Partial<Eyes> = { personal: true, personalBy: c.sightPersonal, openWho: c.sightOpenWho, openHow: c.sightOpenHow };
    const client = ctx.world.sight?.client ?? null;
    return { ctx, editable, names, rules, eyes, choices: c, client, columns: viewersOf(ctx.def, names, { client: !!client }), fields: ruled(ctx.def).fields, taken: ruled(ctx.def).taken };
  }, [ctx, editable, values]);
}
export type SightKit = ReturnType<typeof useSight>;

/** Что клиент увидит на самом деле: пока автор процесса о нём не сказал, решает кабинет клиента. */
export function clientCell(f: FieldDef, client: SightKit['client']): { show: Show; by: 'rule' | 'portal' | 'absent' } {
  if (seeOf(f)?.who.some((x) => x.who === 'client') || !client) return { show: clientShow(f), by: 'rule' };
  const set = client[f.id];
  if (!set) return { show: 'none', by: 'absent' };
  return { show: set === 'same' ? clientShow(f) : set, by: 'portal' };
}

const eyesFor = (k: SightKit, look: Look): Eyes => (look === 'admin' ? blindEyes({ ...k.eyes, admin: true }) : eyesOf(k.ctx.def, look, k.eyes));
/** Поле глазами участника. null: он не знает, что поле есть. */
function seen(k: SightKit, f: FieldDef, look: Look, own: boolean): { field: FieldDef; how: 'button' | 'login' | null } | null {
  if (look === 'client') {
    const { show } = clientCell(f, k.client);
    const field = seenField({ ...f, see: seeOf(f) ?? { who: [], rest: show } } as FieldDef, show, false);
    return field && { field, how: null };
  }
  const e = eyesFor(k, look);
  if (look !== 'admin' && cellChoices(f.id, look, k.ctx.def) !== SHOW_IDS) {
    const field = cellShow(f, look, k.ctx.def) === 'none' ? null : seenField({ ...f, see: seeOf(f) ?? { who: [], rest: 'dots' } } as FieldDef, 'dots', true);
    return field && { field, how: 'button' };
  }
  const show = own ? widest(showOf(f, e), 'filled') : showOf(f, e);
  const how = show === 'full' ? null : openOf(f, e);
  const field = own && !seeOf(f) ? f : seenField(f, show, how !== null);
  return field && { field, how };
}
const titleFor = (ctx: Ctx, fields: FieldDef[], data: RowData): string => {
  if (!ctx.def.title) return '';
  return fillText(ctx.def.title, (ref) => {
    const f = commonField(fields.find((x) => `data.${x.id}` === ref));
    if (!f) return toNames(`{{${ref}}}`, ctx.values, 'text');
    if (isCovered(f)) return '•••';
    const v = data[f.id];
    return f.type === 'money' ? formatMoney(Number(v), currencyOf(f, data)) : NAMED.includes(f.type) || f.pick ? String(v) : String(toHuman(f, v, data) ?? '');
  });
};

/** Такие поля хранят номер записи, а у примера записи нет: показывается придуманное название. */
const NAMED = ['user', 'team', 'link', 'file', 'formula', 'rollup', 'lookup'];
/** Карточка заявки глазами участника. small: только поля, для настроек шага. */
export function LookCard({ look, small }: { look: Look; small?: boolean }) {
  const k = useSight();
  const { ctx, fields } = k;
  const data = useMemo(() => Object.fromEntries(fields.map((f) => [f.id, sampleOf(f, k.rules)])) as RowData, [fields, k.rules]);
  const step = look.startsWith('step:') ? allSteps(ctx.def.steps).find((s) => s.id === look.slice(5)) : undefined;
  const own = new Set(formOf(step).map((f) => f.id));
  const list = fields.flatMap((f) => { const x = seen(k, f, look, own.has(f.id)); return x ? [x] : []; });
  const kept = withCurrency(list.map((x) => x.field), fields);
  const cards = kept.map((field) => ({ field, how: list.find((x) => x.field.id === field.id)!.how }));
  const hidden = fields.length - cards.length;
  const about = (field: FieldDef, how: 'button' | 'login' | null): string =>
    !isCovered(field) || field.shut === 'filled' ? '' : how === 'login' ? tr('откроет после подтверждения входа') : how === 'button' ? tr('откроет кнопкой') : tr('открыть нельзя');
  const row = ({ field, how }: (typeof cards)[number]) => (
    <div key={field.id}>
      <dt>{field.name || tr('Без названия')}</dt>
      <dd>{field.type === 'secret' && field.shut !== 'filled' && !own.has(field.id) ? '••••••••' : (NAMED.includes(field.type) || field.pick) && !isCovered(field) ? String(data[field.id]) : <FieldValue field={field} value={coverValue(field, data[field.id])} data={data} plain />}{about(field, how) && <small>{about(field, how)}</small>}</dd>
    </div>
  );
  const fills = cards.filter((x) => own.has(x.field.id));
  const reads = cards.filter((x) => !own.has(x.field.id));
  // Страница по ссылке называется как шаг, названия заявки на ней нет.
  const title = small ? '' : step && 'who' in step && step.who?.kind === 'external' ? joinParts(describe(step, ctx).title) : titleFor(ctx, fields, data);
  // Поля строк и выдачи, которые автор шага выбрал показать.
  const rows = (viewOf(step) ?? []).filter((r) => !r.startsWith('data.')).map((r) => ctx.field(r)?.name).filter(Boolean);
  return (
    <div className="look-card" data-small={small || undefined}>
      {title && <h4>{title}</h4>}
      {reads.length > 0 ? <dl>{reads.map(row)}</dl> : <p className="hint">{fields.length ? tr('Из данных заявки не увидит ничего') : tr('Полей пока нет')}</p>}
      {rows.length > 0 && <p className="hint">{tr('И ещё из строк: {list}', { list: rows.join(', ') })}</p>}
      {fills.length > 0 && <><h5>{tr('Заполняет')}</h5><dl>{fills.map(row)}</dl></>}
      {hidden > 0 && <p className="look-none"><MinusCircle size={14} aria-hidden="true" /> {tr('Не узнает, что есть ещё {n} {n|поле|поля|полей}', { n: hidden })}</p>}
    </div>
  );
}

/** Поле лежит в форме запуска или в форме шага: от этого зависит, в какой группе таблицы оно стоит. */
export function homeOf(ctx: Ctx): Map<string, string> {
  const out = new Map<string, string>(ctx.def.form.map((f) => [f.id, 'start']));
  for (const s of allSteps(ctx.def.steps)) for (const f of fieldsOfStep(s)) if (!out.has(f.id)) out.set(f.id, s.id);
  return out;
}
