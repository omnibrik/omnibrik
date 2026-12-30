// Настройка «Присмотра» для всей компании: когда тревожить, что видно о людях и что можно сделать с чужой заявкой.
import './watch.css';
import { useState } from 'react';
import { Link } from 'wouter';
import { same } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { ACTS, type Act, type Group, type WatchProcesses, type WatchSettings, type WatchSetup } from '@crm/shared/watch';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { Chips, ConfirmButton, Loading, NumberField, Radios, Select, Toggle } from '../../ui/kit';
import { picks, RuleForm, Say, slot } from './Rules';

const GROUPS: { id: Group; name: () => string }[] = [
  { id: 'lead', name: () => tr('Руководитель команды может') }, { id: 'own', name: () => tr('Ответственный за процесс может') }, { id: 'watch', name: () => tr('Тот, кому роль открывает чужие заявки, может') },
];

function Form({ setup, day }: { setup: WatchSetup; day: number }) {
  const [s, setS] = useState<WatchSettings>(setup.settings);
  const change = (patch: Partial<WatchSettings>) => setS((x) => ({ ...x, ...patch }));
  const save = useSend(() => api.put('/settings/watch', s), { refresh: ['/settings/watch', '/watch', '/requests'], done: tr('Сохранено') });
  useUnsaved(!same(s, setup.settings));
  const [was, will] = [setup.settings.keep, s.keep];
  const loses = will !== null && (was === null || will < was);
  const number = (label: string, value: number, set: (n: number) => void, max: number, min = 1) => <NumberField label={label} value={value} min={min} max={max} onChange={set} />;
  const button = { className: 'btn primary', disabled: save.isPending || same(s, setup.settings) };
  return (
    <div className="stack wt-settings">
      <section>
        <h2>{tr('Когда тревожить')}</h2>
        <p className="hint">{setup.own ? tr('Действует для всех процессов, кроме тех, у кого правила свои: их {n}. Свои правила задают в «Присмотре», у самого процесса.', { n: setup.own }) : tr('Действует для всех процессов. Отдельному процессу свои правила задают в «Присмотре».')} <Link href="/watch" className="link">{tr('Открыть «Присмотр»')}</Link></p>
        <RuleForm r={s.rules} day={day} floor={s.floor === null ? day : s.floor * 60} change={(patch) => setS((x) => ({ ...x, rules: { ...x.rules, ...patch } }))} />
      </section>

      <section>
        <h2>{tr('Что видно о людях')}</h2>
        <div className="input-field">
          <span>{tr('Кому открыта вкладка «Люди»?')}</span>
          <Radios label={tr('Кому открыта вкладка «Люди»?')} value={s.people} onChange={(people) => change({ people })} options={[
            { value: 'both', label: tr('Руководителям и тем, кто следит за процессом'), hint: tr('Руководителю видна его команда, остальным только те, кто работает в их процессе, и только их задачи в нём') },
            { value: 'lead', label: tr('Только руководителям, своя команда') }, { value: 'own', label: tr('Только тем, кто следит за процессом') }, { value: 'none', label: tr('Никому, кроме администратора') },
          ]} />
        </div>
        <div className="input-field">
          <span>{tr('Что видно о человеке, кроме его задач?')}</span>
          <Toggle on={s.shows.last} onChange={(last) => change({ shows: { ...s.shows, last } })}>{tr('Когда он последний раз что-то делал в заявках')}</Toggle>
          <Toggle on={s.shows.done} onChange={(done) => change({ shows: { ...s.shows, done } })}>{tr('Сколько задач закрыл сегодня и за неделю')}</Toggle>
          <small className="hint">{tr('Смены и время за компьютером настраиваются отдельно, в разделе «Личный кабинет».')}</small>
        </div>
        <div className="input-field">
          <span>{tr('Видны ли чужие черновики?')}</span>
          <Radios label={tr('Видны ли чужие черновики?')} value={s.drafts} onChange={(drafts) => change({ drafts })} options={[
            { value: 'none', label: tr('Нет, даже то, что черновик есть') }, { value: 'time', label: tr('Видно, что черновик есть и когда менялся') },
            { value: 'text', label: tr('Можно прочитать'), hint: tr('Люди перестают набирать начерно то, что ещё не готовы показать. В самой задаче появится надпись, что черновик виден. Набранное раньше останется закрытым, каждое чтение попадёт в журнал') },
          ]} />
        </div>
      </section>

      <section>
        <h2>{tr('Что можно сделать с чужой заявкой')}</h2>
        <p className="hint">{tr('Кто меняет сам процесс, может всё. Если человек подходит под несколько строк, ему можно всё, что отмечено хотя бы в одной.')}</p>
        {GROUPS.map((g) => (
          <div key={g.id} className="input-field">
            <span>{g.name()}</span>
            <Chips<Act> value={s.acts[g.id]} onChange={(list) => change({ acts: { ...s.acts, [g.id]: list } })} options={picks(ACTS)} />
          </div>
        ))}
        <Say line={tr('Об одной задаче напоминать не чаще, чем раз в {count} {n|минуту|минуты|минут}', { count: slot(0), n: s.remind })}>{[number(tr('Минут между напоминаниями'), s.remind, (remind) => change({ remind }), 10080)]}</Say>
      </section>

      <details className="wt-more-rules">
        <summary>{tr('Дополнительно')}</summary>
        <div className="wt-rule">
          <Say line={tr('Не тревожить раньше, чем через {mode} {hours}', { mode: slot(0), hours: slot(1) })}>
            {[<Select label={tr('Самая ранняя тревога')} value={s.floor === null ? 'day' : 'hours'} onChange={(v) => change({ floor: v === 'day' ? null : 4 })} options={[{ value: 'day', label: tr('рабочий день') }, { value: 'hours', label: tr('число рабочих часов') }]} />, s.floor !== null && number(tr('Рабочих часов до самой ранней тревоги'), s.floor, (floor) => change({ floor }), 200)]}
          </Say>
          <small className="hint">{tr('Нужно быстрым шагам: если шаг обычно занимает три минуты, десять минут ещё не повод тревожиться.')}</small>
        </div>
        <div className="wt-rule">
          <Say line={tr('Обычное время шага известно, когда его прошли {count} {n|раз|раза|раз}. До этого ждать {days} {m|рабочий день|рабочих дня|рабочих дней}', { count: slot(0), n: s.usualFrom, days: slot(1), m: s.unknown })}>
            {[number(tr('Сколько раз прошли шаг'), s.usualFrom, (usualFrom) => change({ usualFrom }), 200), number(tr('Рабочих дней ожидания'), s.unknown, (unknown) => change({ unknown }), 60)]}
          </Say>
        </div>
        <div className="wt-rule">
          <Say line={tr('Шаг стал хуже, если за {days} {n|день|дня|дней} из {from} и больше заявок плохих не меньше {share}% и в {times} раза больше обычного', { days: slot(0), n: s.steps.days, from: slot(1), share: slot(2), times: slot(3) })}>
            {[
              number(tr('За сколько дней'), s.steps.days, (days) => change({ steps: { ...s.steps, days } }), 30), number(tr('Не меньше заявок'), s.steps.from, (from) => change({ steps: { ...s.steps, from } }), 1000, 3),
              number(tr('Процентов плохих'), s.steps.share, (share) => change({ steps: { ...s.steps, share } }), 100),
              <Select label={tr('Во сколько раз больше обычного')} value={String(s.steps.times)} onChange={(v) => change({ steps: { ...s.steps, times: Number(v) } })} options={[...new Set([1.2, 1.5, 2, 3, 5, s.steps.times])].sort((a, b) => a - b).map((x) => ({ value: String(x), label: x.toLocaleString() }))} />,
            ]}
          </Say>
          <small className="hint">{tr('Плохие это возвраты, ошибки и просрочки. По меньшему числу заявок выводов нет. Пересчитывается раз в час.')}</small>
        </div>
        <div className="wt-rule">
          <Say line={tr('Сводка за день приходит {mode} {time}', { mode: slot(0), time: slot(1) })}>
            {[<Select label={tr('Когда приходит сводка')} value={s.digestAt === null ? 'start' : 'at'} onChange={(v) => change({ digestAt: v === 'start' ? null : '10:00' })} options={[{ value: 'start', label: tr('в начале рабочего дня') }, { value: 'at', label: tr('в выбранное время') }]} />, s.digestAt !== null && <input type="time" className="input" aria-label={tr('Время сводки')} required value={s.digestAt} onChange={(e) => e.target.value && change({ digestAt: e.target.value })} />]}
          </Say>
          <Say line={tr('Об одном процессе писать не чаще, чем раз в {count} {n|минуту|минуты|минут}', { count: slot(0), n: s.pause })}>{[number(tr('Минут между сообщениями'), s.pause, (pause) => change({ pause }), 1440)]}</Say>
          <small className="hint">{tr('За это время новые случаи копятся и приходят одним сообщением.')}</small>
        </div>
        <div className="input-field">
          <span>{tr('Сколько хранить историю случаев?')}</span>
          <Radios label={tr('Сколько хранить историю случаев?')} value={s.keep === null ? 'all' : 'some'} onChange={(v) => change({ keep: v === 'all' ? null : (was ?? 12) })}
            options={[{ value: 'all', label: tr('Пока есть сама заявка') }, { value: 'some', label: tr('Удалять старые'), hint: tr('Без возврата. Сами заявки остаются') }]}
            extra={{ some: <label className="row"><span>{tr('Старше, месяцев')}</span>{number(tr('Старше, месяцев'), s.keep ?? 12, (keep) => change({ keep }), 120)}</label> }} />
        </div>
      </details>

      {loses ? <ConfirmButton {...button} title={tr('Удалить случаи старше {n} {n|месяца|месяцев|месяцев}?', { n: will })} text={tr('Закрытые случаи исчезнут из истории. Вернуть их будет нельзя.')} confirm={tr('Сохранить и удалить')} onConfirm={() => save.mutate()}>{tr('Сохранить')}</ConfirmButton>
        : <button type="button" {...button} onClick={() => save.mutate()}>{tr('Сохранить')}</button>}
    </div>
  );
}

export function WatchSettingsPage() {
  const { data, error } = useGet<WatchSetup>('/settings/watch');
  const day = useGet<WatchProcesses>('/watch/processes').data?.day;
  if (error && !data) return <p className="hint">{error.message}</p>;
  return data && day ? <Form key={JSON.stringify(data.settings)} setup={data} day={day} /> : <Loading />;
}
