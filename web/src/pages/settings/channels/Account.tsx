// Карточка подключения: работает ли оно, кому открыто, как через него пишут и что с ним можно сделать.
import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import type { AccountView, ChannelsPage } from '@crm/shared/talk';
import { api, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Brand } from '../../../ui/Brand';
import { ConfirmButton, Pill } from '../../../ui/kit';

export const PAGE = ['/channels', '/inbox/channels', '/messengers', '/bridges'];
export type Kind = ChannelsPage['channels'][number];
export interface State { color: string; text: string }
export const titleOf = (c: Kind) => (c.note ? tr('{name}, {note}', { name: c.name, note: c.note }) : c.name);
export const lacks = (a: AccountView, c: Kind) => c.fields.some((f) => f.secret && f.required && !a.secrets.includes(f.id));
export const keyOf = (a: AccountView): string => a.id ?? `${a.channel}:${a.account}`;
export const stateOf = (a: AccountView, c: Kind): State => a.paused ? { color: 'orange', text: tr('Отправка остановлена') } : lacks(a, c) ? { color: 'orange', text: tr('Нужен ключ') } : a.status === 'error' ? { color: 'red', text: tr('Не работает⟨подключение⟩') } : a.status === 'ok' ? { color: 'green', text: tr('Работает') } : { color: 'slate', text: tr('Не проверено') };

/** Всё после onEdit нужно номеру через мост: состояние у него своё, а кнопок и сведений больше. */
export function Account({ a, c, busy, onCheck, onEdit, state = stateOf(a, c), why, phone, first, last, more = [] }: {
  a: AccountView; c: Kind; busy?: boolean; onCheck?: () => void; onEdit: () => void;
  state?: State; why?: ReactNode; phone?: string; first?: ReactNode; last?: ReactNode; more?: { name: string; text: ReactNode }[];
}) {
  const d = useDirectory();
  const turn = useSend((on: boolean) => api.post(`/channels/accounts/${a.id}/${on ? 'resume' : 'pause'}`), { refresh: PAGE });
  const open = [...a.roleIds.map((id) => d.role(id)?.name), ...a.teamIds.map((id) => d.team(id)?.name)].filter(Boolean).join(', ');
  return (
    <li className="mail-box" id={`account-${keyOf(a)}`}>
      <div className="mail-box-top">
        <div className="channel-name"><Brand channel={c.id} icon={c.icon} size={26} /><div><b>{a.name}</b><small>{titleOf(c)}</small></div></div>
        <Pill color={state.color}>{state.text}</Pill>
      </div>
      {why}
      <dl className="mail-facts">
        {phone && <div><dt>{tr('Номер')}</dt><dd>{phone}</dd></div>}
        {a.facts.filter((f) => !(phone && f.name === tr('Номер')) && !more.some((x) => x.name === f.name)).map((f) => <div key={f.name}><dt>{f.name}</dt><dd data-tone={f.tone}>{f.text}</dd></div>)}
        <div><dt>{tr('Кому открыто')}</dt><dd>{open || tr('Всем, у кого есть «Входящие»')}</dd></div>
        {c.oneByOne && <div><dt>{tr('Писать первыми')}</dt><dd>{a.first ? tr('Можно, до {n} новых людей за сутки', { n: a.firstDaily }) : tr('Нельзя, только отвечать')}</dd></div>}
        {c.oneByOne && <div><dt>{tr('Процессы и ИИ')}</dt><dd>{a.robots ? tr('Отвечают тем, кто писал за последние сутки') : tr('Сюда не пишут')}</dd></div>}
        {more.map((x) => <div key={x.name}><dt>{x.name}</dt><dd>{x.text}</dd></div>)}
        {a.waiting > 0 && <div><dt>{tr('Ждут отправки')}</dt><dd>{tr('{n} {n|сообщение|сообщения|сообщений}', { n: a.waiting })}</dd></div>}
      </dl>
      {a.error && !a.paused && why === undefined && <p className="form-error" role="alert">{a.error}</p>}
      {a.paused && <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{tr('{why}. Сообщения клиентов приходят, а ответы ждут.', { why: a.paused })}</span></p>}
      <div className="row wrap">
        {first}
        {c.checks && onCheck && <button type="button" className="btn" disabled={busy || lacks(a, c)} onClick={onCheck}>{busy ? tr('Проверяем…') : tr('Проверить')}</button>}
        <button type="button" className="btn" onClick={onEdit}>{lacks(a, c) ? tr('Вписать ключ') : tr('Изменить')}</button>
        {a.id && (a.paused
          ? <ConfirmButton calm title={tr('Включить отправку через «{name}»?', { name: a.name })} text={a.waiting ? tr('Сразу уйдёт то, что ждало: {n} {n|сообщение|сообщения|сообщений}. Убедитесь, что это не рассылка.', { n: a.waiting }) : tr('Убедитесь, что причина остановки устранена.')} confirm={tr('Включить')} onConfirm={() => turn.mutate(true)}>{tr('Включить отправку')}</ConfirmButton>
          : <button type="button" className="btn" disabled={turn.isPending} onClick={() => turn.mutate(false)}>{tr('Остановить отправку')}</button>)}
        {last}
      </div>
    </li>
  );
}
