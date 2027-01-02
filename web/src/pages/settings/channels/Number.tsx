// Номер, подключённый через мост: своё состояние, свои правила и выход с просьбой проверить телефон.
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { dateText, tr } from '@crm/shared/i18n';
import { NUMBER_FIELDS, numberFields, type NumberView } from '@crm/shared/messengers';
import type { BridgeView } from '@crm/shared/upgrade/bridges';
import { PROJECT } from '@crm/shared/project';
import type { AccountView } from '@crm/shared/talk';
import { api, ApiFail, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { ConfirmButton, Dialog } from '../../../ui/kit';
import { missedText, PullDialog, useChecked, usePulls } from '../../talk/Pull';
import { Account, PAGE, type Kind, type State } from './Account';
import { accountName, netWords, restOf, stateName } from './nets';
import { Update, useAskBridge, useLook } from './Program';

const COLORS: Record<NumberView['state'], string> = { new: 'slate', on: 'green', wait: 'orange', out: 'red', limited: 'red', failed: 'red', down: 'red', shut: 'slate' };
export const numberState = (n: NumberView, a: AccountView): State => (a.paused && n.state === 'on' ? { color: 'orange', text: tr('Отправка остановлена') } : { color: COLORS[n.state], text: stateName(n) });
/** Войти заново поможет только там, где связь сама не вернётся. */
const ENTERS: NumberView['state'][] = ['new', 'out', 'limited', 'failed'];

/** Сервис больше не принимает эту версию программы: вход заново ничего не даст, поможет только новая. */
function Renew({ b }: { b: BridgeView | undefined }) {
  const ask = useAskBridge(b?.net ?? '');
  const look = useLook();
  return b?.next && b.state !== 'off' ? <Update b={b} busy={!!b.job || ask.isPending} onYes={ask.mutate} /> : <button type="button" className="btn" disabled={look.isPending || !!b?.job} onClick={() => look.mutate()}>{look.isPending ? tr('Проверяем…') : tr('Проверить новые версии')}</button>;
}
/** Первое сообщение нового человека осталось в «Запросах». Без этого сигнала о нём не узнал бы никто: диалога в CRM нет. */
function Missed({ id, text, onPull }: { id: string; text: string; onPull?: () => void }) {
  const checked = useChecked();
  return (
    <div className="channel-missed" role="alert">
      <TriangleAlert size={18} aria-hidden="true" />
      <div>
        <p>{text}</p>
        <div className="row wrap">
          {onPull && <button type="button" className="btn primary" onClick={onPull}>{tr('Забрать переписку')}</button>}
          <button type="button" className="btn" disabled={checked.isPending} onClick={() => checked.mutate(id)}>{tr('Посмотрели на телефоне')}</button>
        </div>
      </div>
    </div>
  );
}
/** Чем закончился выход. clean: номер вышел и у самого сервиса. */
export interface Left { name: string; channel: string; clean: boolean; text: string }
/** b: программа, через которую работает этот номер. */
export function NumberCard({ a, c, n, b, onEdit, onEnter, onPersonal, onLeft }: { a: AccountView; c: Kind; n: NumberView; b?: BridgeView; onEdit: () => void; onEnter: () => void; onPersonal: () => void; onLeft: (x: Left | null) => void }) {
  const d = useDirectory();
  const words = netWords(n.channel);
  const entered = accountName(n) !== '';
  const enters = (words.enters ?? ENTERS).includes(n.state);
  const rest = enters ? restOf(n) : null;
  const pulls = usePulls();
  const [pulling, setPulling] = useState(false);
  const pull = n.state === 'on' && pulls.some((x) => x.id === n.id) ? () => setPulling(true) : undefined;
  const off = useSend(async (): Promise<Left | null> => {
    // Номер ни разу не входил: в телефоне проверять нечего.
    const out = entered ? await api.post<{ clean: boolean; text: string }>(`/messengers/${n.id}/logout`).catch((e: unknown) => {
      // Мост не ответил: подключение всё равно убираем, а из списка устройств его уберёт человек.
      if (!(e instanceof ApiFail) || e.status === 0 || e.status === 403) throw e;
      return { clean: false, text: e.message };
    }) : null;
    await api.del(`/channels/accounts/${n.id}`);
    return out && { name: a.name, channel: n.channel, ...out };
  }, { refresh: [...PAGE, '/inbox'], done: entered ? undefined : tr('Подключение отключено'), onDone: onLeft });
  const more = [
    { name: tr('Отметка «прочитано»'), text: a.reads === 'open' ? tr('Клиент видит её, когда открыли диалог') : tr('Клиент видит её, когда ему ответили') },
    ...(n.net ? numberFields(n.net) : []).map((id) => ({ name: tr(NUMBER_FIELDS[id].name), text: tr((NUMBER_FIELDS[id].options as Record<string, string>)[n.rules[id]]) })),
    ...(words.daily && entered ? [{ name: tr('«Запросы»'), text: words.daily }] : []),
    { name: tr('Личное'), text: n.personal ? tr('Не берём {n} {n|чат|чата|чатов}', { n: n.personal }) : tr('Список пуст') },
    ...(n.agreed ? [{ name: tr('Риск принят'), text: [d.user(n.agreed.by)?.name, dateText(n.agreed.at, { day: 'numeric', month: 'long', year: 'numeric' })].filter(Boolean).join(', ') }] : []),
  ];
  const text = n.outdated && b && !b.next ? words.outdated : n.why ?? (n.state === 'on' || n.state === 'new' ? null : a.error);
  return (
    <Account a={a} c={c} onEdit={onEdit} state={numberState(n, a)} phone={n.nick || n.name ? '' : n.phone} cold={n.cold} idle={enters || n.state === 'shut'} more={more}
      why={n.missed && (n.state === 'on' || !text) ? <Missed id={n.id} text={text ?? missedText(n)} onPull={pull} /> : <>
        {text && (n.state === 'on' || n.state === 'wait' || n.state === 'shut' ? <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{text}</span></p> : <p className="form-error" role="alert">{text}</p>)}
        {rest && <p className="mail-note">{tr('Вход откроется {time}. Раньше CRM не пробует: {name} может принять это за взлом.', { time: rest, name: words.name })}</p>}
      </>}
      first={n.outdated ? <Renew b={b} /> : enters && <button type="button" className={n.state === 'limited' || rest ? 'btn' : 'btn primary'} onClick={onEnter}>{n.state === 'new' ? tr('Подключить') : tr('Войти заново')}</button>}
      last={<>
        {pull && !n.missed && <button type="button" className="btn" onClick={pull}>{tr('Забрать переписку')}</button>}
        <button type="button" className="btn" onClick={onPersonal}>{tr('Личное')}</button>
        <ConfirmButton disabled={off.isPending} title={tr('Отключить «{name}»?', { name: a.name })} text={entered ? words.offText : tr('Сообщения перестанут приходить и уходить. Переписка останется.')} confirm={tr('Отключить')} onConfirm={() => off.mutate()}>{off.isPending ? tr('Отключаем…') : tr('Отключить')}</ConfirmButton>
        {pulling && <PullDialog places={pulls.filter((x) => x.id === n.id)} id={n.id} onClose={() => setPulling(false)} />}
      </>} />
  );
}

/** Ответу «вышли» до конца не верим: мост говорит так, даже если сервис не ответил. Последнее слово за телефоном. */
export function LeftDialog({ left, onClose }: { left: Left; onClose: () => void }) {
  const { devices, device = PROJECT, leave, leftTitle } = netWords(left.channel);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={leftTitle(left.name)}>
      {!left.clean && <p className="mail-warn" role="alert"><TriangleAlert size={16} /><span>{left.text}</span></p>}
      <ol className="channel-steps">
        <li><h3>{devices.title}</h3><p>{devices.text}</p></li>
        <li><h3>{tr('Найдите «{name}»', { name: device })}</h3><p>{leave}</p></li>
      </ol>
      <div className="dialog-actions"><button type="button" className="btn primary" onClick={onClose}>{tr('Проверили')}</button></div>
    </Dialog>
  );
}
