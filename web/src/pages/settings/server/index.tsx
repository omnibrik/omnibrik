// «Сервер»: всё ли в порядке, сколько хранить накопленное, о чём и кого предупреждать.
import './server.css';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CRASH_DAYS, KEEP_LIMITS, PORTION_LIMITS, SERVER_DEFAULT, shorter, WARN_LIMITS, type Crash, type KeepKey, type ServerRules, type ServerRulesView, type ServerState } from '@crm/shared/health';
import { locale, tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../app/api';
import { useUnsaved } from '../../../app/leave';
import { useDirectory } from '../../../app/session';
import { ConfirmButton, Loading, NumberField, Picker, Radios, Toggle } from '../../../ui/kit';
import { Copy } from '../api/parts';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const number = (n: number, digits = 0) => n.toLocaleString(locale(), { maximumFractionDigits: digits });
const size = (bytes: number) => (bytes >= GB ? tr('{n} ГБ', { n: number(bytes / GB, 1) }) : bytes >= MB ? tr('{n} МБ', { n: number(bytes / MB) }) : tr('меньше 1 МБ'));
const when = (at: string) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function State({ s }: { s: ServerState }) {
  const memory = s.processes.reduce((n, p) => n + p.memory, 0) * MB;
  const facts: [string, string, string?][] = [
    [tr('Очередь событий'), s.queue.waiting ? tr('ждёт {n}', { n: number(s.queue.waiting) }) : tr('пуста'), s.queue.late ? tr('отстаёт на {n} {n|минуту|минуты|минут}', { n: s.queue.late }) : undefined],
    [tr('Место на диске'), s.disk ? tr('свободно {free}', { free: size(s.disk.free) }) : tr('узнать не удалось'), s.disk ? tr('из {total}', { total: size(s.disk.total) }) : undefined],
    [tr('База данных'), size(s.database.bytes), tr('соединений {n} из {most}', { n: s.database.connections, most: s.database.most })],
    [tr('Резервная копия'), s.backup ? (s.backup.ok ? when(s.backup.at) : tr('не удалась')) : tr('ещё не делалась'), s.backup ? (s.backup.ok ? (s.backup.bytes ? size(s.backup.bytes) : undefined) : (s.backup.error ?? undefined)) : undefined],
    [tr('Процессы сервера'), s.processes.length ? number(s.processes.length) : tr('нет сведений'), s.processes.length ? tr('памяти занято {size}', { size: size(memory) }) : undefined],
  ];
  return (
    <section>
      <ul className="server-problems">
        {s.problems.length ? s.problems.map((p) => <li key={p.kind} data-bad><TriangleAlert size={18} aria-hidden="true" /> <span>{p.text}</span></li>) : <li><CircleCheck size={18} aria-hidden="true" /> <span>{tr('Всё в порядке')}</span></li>}
      </ul>
      <dl className="panel server-facts">
        {facts.map(([name, value, note]) => <div key={name}><dt>{name}</dt><dd>{value}{note && <small>{note}</small>}</dd></div>)}
      </dl>
    </section>
  );
}

/** Поломки самой программы. Разработчику нужен текст целиком: по нему он находит строку кода. */
function Crashes({ list }: { list: Crash[] }) {
  const clear = useSend(() => api.del('/health/crashes'), { refresh: ['/health/state'], done: tr('Список очищен') });
  const text = list.map((c) => [`${c.place} ×${c.times}`, c.reason, [c.source, `CRM ${c.version}`, c.at].filter(Boolean).join(', ')].join('\n')).join('\n\n');
  return (
    <section>
      <h2>{tr('Поломки программы')}</h2>
      <p className="hint">{tr('За последние {n} {n|день|дня|дней}. Скопируйте список и отправьте разработчику: по нему он найдёт причину. Паролей и содержимого баз в нём нет.', { n: CRASH_DAYS })}</p>
      <ul className="panel server-crashes">
        {list.map((c) => (
          <li key={c.id}>
            <b>{c.place}</b>
            <code>{c.reason}</code>
            <small>{[tr('{n} {n|раз|раза|раз}', { n: c.times }), when(c.at), c.person].filter(Boolean).join(' · ')}</small>
          </li>
        ))}
      </ul>
      <div className="row">
        <Copy text={text} label={tr('Скопировать список')} />
        <ConfirmButton className="btn small" disabled={clear.isPending} title={tr('Очистить список?')} text={tr('Записи о поломках сотрутся. Если поломка повторится, она появится здесь снова.')} confirm={tr('Очистить')} onConfirm={() => clear.mutate()}>{tr('Очистить')}</ConfirmButton>
      </div>
    </section>
  );
}

/** Порядок и слова сроков. Первые нужны всем, остальные под «Дополнительно». */
const terms = (): [KeepKey, string, string][] => [
  ['trash', tr('Корзина'), tr('Удалённые строки, поля и базы. Пока срок не вышел, их можно вернуть')],
  ['notices', tr('Уведомления'), tr('И прочитанные, и нет')],
  ['history', tr('История строк'), tr('Кто и что менял в карточках. Смена состояния сотрудников остаётся навсегда: по ней считают зарплату')],
  ['audit', tr('Журнал действий'), tr('Не меньше года: по нему разбираются, кто что сделал')],
  ['views', tr('Кто что открывал'), tr('Просмотры строк и открытые секреты')],
];
const more = (): [KeepKey, string, string][] => [
  ['drafts', tr('Брошенные формы запуска'), tr('Черновик задачи живёт, пока задача открыта')],
  ['copies', tr('Прежние значения полей'), tr('Сохраняются, когда поле меняет ИИ-агент: по ним работает откат')],
  ['hooks', tr('Отправленные веб-хуки'), tr('Их видно в настройках API. Столько же хранятся сообщения, которые другие сервисы прислали процессам')],
  ['events', tr('Служебные записи'), tr('Выполненные события и таймеры')],
  ['failed', tr('Неудавшиеся события и поломки'), tr('По ним разработчик ищет причину сбоя')],
];

function Term({ k, name, hint, rules, bytes, set }: { k: KeepKey; name: string; hint: string; rules: ServerRules; bytes?: number; set: (v: number | null) => void }) {
  const { min, max, unit, always } = KEEP_LIMITS[k];
  const value = rules.keep[k];
  const first = SERVER_DEFAULT.keep[k] ?? 24;
  return (
    <li>
      <div><b>{name}</b><small>{hint}{bytes && bytes >= MB ? `. ${tr('Занято {size}', { size: size(bytes) })}` : ''}</small></div>
      <div className="server-value">
        {value !== null && <><NumberField label={tr('{name}: сколько хранить', { name })} min={min} max={max} value={value} onChange={set} /> <span>{unit === 'days' ? tr('{n|день|дня|дней}', { n: value }) : tr('{n|месяц|месяца|месяцев}', { n: value })}</span></>}
        {always && <Toggle on={value === null} onChange={(on) => set(on ? null : first)}>{tr('Всегда')}</Toggle>}
      </div>
    </li>
  );
}
function Warning({ name, value, first, limits, unit, set }: { name: string; value: number | null; first: number; limits: readonly [number, number]; unit: (n: number) => string; set: (v: number | null) => void }) {
  return (
    <li>
      <Toggle on={value !== null} onChange={(on) => set(on ? first : null)}>{name}</Toggle>
      {value !== null && <div className="server-value"><NumberField label={name} min={limits[0]} max={limits[1]} value={value} onChange={set} /> <span>{unit(value)}</span></div>}
    </li>
  );
}
const Block = ({ title, about, children }: { title: string; about?: string; children: ReactNode }) => <section><h2>{title}</h2>{about && <p className="hint">{about}</p>}{children}</section>;

function Form({ view }: { view: ServerRulesView }) {
  const d = useDirectory();
  const [r, setR] = useState(view.rules);
  const keep = (p: Partial<ServerRules['keep']>) => setR({ ...r, keep: { ...r.keep, ...p } });
  const warn = (p: Partial<ServerRules['warn']>) => setR({ ...r, warn: { ...r.warn, ...p } });
  const sweep = (p: Partial<ServerRules['sweep']>) => setR({ ...r, sweep: { ...r.sweep, ...p } });
  const save = useSend(() => api.put('/settings/server', r), { refresh: ['/settings/server', '/health/state', '/bases'], done: tr('Сохранено') });
  const changed = JSON.stringify(r) !== JSON.stringify(view.rules);
  useUnsaved(changed);
  const cut = shorter(view.rules.keep, r.keep);
  const names = new Map([...terms(), ...more()].map(([k, name]) => [k, name]));
  const list = (items: [KeepKey, string, string][]) => <ul className="panel server-terms">{items.map(([k, name, hint]) => <Term key={k} k={k} name={name} hint={hint} rules={r} bytes={view.bytes[k]} set={(v) => keep({ [k]: v } as Partial<ServerRules['keep']>)} />)}</ul>;
  const w = r.warn;
  const hours = r.sweep.hours;
  return (
    <>
      <Block title={tr('Сколько хранить')} about={tr('Когда срок выйдет, запись удалится навсегда. Базы, заявки и деньги сами не удаляются.')}>{list(terms())}</Block>
      <Block title={tr('О чём предупреждать')} about={tr('Уведомление придёт сразу и повторится, пока не исправят.')}>
        <ul className="panel server-terms">
          <Warning name={tr('На диске осталось меньше')} value={w.disk} first={10} limits={WARN_LIMITS.disk} unit={() => tr('ГБ')} set={(disk) => warn({ disk })} />
          <Warning name={tr('Резервная копия не удалась или её нет дольше')} value={w.backup} first={36} limits={WARN_LIMITS.backup} unit={(n) => tr('{n|часа|часов|часов}', { n })} set={(backup) => warn({ backup })} />
          <Warning name={tr('Очередь событий отстаёт больше чем на')} value={w.late} first={15} limits={WARN_LIMITS.late} unit={(n) => tr('{n|минуту|минуты|минут}', { n })} set={(late) => warn({ late })} />
          <Warning name={tr('За сутки не удалось обработать событий')} value={w.failed} first={1} limits={WARN_LIMITS.failed} unit={() => tr('или больше')} set={(failed) => warn({ failed })} />
          <Warning name={tr('За сутки программа сломалась в стольких местах')} value={w.crash} first={1} limits={WARN_LIMITS.crash} unit={() => tr('или больше')} set={(crash) => warn({ crash })} />
        </ul>
        <div className="input-field"><span>{tr('Кому сообщать')}</span><Picker label={tr('Кому сообщать')} multiple placeholder={tr('Администраторам')} value={w.roles} options={d.roles.map((x) => ({ value: x.id, label: x.name }))} onChange={(roles) => warn({ roles })} /></div>
        <label className="row"><span>{tr('Напоминать через')}</span><NumberField label={tr('Напоминать через')} min={WARN_LIMITS.repeat[0]} max={WARN_LIMITS.repeat[1]} value={w.repeat} onChange={(repeat) => warn({ repeat })} /><span>{tr('{n|час|часа|часов}', { n: w.repeat })}</span></label>
      </Block>
      <details className="server-more">
        <summary>{tr('Дополнительно')}</summary>
        {list(more())}
        <Block title={tr('Когда убирать старое')}>
          <Radios label={tr('Когда убирать старое')} value={hours ? 'hours' : 'any'} onChange={(v) => sweep({ hours: v === 'any' ? null : { from: '01:00', to: '06:00' } })}
            options={[{ value: 'any', label: tr('В любое время'), hint: tr('Понемногу, чтобы никому не мешать') }, { value: 'hours', label: tr('Только в эти часы'), hint: tr('По времени компании, можно через полночь') }]}
            extra={hours ? { hours: <div className="row"><input type="time" className="input" aria-label={tr('Начало уборки')} value={hours.from} onChange={(e) => e.target.value && sweep({ hours: { ...hours, from: e.target.value } })} /><span>–</span><input type="time" className="input" aria-label={tr('Конец уборки')} value={hours.to} onChange={(e) => e.target.value && sweep({ hours: { ...hours, to: e.target.value } })} /></div> } : {}} />
          <label className="row"><span>{tr('Сколько записей удалять за раз')}</span><NumberField label={tr('Сколько записей удалять за раз')} min={PORTION_LIMITS[0]} max={PORTION_LIMITS[1]} value={r.sweep.portion} onChange={(portion) => sweep({ portion })} /></label>
        </Block>
      </details>
      {save.error && <p className="form-error" role="alert">{save.error.message}</p>}
      <div className="row">
        {cut.length ? <ConfirmButton className="btn primary" disabled={save.isPending} title={tr('Удалить старые записи?')} text={tr('Срок стал короче: {list}. Всё, что старше, удалится навсегда, вернуть будет нельзя.', { list: cut.map((k) => names.get(k)!.toLowerCase()).join(', ') })} confirm={tr('Сохранить и удалить')} onConfirm={() => save.mutate()}>{tr('Сохранить')}</ConfirmButton>
          : <button type="button" className="btn primary" disabled={!changed || save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button>}
      </div>
    </>
  );
}

export default function ServerPage() {
  const state = useGet<ServerState>('/health/state');
  const rules = useGet<ServerRulesView>('/settings/server');
  const error = state.error ?? rules.error;
  if (error && !(state.data && rules.data)) return <p className="hint">{error.message}</p>;
  if (!state.data || !rules.data) return <Loading />;
  return <div className="settings-parts server-page"><State s={state.data} />{state.data.crashes.length > 0 && <Crashes list={state.data.crashes} />}<Form key={JSON.stringify(rules.data.rules)} view={rules.data} /></div>;
}
