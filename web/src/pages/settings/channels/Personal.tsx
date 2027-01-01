// Список «Личное» у номера: с кем переписку CRM не берёт. Выбирают из контактов телефона или вписывают номер.
import { useEffect, useState, type FormEvent } from 'react';
import { dateText, tr } from '@crm/shared/i18n';
import type { AddedPersonal, AddPersonal, PersonalChat, PhoneContact } from '@crm/shared/messengers';
import { api, useGet, useSend } from '../../../app/api';
import { Dialog, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Forget } from '../../talk/Forget';

/** Одна буква подошла бы половине телефонной книги. */
const LETTERS = 2;
export function PersonalDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const url = `/messengers/${id}`;
  const list = useGet<PersonalChat[]>(`${url}/personal`);
  const [text, setText] = useState('');
  const [find, setFind] = useState('');
  useEffect(() => { const timer = setTimeout(() => setFind(text.trim()), 250); return () => clearTimeout(timer); }, [text]);
  const found = useGet<PhoneContact[]>(find.length >= LETTERS ? `${url}/contacts?q=${encodeURIComponent(find)}` : null);
  const [phone, setPhone] = useState('');
  /** С этим человеком уже переписывались здесь: сначала спросим, что делать с перепиской. */
  const [asking, setAsking] = useState<{ name: string; what: AddPersonal } | null>(null);
  const add = useSend(async (x: AddPersonal) => ({ x, r: await api.post<AddedPersonal>(`${url}/personal`, x) }), {
    refresh: ['/messengers', '/inbox'],
    onDone: ({ x, r }) => {
      // Вписали номер человека, переписка с которым уже есть: об этом знает только сервер.
      if (r.known) return setAsking({ name: r.known.map((c) => c.name || c.phone).join(', '), what: x });
      say(tr('Больше не берём'));
      setPhone('');
      setAsking(null);
    },
  });
  const back = useSend((skip: string) => api.del(`${url}/personal/${skip}`), { refresh: ['/messengers'], done: tr('Новые сообщения снова попадут во «Входящие»') });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Личное: {name}', { name })} about={tr('Переписку с этими людьми CRM не берёт: она остаётся только в телефоне.')}>
      <div className="mail channel-personal">
        <label className="input-field"><span>{tr('Найти в контактах телефона')}</span><input className="input" type="search" placeholder={tr('Имя или номер')} value={text} onChange={(e) => setText(e.target.value)} /></label>
        {find.length >= LETTERS && (found.error ? <p className="form-error">{found.error.message}</p> : !found.data ? <Loading /> : found.data.length ? (
          <ul className="panel mail-list">
            {found.data.map((c) => (
              <li key={c.id}>
                <span><b>{c.name || c.phone}</b><small>{[c.name && c.phone, c.inbox && tr('есть во «Входящих»')].filter(Boolean).join(', ')}</small></span>
                {c.personal ? <small>{tr('уже в списке')}</small> : <button type="button" className="btn small" disabled={add.isPending} onClick={() => add.mutate({ contacts: [c.id] })}>{tr('Не брать')}</button>}
              </li>
            ))}
          </ul>
        ) : <p className="hint">{tr('Ничего не нашлось. Контакты появляются через несколько минут после подключения, а номер можно вписать ниже.')}</p>)}
        <form data-kept className="channel-line" onSubmit={(e: FormEvent) => { e.preventDefault(); if (phone.trim() && !add.isPending) add.mutate({ phones: [phone.trim()] }); }}>
          <label className="input-field"><span>{tr('Или впишите номер')}</span><input className="input" type="tel" autoComplete="off" placeholder="+1 202 555 0123" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          <button type="submit" className="btn" disabled={!phone.trim() || add.isPending}>{tr('Добавить')}</button>
        </form>
        <p className="hint">{tr('WhatsApp не всегда называет номер собеседника. Тогда чат появится, и его можно убрать кнопкой в самом диалоге.')}</p>
        {add.error?.fields.phones && <p className="form-error" role="alert">{add.error.fields.phones}</p>}
        <section>
          <h3>{tr('В списке')}</h3>
          {list.error ? <p className="form-error">{list.error.message}</p> : !list.data ? <Loading /> : list.data.length ? (
            <ul className="panel mail-list">
              {list.data.map((c) => (
                <li key={c.id}>
                  <span><b>{c.name || c.phone}</b><small>{[c.name && c.phone, dateText(c.at, { day: 'numeric', month: 'long', year: 'numeric' }), c.by].filter(Boolean).join(', ')}</small></span>
                  <button type="button" className="btn small" disabled={back.isPending} onClick={() => back.mutate(c.id)}>{tr('Снова брать')}</button>
                </li>
              ))}
            </ul>
          ) : <p className="hint">{tr('Пока никого. Сюда попадают и те, кого убрали кнопкой в самом диалоге.')}</p>}
        </section>
      </div>
      {asking && <Forget name={asking.name} busy={add.isPending} onYes={(wipe) => add.mutate({ ...asking.what, wipe })} onClose={() => setAsking(null)} />}
    </Dialog>
  );
}
