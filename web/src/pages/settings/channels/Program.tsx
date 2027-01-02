// Программа моста: чужая, стоит отдельно и держит связь с мессенджером. Версия, лицензия, ход работы службы, обновить и вернуть.
import '../system/system.css';
import { Check, ExternalLink, TriangleAlert } from 'lucide-react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { AGREEMENTS } from '@crm/shared/messengers';
import { BRIDGE_JOB_STAGES, BRIDGE_STAGES, type BridgeDo, type BridgesPage, type BridgeView } from '@crm/shared/upgrade/bridges';
import { api, useGet, useSend } from '../../../app/api';
import { Brand } from '../../../ui/Brand';
import { ConfirmButton, Pill } from '../../../ui/kit';
import { slug } from '../../help/pages';
import { day, size, when } from '../system/words';
import { PAGE, type State } from './Account';
import { KeysLine } from './Keys';
import { netWords } from './nets';

/** Пока служба работает, спрашиваем сами: живое обновление могло потеряться вместе со связью. */
export const useBridges = () => useGet<BridgesPage>('/bridges', { refetchInterval: (q) => (q.state.data?.bridges.some((b) => b.job) ? 3000 : false) });
export const useAskBridge = (net: string) => useSend((x: { do: BridgeDo; version?: string }) => api.post(`/bridges/${net}/ask`, x), { refresh: PAGE });
export const useLook = () => useSend(() => api.post('/bridges/look'), { refresh: ['/bridges'] });

/** Что служба уже сделала и что осталось. */
export function Going({ job }: { job: NonNullable<BridgeView['job']> }) {
  const loads = job.do === 'install' || job.do === 'update';
  const steps = [...(loads ? ['loading' as const] : []), ...BRIDGE_JOB_STAGES[job.do]];
  // Просьба ждёт службу: скачанное уже скачано, а дальше её очередь.
  const at = job.stage === 'waits' ? Number(loads) : steps.findIndex((s) => s === job.stage);
  return (
    <div className="channel-job sys-going" aria-live="polite">
      <p>{job.text}</p>
      <ol>{steps.map((s, i) => <li key={s} data-state={i < at ? 'done' : i === at ? 'now' : undefined}><i aria-hidden="true">{i < at ? <Check size={14} /> : i === at ? <span className="spinner" /> : i + 1}</i><span>{s === 'loading' ? tr('Скачать программу у её авторов') : BRIDGE_STAGES[s]}</span></li>)}</ol>
    </div>
  );
}
/** Программа не поставилась или не работает: таблица в справке говорит, что проверить. */
export const HelpOn = ({ channel }: { channel: string }) => <Link className="link" href={`/help/${netWords(channel).help}?at=${encodeURIComponent(slug(tr('Если не работает')))}`}>{tr('Что проверить')}</Link>;
/** Рядом уже работает другой мост: сколько памяти свободно, стоит посмотреть до установки. */
export const Room = ({ b }: { b: BridgeView }) => b.version === null && b.room && !b.job ? (b.room.free < b.room.most
  ? <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{tr('На сервере свободно {free} МБ памяти. Обычно программе хватает {usual} МБ, но занять она может до {most}. Если памяти не хватит, медленнее станет вся CRM.', b.room)}</span></p>
  : <p className="hint">{tr('На сервере свободно {free} МБ памяти. Программе обычно хватает {usual} МБ, а больше {most} ей не дадут.', b.room)}</p>) : null;
/** Чья это программа. Лицензию и исходники именно этой версии просит показать сама лицензия. */
export function About({ b }: { b: BridgeView }) {
  const p = b.program;
  const links = [{ name: tr('Лицензия {name}', { name: p.license }), url: p.licenseUrl }, { name: p.version ? tr('Исходный код версии {version}', { version: p.version }) : tr('Исходный код'), url: p.source ?? p.home }];
  return (
    <div className="channel-about">
      <p>{tr(AGREEMENTS[b.channel].program, { name: p.name })}</p>
      <p>{links.map((x) => <a key={x.url} className="link" href={x.url} target="_blank" rel="noreferrer">{x.name} <ExternalLink size={13} /></a>)}</p>
    </div>
  );
}

const stateOf = (b: BridgeView): State => ({
  none: { color: 'slate', text: tr('Не поставлена') }, busy: { color: 'orange', text: tr('Идёт работа') }, on: { color: 'green', text: tr('Работает') }, off: { color: 'slate', text: tr('Выключена') }, down: { color: 'red', text: tr('Не работает⟨подключение⟩') },
}[b.state]);

