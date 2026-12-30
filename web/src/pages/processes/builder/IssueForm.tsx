import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { isComputed, kindOf, SYSTEM_FIELDS } from '@crm/shared/fields';
import { listAnd, tr } from '@crm/shared/i18n';
import { plural } from '@crm/shared/plural';
import type { IssueStep } from '@crm/shared/process';
import { loopOf } from '@crm/shared/tree';
import { useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Chips, Field, NumberField, Radios, Select, Toggle } from '../../../ui/kit';
import type { Ctx } from '../model/context';
import { SCOPE_NAME, scopeName } from '../model/text';
import { useStore } from '../store';
import { useCtx } from './context';
import { WhoField } from './fields';
import { IssueSee } from './sight/IssueSee';
import { RefTags, ValueMenu } from './values';

const PEOPLE = ['user', 'team', 'process'];

function explain(step: IssueStep, ctx: Ctx): string {
  if (step.repeat === 'free') return tr('Строку можно выдавать сколько угодно раз кому угодно.');
  if (step.repeat === 'once') return tr('Выданная строка больше никому не попадёт. Подходит для товаров, которые продаются один раз.');
  if (!step.scope.length) return tr('Выберите хотя бы один вариант.');
  if (step.scope.length > 1) return tr('Повтор запрещён, только если совпало всё сразу: {list}.', { list: listAnd(step.scope.map((k) => scopeName(ctx, k).toLowerCase())) });
  const [key] = step.scope;
  return {
    user: tr('Один сотрудник не получит строку дважды. Другому сотруднику её можно выдать.'),
    team: tr('Строка, выданная одной команде, ей больше не попадёт. Другой команде её можно выдать.'),
    process: tr('Строка, выданная в этом процессе, в нём больше не попадётся. В другом процессе её можно выдать.'),
  }[key] ?? tr('Строка, выданная на одно значение «{name}», на него больше не попадёт. На другое значение её можно выдать снова.', { name: refLabel(ctx, key) });
}
const refLabel = (ctx: Ctx, ref: string) => scopeName(ctx, ref);

/** Три примера для столбца: настоящие варианты, люди и команды, если они есть. */
function samplesOf(ctx: Ctx, key: string): string[] {
  const three = (list: string[], name: string) => [0, 1, 2].map((i) => list[i] ?? `${name} ${tr('АБВ')[i]}`);
  if (key === 'user') return three(ctx.d.users.filter((u) => u.active).map((u) => u.name), tr('Сотрудник'));
  if (key === 'team') return three(ctx.d.teams.map((t) => t.name), tr('Команда'));
  if (key === 'process') return [tr('Этот процесс'), tr('Другой процесс'), tr('Третий процесс')];
  const f = ctx.field(key);
  if (f?.type === 'user') return samplesOf(ctx, 'user');
  if (f?.type === 'team') return samplesOf(ctx, 'team');
  if (f?.type === 'currency') return three(ctx.d.currencies.map((c) => c.code), tr('Валюта'));
  return three(f?.options?.map((o) => o.label) ?? [], f?.name ?? tr('Значение'));
}
function sampleColumns(step: IssueStep, ctx: Ctx): string[] {
  const lists = (step.repeat === 'scoped' && step.scope.length ? step.scope : ['user']).map((k) => samplesOf(ctx, k));
  if (lists.length === 1) return lists[0];
  const pick = (idx: number[]) => lists.map((l, i) => l[idx[i]]).join(', ');
  const zero = lists.map(() => 0);
  return [pick(zero), pick(zero.map((_, i) => (i === lists.length - 1 ? 1 : 0))), pick(zero.map((_, i) => (i === 0 ? 1 : 0)))];
}

const TAKE = 2;
const ROWS = [tr('Строка 1'), tr('Строка 2'), tr('Строка 3'), tr('Строка 4'), tr('Строка 5'), tr('Строка 6')];

