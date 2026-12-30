// Вкладка «Кто что видит»: поля строками, участники столбцами. Нажатие на клетку меняет одно значение, и его можно отменить.
import './sight.css';
import { ChevronRight, TriangleAlert, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { mark, tr } from '@crm/shared/i18n';
import type { FormField, IssueStep } from '@crm/shared/process';
import { cellChoices, cellShow, putCell, putRule, SHOW_IDS, SHOWN, viewedFields, type Column, type Show, type Viewer } from '@crm/shared/sight';
import { doubtOf } from '@crm/shared/sight-check';
import { allSteps, startBaseId } from '@crm/shared/tree';
import { IconButton, Pill, Select } from '../../../../ui/kit';
import { describe, joinParts } from '../../model/text';
import { useStore } from '../../store';
import { typeName } from '../FormBuilder';
import { clientCell, homeOf, LookCard, SHOW_ICON, useSight, type Look, type SightKit } from './look';
import { RuleEditor } from './Rule';

const SAYS: Record<Show, string> = {
  full: mark('Видит значение сразу'), dots: mark('Видит название поля и точки, открывает кнопкой, если можно'), filled: mark('Знает только, что поле заполнено'), none: mark('Не узнает даже, что такое поле есть'),
};
const Word = ({ show }: { show: Show }) => {
  const I = SHOW_ICON[show];
  return <><I size={14} aria-hidden="true" /><span>{tr(SHOWN[show])}</span></>;
};

function Cell({ label, show, note, choices = SHOW_IDS, onPick }: { label: string; show: Show; /** Почему в клетке стоит не то, что записано в правиле. */ note?: string; choices?: Show[]; onPick?: (show: Show) => void }) {
  if (!onPick) return <span className="sight-cell" data-show={show} title={note}><Word show={show} /></span>;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="sight-cell" data-show={show} title={note} aria-label={tr('{label}: {show}. Изменить', { label, show: tr(SHOWN[show]) })}><Word show={show} /></button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu sight-menu" sideOffset={4} collisionPadding={8}>
          <DropdownMenu.Label className="sight-menu-head">{label}{note && <small>{note}</small>}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={show} onValueChange={(v) => v !== show && onPick(v as Show)}>
            {choices.map((id) => {
              const I = SHOW_ICON[id];
              return <DropdownMenu.RadioItem key={id} value={id} className="menu-item"><I size={16} aria-hidden="true" /><span>{tr(SHOWN[id])}<small>{tr(SAYS[id])}</small></span></DropdownMenu.RadioItem>;
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Group({ name, count, open, onOpen, children, span }: { name: ReactNode; count: number; open: boolean; onOpen: () => void; children: ReactNode; span: number }) {
  return (
    <tbody>
      <tr className="sight-group">
        <th colSpan={span} scope="colgroup"><button type="button" aria-expanded={open} onClick={onOpen}><ChevronRight size={15} aria-hidden="true" /> <span>{name}</span> <small>{count}</small></button></th>
      </tr>
      {open && children}
    </tbody>
  );
}

/** Строка выданного: видит её только получатель, поэтому столбец один на всю ширину. */
function IssuedRows({ step, k, span }: { step: IssueStep; k: SightKit; span: number }) {
  const patchStep = useStore((s) => s.patchStep);
  const fields = k.ctx.d.base(step.baseId)?.fields ?? [];
  return fields.map((f) => {
    const rule = step.see?.find((x) => x.field === f.id);
    const show = rule?.show ?? (f.type === 'secret' || f.mask !== undefined ? 'dots' : 'full');
    return (
      <tr key={f.id}>
        <th scope="row"><span className="sight-name">{f.name}</span></th>
        <td colSpan={span - 1}><span className="sight-issued">{tr('Получатель строки')}: <Cell label={tr('«{name}», получатель строки', { name: f.name })} show={show} onPick={k.editable ? (next) => patchStep(step.id, { see: [...(step.see ?? []).filter((x) => x.field !== f.id), { field: f.id, show: next }] }) : undefined} /></span></td>
      </tr>
    );
  });
}

export function SightView() {
  const k = useSight();
  const { ctx, fields, columns, editable } = k;
  const { patchDef, showSight, select, setMode } = useStore.getState();
  const picked = useStore((s) => s.sightField);
  const [look, setLook] = useState<Look | 'off'>('off');
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const home = useMemo(() => homeOf(ctx), [ctx]);
  const steps = allSteps(ctx.def.steps);
  const issues = steps.filter((s): s is IssueStep => s.kind === 'issue' && !!s.baseId);
  const read = [...new Set([startBaseId(ctx.def), ...steps.flatMap((s) => (s.kind === 'record' || s.kind === 'each' ? [s.baseId] : []))])].flatMap((id) => (id ? [{ id, name: ctx.world.baseName(id) }] : []));
  const span = columns.length + 2;
  const groups = ['start', ...steps.map((s) => s.id)].map((id) => ({ id, fields: fields.filter((f) => home.get(f.id) === id) })).filter((g) => g.fields.length);
  const groupName = (id: string) => (id === 'start' ? tr('Форма запуска') : joinParts(describe(steps.find((s) => s.id === id)!, ctx).title));
  const put = (f: FormField, column: Viewer | 'rest', show: Show) => {
    const { form, steps: next } = putCell(ctx.def, f.id, column, show);
    patchDef({ form, steps: next });
  };
  const dropColumn = (c: Column) => {
    let def = ctx.def;
    for (const f of fields) if (f.see && !k.taken.has(f.id)) def = putRule(def, f.id, { ...f.see, who: f.see.who.filter((x) => x.who !== c.id), ...(f.see.opens ? { opens: f.see.opens.filter((x) => x !== c.id) } : {}) });
    patchDef({ form: def.form, steps: def.steps });
  };
  const known = (c: Column) => !((c.id.startsWith('role:') && !ctx.d.role(c.id.slice(5))) || (c.id.startsWith('step:') && !steps.some((s) => s.id === c.id.slice(5))));
  const cell = (f: FormField, c: Column) => {
    const label = tr('«{field}», {who}', { field: f.name || tr('Без названия'), who: c.name });
    if (c.id === 'client') {
      const { show, by } = clientCell(f, k.client);
      const note = by === 'portal' ? tr('Так решено в кабинете клиента') : by === 'absent' ? tr('В кабинете клиента это поле не показано') : undefined;
      return <Cell label={label} show={show} note={note} onPick={editable ? (next) => put(f, c.id, next) : undefined} />;
    }
    const choices = cellChoices(f.id, c.id, ctx.def);
    if (choices !== SHOW_IDS) return <Cell label={label} show={cellShow(f, c.id, ctx.def)} choices={choices} note={tr('По ссылке видна только форма шага. Остальное можно лишь открыть кнопкой')} onPick={editable && choices.length ? (next) => put(f, c.id, next) : undefined} />;
    const cut = c.id.startsWith('step:') && viewedFields(steps.find((s) => s.id === c.id.slice(5)))?.has(f.id) === false;
    return <Cell label={label} show={cellShow(f, c.id, ctx.def, k.eyes)} note={cut ? tr('На этом шаге исполнителю показывают только выбранное') : undefined} onPick={editable ? (next) => put(f, c.id, next) : undefined} />;
  };
  const doubts = fields.map((f) => doubtOf(ctx.def, f, ctx.world.sight)).filter(Boolean).length;
  return (
    <div className="sight">
      <header className="sight-head">
        <div>
          <h1>{tr('Кто что видит')}</h1>
          <p className="hint">{editable ? tr('Нажмите на клетку, чтобы поменять, и на название поля, чтобы решить, кто открывает точки и сколько хранить значение.') : tr('Менять этот процесс вам нельзя, но видно, кому что открыто.')}</p>
        </div>
        <label className="sight-look">
          <span>{tr('Посмотреть глазами')}</span>
          <Select label={tr('Посмотреть глазами')} value={look} options={[{ value: 'off' as Look | 'off', label: tr('Никого, только таблица') }, ...columns.filter((c) => c.id !== 'service').map((c) => ({ value: c.id as Look | 'off', label: c.name })), { value: 'admin' as const, label: tr('Администратор') }]} onChange={setLook} />
        </label>
      </header>
      {look !== 'off' && (
        <section className="sight-looks" aria-label={tr('Карточка заявки глазами участника')}>
          <p className="hint">{tr('{who}: такой будет карточка заявки. Значения придуманы.', { who: look === 'admin' ? tr('Администратор') : columns.find((c) => c.id === look)?.name ?? '' })}</p>
          <LookCard look={look} />
        </section>
      )}
      {doubts > 0 && <p className="see-doubt"><TriangleAlert size={16} aria-hidden="true" /> {tr('Проверьте {n} {n|поле|поля|полей}: важное видят слишком многие. Публиковать это не мешает.', { n: doubts })}</p>}
      {fields.length || issues.length ? (
        <div className="sight-scroll" tabIndex={0} role="region" aria-label={tr('Таблица «Кто что видит»')}>
          <table className="sight-table">
            <thead>
              <tr>
                <th scope="col">{tr('Поле')}</th>
                {columns.map((c) => (
                  <th key={c.id} scope="col">
                    {c.stepId ? <button type="button" className="link" title={tr('Открыть шаг на схеме')} onClick={() => { setMode('map'); select(c.stepId!, true); }}>{c.who ?? c.name}</button> : <span>{c.name}</span>}
                    {c.at && <small>{c.at}</small>}
                    {!known(c) && editable && <IconButton label={tr('Убрать из правил: {name}', { name: c.name })} onClick={() => dropColumn(c)}><X size={13} /></IconButton>}
                  </th>
                ))}
                <th scope="col">{tr('Остальные')}<small>{tr('кому открыта заявка')}</small></th>
              </tr>
            </thead>
            {groups.map((g) => (
              <Group key={g.id} name={groupName(g.id)} count={g.fields.length} span={span} open={!shut[g.id]} onOpen={() => setShut({ ...shut, [g.id]: !shut[g.id] })}>
                {g.fields.map((f) => {
                  const doubt = doubtOf(ctx.def, f, ctx.world.sight);
                  const from = k.taken.get(f.id);
                  return (
                    <Fragment key={f.id}>
                      <tr data-on={picked === f.id || undefined} data-doubt={doubt ? true : undefined}>
                        <th scope="row">
                          <button type="button" className="sight-name" aria-pressed={picked === f.id} onClick={() => showSight(picked === f.id ? null : f.id)}>{f.name || tr('Без названия')}</button>
                          <small>{typeName(f)}{from && `. ${tr('Посчитано из «{name}»', { name: fields.find((x) => x.id === from[0])?.name ?? '' })}`}</small>
                          {f.personal && <Pill color="violet">{k.choices.sightPersonal === 'both' ? tr('Личное: нужно ещё право роли') : tr('Личное')}</Pill>}
                          {doubt && <small className="sight-doubt"><TriangleAlert size={13} aria-hidden="true" /> {doubt}</small>}
                        </th>
                        {columns.map((c) => <td key={c.id}>{cell(f, c)}</td>)}
                        <td><Cell label={tr('«{field}», остальные', { field: f.name })} show={f.see ? f.see.rest : cellShow(f, 'watch', ctx.def, k.eyes)} onPick={editable ? (next) => put(f, 'rest', next) : undefined} /></td>
                      </tr>
                    </Fragment>
                  );
                })}
              </Group>
            ))}
            {issues.map((s) => {
              const n = ctx.d.base(s.baseId)?.fields.length ?? 0;
              return <Group key={s.id} name={tr('Выданная строка: {name}', { name: ctx.world.baseName(s.baseId!) })} count={n} span={span} open={!!shut[s.id]} onOpen={() => setShut({ ...shut, [s.id]: !shut[s.id] })}><IssuedRows step={s} k={k} span={span} /></Group>;
            })}
          </table>
        </div>
      ) : <p className="hint">{tr('Полей пока нет. Добавьте их в форму запуска или в шаги, и они появятся здесь.')}</p>}
      {read.length > 0 && <p className="hint">{tr('Кому видны поля самих строк, решают права ролей на базу:')} {read.map((b, i) => <Fragment key={b.id}>{i > 0 && ', '}<Link href={`/bases/${b.id}/settings`} className="link">{b.name}</Link></Fragment>)}</p>}
    </div>
  );
}

/** Правая панель вкладки: правило выбранного поля. */
export function SightPanel() {
  const k = useSight();
  const picked = useStore((s) => s.sightField);
  const { showSight } = useStore.getState();
  const field = k.fields.find((f) => f.id === picked);
  if (!field) {
    return (
      <div className="side-body">
        <header className="side-head"><h2>{tr('Что значат слова')}</h2></header>
        <dl className="sight-legend">{SHOW_IDS.map((id) => <div key={id}><dt><span className="sight-cell" data-show={id}><Word show={id} /></span></dt><dd>{tr(SAYS[id])}</dd></div>)}</dl>
        <p className="hint">{tr('Администратор видит всё. Закрытое от остальных он открывает кнопкой, и это попадает в журнал.')}</p>
      </div>
    );
  }
  return (
    <div className="side-body">
      <header className="side-head">
        <h2>{field.name || tr('Без названия')}</h2>
        <div className="side-actions"><IconButton data-shut label={tr('Закрыть настройку поля')} onClick={() => showSight(null)}><X size={16} /></IconButton></div>
      </header>
      {k.editable ? <RuleEditor field={field} /> : <p className="hint">{tr('Менять этот процесс вам нельзя.')}</p>}
    </div>
  );
}