/** Обновить: одна и та же кнопка на карточке программы и у номера, который без этого не заработает. */
export function Update({ b, busy, onYes }: { b: BridgeView; busy: boolean; onYes: (x: { do: BridgeDo; version: string }) => void }) {
  return b.next && <ConfirmButton calm className="btn primary" disabled={busy} title={tr('Обновить программу моста до версии {version}?', { version: b.next.version })} text={tr('Связь прервётся на пару минут, остальная CRM работает. Сообщения, которые придут за это время, появятся после запуска. Если новая версия не заработает, вернётся прежняя.')} confirm={tr('Обновить⟨до новой версии⟩')} onConfirm={() => onYes({ do: 'update', version: b.next!.version })}>{tr('Обновить⟨до новой версии⟩')}</ConfirmButton>;
}
/** off: мостам здесь нельзя работать. Тогда программу можно только убрать: остальное ответило бы отказом. onConnect: номера ещё нет, и главное здесь подключить его, а не перезапускать программу. */
export function Program({ b, icon = 'box', list, off, onConnect }: { b: BridgeView; icon?: string; list: BridgesPage['list']; off: BridgesPage['off']; onConnect?: () => void }) {
  const ask = useAskBridge(b.net);
  const look = useLook();
  const words = netWords(b.channel);
  const closed = off?.text;
  const state: State = off?.id === 'closed' && b.version ? { color: 'slate', text: tr('Закрыто на этом сервере') } : stateOf(b);
  const next = closed ? null : b.next;
  const busy = !!b.job || ask.isPending;
  const waits = b.state === 'on' && !closed ? onConnect : undefined;
  const will = (x: BridgeDo, version?: string) => () => ask.mutate({ do: x, ...(version ? { version } : {}) });
  return (
    <li className="mail-box" id={`program-${b.net}`}>
      <div className="mail-box-top">
        <div className="channel-name"><Brand channel={b.channel} icon={icon} size={26} /><div><b>{b.program.name}</b>{b.version && <small>{[tr('версия {version}', { version: b.version }), b.memory !== null && tr('память {n} МБ', { n: b.memory })].filter(Boolean).join(', ')}</small>}</div></div>
        <Pill color={state.color}>{state.text}</Pill>
      </div>
      {b.job && <Going job={b.job} />}
      {closed && <p className="mail-note">{b.numbers > 0 ? `${closed.replace(/\.$/, '')}. ${words.offFirst}` : closed}</p>}
      {b.error && !b.job && !closed && <p className="form-error" role="alert">{b.failed ? tr(b.failed.do === 'back' ? 'Вернуть версию {version} не вышло {at}. {why}' : 'Обновить до {version} не вышло {at}. {why}', { version: b.failed.version, at: when(b.failed.at), why: b.error }) : b.error}</p>}
      {b.error && !b.job && !closed && <HelpOn channel={b.channel} />}
      {b.stopped && <p className="mail-warn" role="alert"><TriangleAlert size={16} /><span>{tr('Эту версию больше не ставят. {why}', { why: b.stopped })}</span></p>}
      {b.version && next && !b.job && (
        <div className={next.urgent ? 'mail-warn' : 'mail-note'} role={next.urgent ? 'alert' : undefined}>
          {next.urgent && <TriangleAlert size={16} />}
          <div><b>{next.urgent ? tr('Срочно обновите до версии {version}', { version: next.version }) : tr('Есть проверенная версия {version}', { version: next.version })}</b><p>{[next.why, `${day(next.date)}, ${size(next.bytes)}.`, b.state === 'off' && words.onFirst].filter(Boolean).join(' ')}</p></div>
        </div>
      )}
      {waits && <p>{words.ready}</p>}
      {!closed && <KeysLine b={b} busy={busy} />}
      {!closed && <Room b={b} />}
      <About b={b} />
      <div className="row wrap">
        {waits && <button type="button" className="btn primary" disabled={busy} onClick={waits}>{words.add}</button>}
        {b.version && next && b.state !== 'off' && <Update b={b} busy={busy} onYes={ask.mutate} />}
        {!b.version && next && !b.job && <button type="button" className="btn primary" disabled={busy} onClick={will('install', next.version)}>{tr('Поставить⟨программу⟩')}</button>}
        {b.state === 'off' && !closed && <button type="button" className="btn primary" disabled={busy} onClick={will('start')}>{tr('Включить')}</button>}
        {b.version && !closed && (b.state === 'on' || b.state === 'down') && <button type="button" className={b.state === 'down' && !next ? 'btn primary' : 'btn'} disabled={busy || !!b.rest} onClick={will('restart')}>{tr('Перезапустить')}</button>}
        {b.previous && !closed && b.state !== 'off' && <ConfirmButton calm disabled={busy} title={tr('Вернуть версию {version}?', { version: b.previous })} text={words.kept} confirm={tr('Вернуть')} onConfirm={will('back')}>{tr('Вернуть версию {version}', { version: b.previous })}</ConfirmButton>}
        {b.version && !closed && b.state !== 'off' && b.numbers > 0 && <ConfirmButton disabled={busy} title={tr('Остановить программу моста?')} text={words.stops(b.numbers)} confirm={tr('Остановить')} onConfirm={will('stop')}>{tr('Остановить')}</ConfirmButton>}
        {b.version && b.numbers === 0 && (!off || off.id === 'closed' || off.id === 'password') && <ConfirmButton disabled={busy} title={tr('Убрать программу моста с сервера?')} text={words.unused} confirm={tr('Убрать')} onConfirm={will('remove')}>{tr('Убрать программу')}</ConfirmButton>}
      </div>
      {b.rest && !closed && <p className="hint">{tr('Перезапустить программу можно с {time}: каждый запуск это новые запросы к сервису, а частые он не прощает.', { time: when(b.rest) })}</p>}
      {b.version && !b.job && !closed && (
        <p className="hint" role="status">
          {list.error ? list.error.replace(/[.\s]*$/, '.') : !list.checkedAt ? tr('О новых версиях ещё не спрашивали.') : next ? tr('Последний раз смотрели {at}.', { at: when(list.checkedAt) }) : tr('Новых проверенных версий нет. Последний раз смотрели {at}.', { at: when(list.checkedAt) })} <button type="button" className="link" disabled={look.isPending} onClick={() => look.mutate()}>{look.isPending ? tr('Проверяем…') : tr('Проверить сейчас')}</button>
        </p>
      )}
    </li>
  );
}
