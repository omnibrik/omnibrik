// Когда тревожить и кому писать: фразы, в которых можно поменять слова. Одна форма для всей компании и для отдельного процесса.
import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { same } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { BOSSES, CAUSES, HOURS_MAX, rulesOf, TELLS, workText, type Boss, type Cause, type Tell, type WatchProcess, type WatchRules } from '@crm/shared/watch';
import { api, useSend } from '../../app/api';
import { Chips, Dialog, NumberField, Radios, Select } from '../../ui/kit';

/** Место поля внутри фразы. Перевод сам решает, где оно стоит в его языке. */
export const slot = (i: number) => `\u0001${i}\u0001`;
export function Say({ line, children }: { line: string; children: ReactNode[] }) {
  return <p className="wt-say">{line.split('\u0001').map((part, i) => <Fragment key={i}>{i % 2 ? children[Number(part)] : part}</Fragment>)}</p>;
}
export const picks = <K extends string>(names: Record<K, string>) => (Object.keys(names) as K[]).map((value) => ({ value, label: tr(names[value]) }));

/** day: рабочих минут в дне. floor: раньше стольких рабочих минут не тревожим. */
export function RuleForm({ r, day, floor, change }: { r: WatchRules; day: number; floor: number; change: (patch: Partial<WatchRules>) => void }) {
  const mode = (
    <Select label={tr('Когда заявка застряла')} value={r.hours === null ? 'usual' : 'hours'} onChange={(v) => change({ hours: v === 'usual' ? null : Math.max(1, Math.round(day / 60)) })}
      options={[{ value: 'usual', label: tr('дольше обычного') }, { value: 'hours', label: tr('больше, чем') }]} />
  );
  const silent = r.tell === 'never';
  return (
    <>
      <div className="wt-rule">
        {r.hours === null
          ? <Say line={tr('Заявка застряла, если стоит на шаге {mode} в {times} {n|раз|раза|раз}', { mode: slot(0), times: slot(1), n: r.times })}>{[mode, <NumberField label={tr('Во сколько раз дольше обычного')} value={r.times} max={50} onChange={(times) => change({ times })} />]}</Say>
          : <Say line={tr('Заявка застряла, если стоит на шаге {mode} {hours} {n|рабочий час|рабочих часа|рабочих часов}', { mode: slot(0), hours: slot(1), n: r.hours })}>{[mode, <NumberField label={tr('Рабочих часов')} value={r.hours} max={HOURS_MAX} onChange={(hours) => change({ hours })} />]}</Say>}
        <small className="hint">
          {r.hours === null ? tr('Обычное время система считает сама по прошлым заявкам. Раньше чем через {time} работы не тревожит.', { time: workText(floor, day) })
            : r.hours * 60 >= day ? tr('По графику компании это {time}. Выходные и ночь не считаются.', { time: workText(r.hours * 60, day) }) : tr('Выходные и ночь не считаются.')}
        </small>
      </div>
      <div className="wt-rule">
        <Say line={tr('Тревожить и тогда, когда её вернули на доработку больше {count} {n|раза|раз|раз}', { count: slot(0), n: r.returns })}>{[<NumberField label={tr('Сколько возвратов допустимо')} value={r.returns} min={0} max={50} onChange={(returns) => change({ returns })} />]}</Say>
      </div>
      <div className="input-field">
        <span>{tr('Когда об этом писать?')}</span>
        <Radios label={tr('Когда об этом писать?')} value={r.tell} onChange={(tell: Tell) => change({ tell })} options={picks(TELLS).map((o) => ({ ...o, hint: o.value === 'daily' ? tr('Если исполнитель сам нажал «Не получается», сообщение придёт сразу') : undefined }))} />
      </div>
      {!silent && (
        <>
          <div className="input-field">
            <span>{tr('Кому?')}</span>
            <Chips<Boss> value={r.to} onChange={(to) => change({ to })} options={picks(BOSSES)} />
            {!r.to.length && <small className="hint">{tr('Никто не выбран: писать будет некому, случаи останутся только на экране')}</small>}
          </div>
          <div className="input-field">
            <span>{tr('О чём?')}</span>
            <Chips<Cause> value={r.about} onChange={(about) => change({ about })} options={picks(CAUSES)} />
            <small className="hint">{r.about.includes('late') ? tr('О просрочке пишет ещё и сам шаг, если это настроено в процессе: сообщений может прийти два.') : tr('О просрочке пишет сам шаг, как настроено в процессе. На экране «Присмотр» видно всё, что бы вы ни выбрали.')}</small>
          </div>
        </>
      )}
    </>
  );
}

/** Правила одного процесса. Хранится только то, чем они отличаются от общих: поменяются общие, поменяется и остальное. */
export function Rules({ p, common, day, floor, onClose }: { p: WatchProcess; common: WatchRules; day: number; floor: number; onClose: () => void }) {
  const [r, setR] = useState<WatchRules>(rulesOf(p.own, common));
  const save = useSend((rules: Partial<WatchRules> | null) => api.put(`/watch/rules/${p.id}`, { rules }), { refresh: ['/watch'], done: tr('Сохранено'), onDone: onClose });
  const own = Object.fromEntries(Object.entries(r).filter(([k, v]) => !same(v, common[k as keyof WatchRules]))) as Partial<WatchRules>;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!save.isPending) save.mutate(Object.keys(own).length ? own : null);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Когда тревожить')} about={p.own ? tr('{name}. У процесса свои правила.', { name: p.name }) : tr('{name}. Сейчас правила общие для всех процессов.', { name: p.name })}>
      <form className="wt-form" onSubmit={submit}>
        <RuleForm r={r} day={day} floor={floor} change={(patch) => setR((x) => ({ ...x, ...patch }))} />
        <div className="dialog-actions spread">
          {p.own ? <button type="button" className="btn" disabled={save.isPending} onClick={() => save.mutate(null)}>{tr('Вернуть общие правила')}</button> : <span />}
          <button type="submit" className="btn primary" disabled={save.isPending}>{tr('Сохранить')}</button>
        </div>
      </form>
    </Dialog>
  );
}