/** Живой пример: показывает, какие строки ещё можно выдать при текущем правиле. */
function Sandbox({ step }: { step: IssueStep }) {
  const { ctx } = useCtx();
  const columns = sampleColumns(step, ctx);
  const shape = `${step.repeat}|${columns.join('|')}`;
  const fresh = (): number[][] => ROWS.map((_, r) => columns.map((_, c) => (c === 0 && r < TAKE ? 1 : 0)));
  const [given, setGiven] = useState(fresh);
  const [note, setNote] = useState('');
  useEffect(() => {
    setGiven(fresh());
    setNote('');
  }, [shape]);

  const free = (r: number, c: number) => {
    const cells = given[r] ?? [];
    if (step.repeat === 'free') return true;
    if (step.repeat === 'once') return cells.every((n) => !n);
    return !cells[c];
  };
  const give = (c: number) => {
    const ready = ROWS.map((_, r) => r).filter((r) => free(r, c)).slice(0, TAKE);
    if (!ready.length) {
      setNote(tr('Для «{columns}» подходящих строк больше нет', { columns: columns[c] }));
      return;
    }
    setGiven((g) => g.map((cells, r) => cells.map((n, k) => (k === c && ready.includes(r) ? n + 1 : n))));
    setNote(tr('«{name}»: {n|выдана|выданы|выданы} {list}', { name: columns[c], n: ready.length, list: listAnd(ready.map((r) => ROWS[r].toLowerCase())) }));
  };

  return (
    <div className="sandbox">
      <div className="sandbox-head">
        <b>{tr('Попробуйте правило')}</b>
        <button type="button" className="link" onClick={() => { setGiven(fresh()); setNote(''); }}>
          <RotateCcw size={13} /> {tr('Сбросить')}
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">{tr('Строка')}</th>
            {columns.map((c, k) => <th key={k} scope="col">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((name, r) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {columns.map((_, k) => {
                const n = given[r]?.[k] ?? 0;
                const state = n ? 'given' : free(r, k) ? 'free' : 'locked';
                const label = { given: tr('выдана'), free: tr('можно выдать'), locked: tr('нельзя выдать') }[state];
                return (
                  <td key={k}>
                    <span className="cell" data-state={state} role="img" aria-label={label} title={label}>
                      {state === 'given' && (n > 1 ? n : <Check size={13} strokeWidth={3} />)}
                      {state === 'locked' && <Minus size={13} />}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td />
            {columns.map((c, k) => (
              <td key={k}>
                <button type="button" className="btn small" aria-label={tr('Выдать две строки: {n}', { n: c })} onClick={() => give(k)}>{tr('Выдать')}</button>
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      <p className="sandbox-legend">
        <span className="cell" data-state="given"><Check size={11} strokeWidth={3} /></span> {tr('выдана')}
        <span className="cell" data-state="free" /> {tr('можно')}
        <span className="cell" data-state="locked"><Minus size={11} /></span> {tr('нельзя')}
      </p>
      <p className="sandbox-note" aria-live="polite">{note || tr('Нажмите «Выдать» и посмотрите, какие строки останутся доступны.')}</p>
    </div>
  );
}

export function IssueForm({ step }: { step: IssueStep }) {
  const d = useDirectory();
  const { ctx } = useCtx();
  const patch = useStore((s) => s.patchStep);
  const set = (p: Partial<IssueStep>, key?: string) => patch(step.id, p, key);
  const fields = useMemo(() => d.base(step.baseId)?.fields ?? [], [d, step.baseId]);
  const dyn = useMemo(() => [{ ref: 'me', label: tr('Тот, кто получает строки') }, { ref: 'my.team', label: tr('Команда того, кто получает') }, ...ctx.values.map((v) => ({ ref: v.ref, label: v.field.name }))], [ctx]);
  const refs = step.scope.filter((k) => !PEOPLE.includes(k));
  const sortable = fields.filter((f) => ['number', 'money', 'date', 'datetime', 'text'].includes(kindOf(f)));
  return (
    <>
      <Field q={tr('Из какой базы выдавать?')}>
        <Select label={tr('База')} value={step.baseId} placeholder={tr('Выберите базу')} options={d.bases.map((b) => ({ value: b.id, label: b.name }))}
          onChange={(baseId) => baseId !== step.baseId && set({ baseId, filter: { match: 'all', items: [] }, editable: [], order: 'new' })} />
      </Field>

      {step.baseId && (
        <Field q={tr('Какие строки подходят?')}>
          <FilterEditor filter={step.filter} fields={[...fields, ...SYSTEM_FIELDS]} dyn={dyn} empty={tr('Подходит любая строка')} onChange={(filter) => set({ filter }, 'filter')} />
        </Field>
      )}

      <WhoField q={tr('Кому выдать?')} shift who={step.who} onChange={(who, key) => set({ who }, key)} />

      <Field q={tr('Сколько строк?')}>
        <div className="row">
          <NumberField label={tr('Строк за раз')} max={10_000} value={step.perTake} onChange={(perTake) => set({ perTake }, 'perTake')} />
          <span>{step.perDay === null ? tr('за раз') : tr('за раз, не больше')}</span>
          {step.perDay !== null && (
            <>
              <NumberField label={tr('Строк в день')} value={step.perDay} onChange={(perDay) => set({ perDay }, 'perDay')} />
              <span>{tr('в день')}</span>
            </>
          )}
        </div>
        <Toggle on={step.perDay !== null} onChange={(on) => set({ perDay: on ? step.perTake * 5 : null })}>{tr('Ограничить число строк в день')}</Toggle>
      </Field>

      <Field q={tr('Можно ли выдать ту же строку ещё раз?')} hint={explain(step, ctx)}>
        <Radios label={tr('Повторная выдача')} value={step.repeat} onChange={(repeat) => set({ repeat, scope: repeat === 'scoped' && !step.scope.length ? ['user'] : step.scope })}
          options={[
            { value: 'scoped', label: tr('Один раз на каждый…') },
            { value: 'once', label: tr('Один раз, потом больше никому') },
            { value: 'free', label: tr('Без ограничений') },
          ]}
          extra={{
            scoped: (
              <>
                <Chips value={step.scope.filter((k) => PEOPLE.includes(k))} options={PEOPLE.map((k) => ({ value: k, label: SCOPE_NAME[k] }))} onChange={(own) => set({ scope: [...own, ...refs] })} />
                <RefTags value={refs} onChange={(next) => set({ scope: [...step.scope.filter((k) => PEOPLE.includes(k)), ...next] })} />
                <ValueMenu onPick={(v) => !step.scope.includes(v.ref) && set({ scope: [...step.scope, v.ref] })}>
                  <button type="button" className="add"><Plus size={15} /> {tr('Поле заявки или строки')}</button>
                </ValueMenu>
                <Toggle on={step.cooldownDays !== null} onChange={(on) => set({ cooldownDays: on ? 30 : null })}>{tr('Снять запрет через время')}</Toggle>
                {step.cooldownDays !== null && (
                  <div className="row">
                    <NumberField label={tr('Дней до снятия запрета')} value={step.cooldownDays} onChange={(cooldownDays) => set({ cooldownDays }, 'cooldown')} />
                    <span>{plural(step.cooldownDays, ['день', 'дня', 'дней'])}</span>
                  </div>
                )}
              </>
            ),
          }} />
        <Toggle on={step.exclusive} onChange={(exclusive) => set({ exclusive })}>{tr('Пока строка у одного сотрудника, другим её не выдавать')}</Toggle>
        <Sandbox step={step} />
      </Field>

      {fields.length > 0 && (
        <Field q={tr('Что получатель может заполнить?')} hint={tr('Остальные поля строки он только видит')}>
          <Chips options={fields.filter((f) => !isComputed(f)).map((f) => ({ value: f.id, label: f.name }))} value={step.editable} onChange={(editable) => set({ editable })} />
        </Field>
      )}

      {fields.length > 0 && <IssueSee step={step} />}

      <Field q={tr('В каком порядке?')}>
        <Select label={tr('Порядок')} value={step.order}
          options={[{ value: 'new', label: tr('Сначала новые') }, { value: 'old', label: tr('Сначала старые') }, { value: 'random', label: tr('Случайно') }, ...sortable.map((f) => ({ value: f.id, label: tr('По полю «{name}»', { name: f.name }) }))]}
          onChange={(order) => set({ order, orderDesc: false })} />
        {sortable.some((f) => f.id === step.order) && <Toggle on={!!step.orderDesc} onChange={(orderDesc) => set({ orderDesc })}>{tr('Начинать с больших значений')}</Toggle>}
      </Field>

      <Field q={tr('Если строку не обработали?')}>
        <Toggle on={step.returnHours !== null} onChange={(on) => set({ returnHours: on ? 24 : null })}>{tr('Вернуть в базу')}</Toggle>
        {step.returnHours !== null && (
          <div className="row">
            <span>{tr('через')}</span>
            <NumberField label={tr('Часов до возврата')} value={step.returnHours} onChange={(returnHours) => set({ returnHours }, 'returnHours')} />
            <span>{plural(step.returnHours, ['час', 'часа', 'часов'])}</span>
          </div>
        )}
      </Field>

      <Field q={tr('Если строк не хватает?')}>
        <Select label={tr('Нехватка строк')} value={step.short}
          options={[{ value: 'partial', label: tr('Выдать сколько есть и сообщить руководителю команды') }, { value: 'wait', label: tr('Ждать, пока появятся новые') }]}
          onChange={(short) => set({ short })} />
      </Field>

      {(step.renew || !loopOf(ctx.def.steps, step.id)) && (
        <Field q={tr('Если заявка вернётся на этот шаг?')}>
          <Radios label={tr('Если заявка вернётся на этот шаг')} value={step.renew ? 'renew' : 'add'} onChange={(v) => set({ renew: v === 'renew' || undefined })}
            options={[
              { value: 'add', label: tr('Оставить выданное и добавить новое') },
              { value: 'renew', label: tr('Забрать прежнее и выдать заново'), hint: tr('Останется то, что сотрудник отметил готовым, и то, чей секрет уже получил клиент. Прежние строки выдаются снова, только если других не хватило') },
            ]} />
        </Field>
      )}
    </>
  );
}
