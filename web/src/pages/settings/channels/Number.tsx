// Номер, подключённый через мост: своё состояние, свои правила и выход с просьбой проверить телефон.
import { TriangleAlert } from 'lucide-react';
import { dateText, tr } from '@crm/shared/i18n';
import { NUMBER_FIELDS, NUMBER_STATES, type NumberView } from '@crm/shared/messengers';
import type { BridgeView } from '@crm/shared/upgrade/bridges';
import { PROJECT } from '@crm/shared/project';
import type { AccountView } from '@crm/shared/talk';
import { api, ApiFail, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { ConfirmButton, Dialog } from '../../../ui/kit';
import { Account, PAGE, type Kind, type State } from './Account';
import { Update, useAskBridge, useLook } from './Program';

const COLORS: Record<NumberView['state'], string> = { new: 'slate', on: 'green', wait: 'orange', out: 'red', limited: 'red', failed: 'red', down: 'red', shut: 'slate' };
export const numberState = (n: NumberView, a: AccountView): State => (a.paused && n.state === 'on' ? { color: 'orange', text: tr('Отправка остановлена') } : { color: COLORS[n.state], text: tr(NUMBER_STATES[n.state]) });
/** Войти заново поможет только там, где связь сама не вернётся. */
const ENTERS: NumberView['state'][] = ['new', 'out', 'limited', 'failed'];

/** WhatsApp больше не принимает эту версию программы: вход заново ничего не даст, поможет только новая. */
function Renew({ b }: { b: BridgeView | undefined }) {
  const ask = useAskBridge(b?.net ?? '');
  const look = useLook();
  return b?.next && b.state !== 'off' ? <Update b={b} busy={!!b.job || ask.isPending} onYes={ask.mutate} /> : <button type="button" className="btn" disabled={look.isPending || !!b?.job} onClick={() => look.mutate()}>{look.isPending ? tr('Проверяем…') : tr('Проверить новые версии')}</button>;
}
/** Чем закончился выход. clean: номер вышел и у самого сервиса. */
export interface Left { name: string; clean: boolean; text: string }
/** b: программа, через которую работает этот номер. */
export function NumberCard({ a, c, n, b, onEdit, onEnter, onPersonal, onLeft }: { a: AccountView; c: Kind; n: NumberView; b?: BridgeView; onEdit: () => void; onEnter: () => void; onPersonal: () => void; onLeft: (x: Left | null) => void }) {
  const d = useDirectory();
  const off = useSend(async (): Promise<Left | null> => {
    // Номер ни разу не входил: в телефоне проверять нечего.
    const out = n.phone ? await api.post<{ clean: boolean; text: string }>(`/messengers/${n.id}/logout`).catch((e: unknown) => {
      // Мост не ответил: подключение всё равно убираем, а из списка устройств его уберёт человек.
      if (!(e instanceof ApiFail) || e.status === 0 || e.status === 403) throw e;
      return { clean: false, text: e.message };
    }) : null;
    await api.del(`/channels/accounts/${n.id}`);
    return out && { name: a.name, ...out };
  }, { refresh: [...PAGE, '/inbox'], done: n.phone ? undefined : tr('Подключение отключено'), onDone: onLeft });
  const more = [
    { name: tr('Отметка «прочитано»'), text: a.reads === 'open' ? tr('Клиент видит её, когда открыли диалог') : tr('Клиент видит её, когда ему ответили') },
    { name: tr(NUMBER_FIELDS.vanish.name), text: tr(NUMBER_FIELDS.vanish.options[n.rules.vanish]) },
    { name: tr(NUMBER_FIELDS.calls.name), text: tr(NUMBER_FIELDS.calls.options[n.rules.calls]) },
    { name: tr('Личное'), text: n.personal ? tr('Не берём {n} {n|чат|чата|чатов}', { n: n.personal }) : tr('Список пуст') },
    ...(n.agreed ? [{ name: tr('Риск принят'), text: [d.user(n.agreed.by)?.name, dateText(n.agreed.at, { day: 'numeric', month: 'long', year: 'numeric' })].filter(Boolean).join(', ') }] : []),
  ];
  const text = n.outdated && b && !b.next ? tr('Программа моста устарела, и WhatsApp её больше не принимает. Проверенной новой версии пока нет. Как только она появится, придёт уведомление, а до тех пор отвечайте с телефона') : n.why ?? (n.state === 'on' || n.state === 'new' ? null : a.error);
  return (
    <Account a={a} c={c} onEdit={onEdit} state={numberState(n, a)} phone={n.phone} more={more}
      why={text ? n.state === 'on' || n.state === 'wait' || n.state === 'shut' ? <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{text}</span></p> : <p className="form-error" role="alert">{text}</p> : null}
      first={n.outdated ? <Renew b={b} /> : ENTERS.includes(n.state) && <button type="button" className={n.state === 'limited' ? 'btn' : 'btn primary'} onClick={onEnter}>{n.state === 'new' ? tr('Подключить') : tr('Войти заново')}</button>}
      last={<>
        <button type="button" className="btn" onClick={onPersonal}>{tr('Личное')}</button>
        <ConfirmButton disabled={off.isPending} title={tr('Отключить «{name}»?', { name: a.name })} text={n.phone ? tr('CRM выйдет из этого номера: сообщения перестанут приходить и уходить. Переписка останется, на телефоне всё будет работать как раньше. После этого проверьте в телефоне «Связанные устройства».') : tr('Сообщения перестанут приходить и уходить. Переписка останется.')} confirm={tr('Отключить')} onConfirm={() => off.mutate()}>{off.isPending ? tr('Отключаем…') : tr('Отключить')}</ConfirmButton>
      </>} />
  );
}

/** Ответу «вышли» до конца не верим: мост говорит так, даже если сервис не ответил. Последнее слово за телефоном. */
export function LeftDialog({ left, onClose }: { left: Left; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('{name}: номер отключён, проверьте телефон', { name: left.name })}>
      {!left.clean && <p className="mail-warn" role="alert"><TriangleAlert size={16} /><span>{left.text}</span></p>}
      <ol className="channel-steps">
        <li><h3>{tr('Откройте «Связанные устройства»')}</h3><p>{tr('Они в WhatsApp на телефоне с этим номером: на Android под тремя точками, на iPhone в «Настройках».')}</p></li>
        <li><h3>{tr('Найдите «{name}»', { name: PROJECT })}</h3><p>{tr('Если она ещё в списке, нажмите на неё и выберите «Выйти». Нет в списке: всё закончено.')}</p></li>
      </ol>
      <div className="dialog-actions"><button type="button" className="btn primary" onClick={onClose}>{tr('Проверили')}</button></div>
    </Dialog>
  );
}
