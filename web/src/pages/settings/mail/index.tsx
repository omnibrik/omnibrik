// «Настройки → Почта»: ящики, письма системы и отписавшиеся от рассылок.
import { Check, Plus, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import type { MailboxView, MailCheck, MailPage, MailSettings, OptOut } from '@crm/shared/mail';
import { api, useGet, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { ConfirmButton, Empty, Loading, Pill, Select, Toggle } from '../../../ui/kit';
import { ChoiceGroupList, useChoices } from '../Choices';
import { BoxDialog } from './BoxDialog';
import './mail.css';

const PAGE = ['/mail/boxes'];
const when = (at: string) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Result({ title, r }: { title: string; r: { ok: boolean; text: string } }) {
  return <p className="mail-result" data-ok={r.ok || undefined}>{r.ok ? <Check size={16} /> : <TriangleAlert size={16} />}<span><b>{title}</b> {r.text}</span></p>;
}

function Box({ box, check, onEdit }: { box: MailboxView; check: { busy: boolean; result?: MailCheck; error?: string; run: () => void }; onEdit: () => void }) {
  const d = useDirectory();
  const open = [...box.roleIds.map((id) => d.role(id)?.name), ...box.teamIds.map((id) => d.team(id)?.name)].filter(Boolean).join(', ');
  const state = !box.hasPassword ? { color: 'orange', text: tr('Нужен пароль') } : box.status === 'error' ? { color: 'red', text: tr('Не работает⟨подключение⟩') } : box.status === 'ok' ? { color: 'green', text: tr('Работает') } : { color: 'slate', text: tr('Не проверен') };
  return (
    <li className="mail-box">
      <div className="mail-box-top">
        <div><b>{box.name}</b><small>{box.address}</small></div>
        <Pill color={state.color}>{state.text}</Pill>
      </div>
      <dl className="mail-facts">
        <div><dt>{tr('Кому открыт')}</dt><dd>{open || tr('Всем, у кого есть «Входящие»')}</dd></div>
        <div><dt>{tr('Приём')}</dt><dd>{!box.imap ? tr('Только отправляет') : box.readAt ? tr('Последняя проверка {at}', { at: when(box.readAt) }) : tr('Ещё не проверялся')}</dd></div>
        <div><dt>{tr('За последний час')}</dt><dd>{tr('{n} {n|письмо|письма|писем}, система сама шлёт не больше {max}', { n: box.sentHour, max: box.hourly })}</dd></div>
      </dl>
      {box.error && !check.result && <p className="form-error" role="alert">{box.error}</p>}
      {check.busy && <p className="hint" role="status">{tr('Отправляем письмо на свой же адрес и ждём его. Обычно несколько секунд, иногда до минуты.')}</p>}
      {check.error && <p className="form-error" role="alert">{check.error}</p>}
      {check.result && !check.busy && (
        <div role="status">
          <Result title={tr('Отправка.')} r={check.result.sent} />
          {check.result.received && <Result title={tr('Приём.')} r={check.result.received} />}
        </div>
      )}
      <div className="row wrap">
        <button type="button" className="btn" disabled={check.busy || !box.hasPassword} onClick={check.run}>{check.busy ? tr('Проверяем…') : tr('Проверить')}</button>
        <button type="button" className="btn" onClick={onEdit}>{box.hasPassword ? tr('Изменить') : tr('Вписать пароль')}</button>
      </div>
    </li>
  );
}

const HOW: Record<OptOut['how'], () => string> = { link: () => tr('сам, по ссылке'), client: () => tr('сам, кнопкой в почте'), letter: () => tr('сам, ответным письмом'), hand: () => tr('вписал сотрудник') };
function OptOuts() {
  const [search, setSearch] = useState('');
  const [address, setAddress] = useState('');
  const { data } = useGet<{ items: OptOut[]; more: boolean }>(`/mail/optouts?search=${encodeURIComponent(search)}`, { placeholderData: (old) => old });
  const again = { refresh: ['/mail/optouts', ...PAGE] };
  const add = useSend(() => api.post('/mail/optouts', { address }), { ...again, done: tr('Адрес больше не получит рассылок'), onDone: () => setAddress('') });
  const back = useSend((x: string) => api.post('/mail/optouts/back', { address: x }), { ...again, done: tr('Адрес снова получает рассылки') });
  return (
    <div className="mail-outs">
      <form className="row wrap" onSubmit={(e: FormEvent) => { e.preventDefault(); if (address.trim() && !add.isPending) add.mutate(); }}>
        <input className="input" type="email" aria-label={tr('Адрес, который просит не писать')} placeholder={tr('Адрес, который просит не писать')} value={address} onChange={(e) => setAddress(e.target.value)} aria-invalid={!!add.error || undefined} />
        <button className="btn" disabled={!address.trim() || add.isPending}>{tr('Отписать')}</button>
      </form>
      {add.error && <p className="form-error" role="alert">{add.error.fields.address ?? add.error.message}</p>}
      {(!!search || !!data?.items.length) && <input className="input" type="search" aria-label={tr('Найти адрес')} placeholder={tr('Найти адрес')} value={search} onChange={(e) => setSearch(e.target.value)} />}
      {!data ? <p className="hint" role="status">{tr('Загружаем…')}</p> : !data.items.length ? <p className="hint">{search ? tr('Такого адреса среди отписавшихся нет.') : tr('Пока никто не отписался.')}</p> : (
        <ul className="panel mail-list">
          {data.items.map((x) => (
            <li key={x.address}>
              <span><b>{x.address}</b><small>{when(x.at)}, {HOW[x.how]()}{x.boxes && `. ${tr('Только от писем с {list}', { list: x.boxes.join(', ') })}`}</small></span>
              <ConfirmButton className="link" title={tr('Снова отправлять рассылки на {address}?', { address: x.address })} text={tr('Так можно, только если человек сам об этом попросил. Действие останется в журнале.')} confirm={tr('Он попросил, вернуть')} onConfirm={() => back.mutate(x.address)}>{tr('Вернуть')}</ConfirmButton>
            </li>
          ))}
        </ul>
      )}
      {data?.more && <p className="hint">{tr('Показаны последние 50. Остальные найдёт поиск.')}</p>}
    </div>
  );
}

export default function Mail() {
  const own = useChoices().data?.values.mailOff === 'box';
  const { data, error } = useGet<MailPage>('/mail/boxes');
  const [edit, setEdit] = useState<MailboxView | 'new' | null>(null);
  const [results, setResults] = useState<Record<string, { busy: boolean; result?: MailCheck; error?: string }>>({});
  const save = useSend((next: MailSettings) => api.put('/mail/settings', next), { refresh: [...PAGE, '/mail/mine', '/signin', '/settings/signin'], done: tr('Сохранено') });
  const run = useSend(async (id: string) => {
    setResults((r) => ({ ...r, [id]: { busy: true } }));
    try {
      const result = await api.post<MailCheck>(`/mail/boxes/${id}/check`);
      setResults((r) => ({ ...r, [id]: { busy: false, result } }));
    } catch (e) {
      setResults((r) => ({ ...r, [id]: { busy: false, error: (e as Error).message } }));
    }
  }, { refresh: PAGE });
  if (error) return <Empty title={tr('Почта не загрузилась')} text={error.message} />;
  if (!data) return <Loading />;
  const s = data.settings;
  return (
    <div className="settings-parts mail">
      <section>
        <h2>{tr('Ящики')}</h2>
        <p className="hint">{tr('Письма клиентов приходят во «Входящие» и могут запускать процессы. Отсюда же уходят ответы.')}</p>
        {data.boxes.length > 0 && (
          <ul className="mail-boxes">
            {data.boxes.map((b) => <Box key={b.id} box={b} check={{ ...(results[b.id] ?? { busy: false }), run: () => run.mutate(b.id) }} onEdit={() => setEdit(b)} />)}
          </ul>
        )}
        <button type="button" className={data.boxes.length ? 'btn' : 'btn primary'} onClick={() => setEdit('new')}><Plus size={16} /> {tr('Подключить ящик')}</button>
      </section>
      {data.boxes.length > 0 && (
        <section>
          <h2>{tr('Письма сотрудникам')}</h2>
          <p className="hint">{tr('Коды входа, приглашения и уведомления. Какие уведомления получать письмом, каждый выбирает в личном кабинете.')}</p>
          <div className="input-field">
            <span>{tr('С какого ящика')}</span>
            <Select label={tr('С какого ящика')} value={s.systemBoxId ?? '-'} options={[...data.boxes.map((b) => ({ value: b.id, label: b.address })), { value: '-', label: tr('Не отправлять') }]} onChange={(v) => save.mutate({ ...s, systemBoxId: v === '-' ? null : v })} />
            {!s.systemBoxId && <small className="hint">{tr('Без ящика код на почту и уведомления письмом никому не предлагаются.')}</small>}
          </div>
          <Toggle on={s.details} onChange={(details) => save.mutate({ ...s, details })}>{tr('Присылать полный текст уведомлений')}</Toggle>
          <p className="hint">{s.details ? tr('В письмах будут имена, суммы и названия. Они останутся на серверах чужой почты.') : tr('Сейчас в письме только вид уведомления, номер заявки и ссылка: без имён и сумм.')}</p>
        </section>
      )}
      <section>
        <h2>{tr('Отписались от рассылок')}{data.optedOut > 0 && <small className="mail-count">{data.optedOut.toLocaleString(locale())}</small>}</h2>
        <p className="hint">{own ? tr('Рассылка на эти адреса не уходит: ни с одного ящика или только с тех, что названы рядом. Письма по заявкам и ответы сотрудников уходят как обычно.') : tr('Рассылка на эти адреса не уходит ни с одного ящика. Письма по заявкам и ответы сотрудников уходят как обычно.')}</p>
        <OptOuts />
      </section>
      <ChoiceGroupList group="clients" only={(id) => id === 'mailOff' || id === 'mailLoop' || id === 'holdHours'} title={tr('Правила почты')} />
      {edit && <BoxDialog box={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={(id, ready) => { setEdit(null); if (ready) run.mutate(id); }} />}
    </div>
  );
}
