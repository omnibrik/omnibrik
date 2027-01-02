// Список «Личное» у номера: с кем переписку CRM не берёт. Выбирают из контактов телефона или вписывают телефон, а там, где людей знают по имени, и @имя. Instagram телефонов и контактов не даёт: остаётся @имя.
import { useEffect, useState, type FormEvent } from 'react';
import { dateText, tr } from '@crm/shared/i18n';
import { nickOf, type AddedPersonal, type AddPersonal, type PersonalChat, type PhoneContact } from '@crm/shared/messengers';
import { netOf } from '@crm/shared/upgrade/bridges';
import { api, useGet, useSend } from '../../../app/api';
import { Dialog, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Forget } from '../../talk/Forget';
import { netWords, oddPerson } from './nets';

/** Одна буква подошла бы половине телефонной книги. */
const LETTERS = 2;
/** Как назвать человека: имя, а под ним телефон и @имя, что из них известно. */
const addressOf = (c: Pick<PhoneContact, 'phone' | 'nick'>): string => [c.nick && `@${c.nick}`, c.phone].filter(Boolean).join(', ');
const titleOf = (c: Pick<PhoneContact, 'name' | 'phone' | 'nick'>): string => c.name || addressOf(c);
export function PersonalDialog({ id, channel, name, onClose }: { id: string; channel: string; name: string; onClose: () => void }) {
  const words = netWords(channel);
  const url = `/messengers/${id}`;
  const list = useGet<PersonalChat[]>(`${url}/personal`);
  const [text, setText] = useState('');
  const [find, setFind] = useState('');
  useEffect(() => { const timer = setTimeout(() => setFind(text.trim()), 250); return () => clearTimeout(timer); }, [text]);
  const found = useGet<PhoneContact[]>(find.length >= LETTERS ? `${url}/contacts?q=${encodeURIComponent(find)}` : null);
  const [who, setWho] = useState('');
  /** С этим человеком уже переписывались здесь: сначала спросим, что делать с перепиской. */
  const [asking, setAsking] = useState<{ name: string; what: AddPersonal } | null>(null);
  const add = useSend(async (x: AddPersonal) => ({ x, r: await api.post<AddedPersonal>(`${url}/personal`, x) }), {
    refresh: ['/messengers', '/inbox'],
    onDone: ({ x, r }) => {
      // Вписали номер человека, переписка с которым уже есть: об этом знает только сервер.
      if (r.known) return setAsking({ name: r.known.map(titleOf).join(', '), what: x });
      say(tr('Больше не берём'));
      setWho('');
      setAsking(null);
    },
  });
  const nick = words.nicks ? nickOf(who, netOf(channel) ?? undefined) : null;
  const [odd, setOdd] = useState<string | null>(null);
  const wrong = odd ?? add.error?.fields.phones ?? add.error?.fields.nicks;
  const back = useSend((skip: string) => api.del(`${url}/personal/${skip}`), { refresh: ['/messengers'], done: tr('Новые сообщения снова попадут во «Входящие»') });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Личное: {name}', { name })} about={tr('Переписку с этими людьми CRM не берёт: она остаётся только в телефоне.')}>
      <div className="mail channel-personal">
        {words.contacts && <label className="input-field"><span>{tr('Найти в контактах телефона')}</span><input className="input" type="search" placeholder={words.personalFind} value={text} onChange={(e) => setText(e.target.value)} /></label>}
        {find.length >= LETTERS && (found.error ? <p className="form-error">{found.error.message}</p> : !found.data ? <Loading /> : found.data.length ? (
          <ul className="panel mail-list">
            {found.data.map((c) => (
              <li key={c.id}>
                <span><b>{titleOf(c)}</b><small>{[c.name && addressOf(c), c.inbox && tr('есть во «Входящих»')].filter(Boolean).join(', ')}</small></span>
                {c.personal ? <small>{tr('уже в списке')}</small> : <button type="button" className="btn small" disabled={add.isPending} onClick={() => add.mutate({ contacts: [c.id] })}>{tr('Не брать')}</button>}
              </li>
            ))}
          </ul>
        ) : <p className="hint">{words.personalNone}</p>)}
        <form data-kept className="channel-line" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!who.trim() || add.isPending) return; const bad = oddPerson(channel, [who.trim()]); setOdd(bad); if (!bad) add.mutate(nick ? { nicks: [nick] } : { phones: [who.trim()] }); }}>
          <label className="input-field"><span>{words.personalField}</span><input className="input" type={words.nicks ? 'text' : 'tel'} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={words.personalLine} value={who} onChange={(e) => { setWho(e.target.value); setOdd(null); }} aria-invalid={!!wrong || undefined} /></label>
          <button type="submit" className="btn" disabled={!who.trim() || add.isPending}>{tr('Добавить')}</button>
        </form>
        {wrong && <p className="form-error" role="alert">{wrong}</p>}
        <p className="hint">{words.personalHint}</p>
        <section>
          <h3>{tr('В списке')}</h3>
          {list.error ? <p className="form-error">{list.error.message}</p> : !list.data ? <Loading /> : list.data.length ? (
            <ul className="panel mail-list">
              {list.data.map((c) => (
                <li key={c.id}>
                  <span><b>{titleOf(c)}</b><small>{[c.name && addressOf(c), dateText(c.at, { day: 'numeric', month: 'long', year: 'numeric' }), c.by].filter(Boolean).join(', ')}</small></span>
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
