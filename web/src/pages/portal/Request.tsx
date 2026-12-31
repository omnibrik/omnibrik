// Одна заявка глазами клиента: что ждёт его ответа, купленное, запись, сведения, документы и переписка.
import { locale, tr } from '@crm/shared/i18n';
import type { PortalMe, PortalRequest, PortalValue } from '@crm/shared/portal';
import type { ExternalPage } from '@crm/shared/runtime';
import { api, refresh, useGet, useSend } from '../../app/api';
import { ConfirmButton, Loading } from '../../ui/kit';
import { SlotTime } from '../../ui/slot';
import { say } from '../../ui/toast';
import { SafeLink } from '../talk/SafeLink';
import { OuterForm, Received } from '../tasks/External';
import { Documents } from './Documents';
import { Back, Bookings, numberOf, State } from './Home';
import { Chat, FileLink } from './Talk';

export function Value({ v, zone }: { v: PortalValue; zone?: string }) {
  if (!v.text && !v.files?.length) return <span className="hint">{tr('Не указано')}</span>;
  if (v.kind === 'file') return <span className="files">{v.files!.map((f) => <FileLink key={f.id} file={f} />)}</span>;
  if (v.kind === 'url') return <SafeLink href={v.text}>{v.text}</SafeLink>;
  if (v.kind === 'booking' && zone) return <SlotTime at={v.text} zone={zone} />;
  // У даты без времени часового пояса нет: иначе западнее нас она показалась бы вчерашней.
  if (v.kind === 'date') return <>{new Date(`${v.text}T12:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC', dateStyle: 'long' })}</>;
  if (v.kind === 'datetime' || v.kind === 'booking') return <>{new Date(v.text).toLocaleString(locale(), { dateStyle: 'long', timeStyle: 'short' })}</>;
  return <span className="portal-value">{v.text}</span>;
}

function Answer({ task, title }: { task: string; title: string }) {
  const url = `/portal/tasks/${task}`;
  const { data: page, error } = useGet<ExternalPage>(url, { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return (
    <section className="portal-box portal-wait">
      <header><small>{tr('Ждёт вашего ответа')}</small><h2>{page?.title ?? title}</h2></header>
      {error ? <p className="hint">{error.message}</p> : !page ? <Loading /> : page.mode === 'closed' ? <p className="hint">{tr('Ответ уже получен, или заявку закрыли. Обновите страницу.')}</p>
        : <OuterForm page={{ ...page, hidden: undefined }} url={url} starts={false} plain done={() => { say(tr('Ответ отправлен')); void refresh('/portal'); }} />}
    </section>
  );
}

export function RequestPage({ id, me }: { id: string; me: PortalMe }) {
  const { data: r, error } = useGet<PortalRequest>(`/portal/requests/${id}`, { refetchInterval: 20_000 });
  const cancel = useSend(() => api.post(`/portal/requests/${id}/cancel`), { refresh: ['/portal'], done: tr('Заявка отменена') });

  if (error && !r) return <><Back>{tr('Заявки')}</Back><p className="portal-none">{error.message}</p></>;
  if (!r) return <Loading />;
  const goods = [...new Set(r.goods.map((g) => g.task))];
  // Время будущей записи уже показано выше, вместе с её отменой.
  const fields = r.fields.filter((v) => !r.bookings.some((b) => (v.kind === 'booking' ? b.name === v.name : v.kind === 'date' && b.days && [b.days.from, b.days.until].includes(v.text))));
  const facts = fields.length > 0 && <section><h2>{tr('Сведения')}</h2><dl className="panel portal-fields">{fields.map((v, i) => <div key={i}><dt>{v.name}</dt><dd><Value v={v} zone={me.timezone} /></dd></div>)}</dl></section>;
  // Прежде чем ответить, человек видит, о чём речь: цену, срок. Длинный список ответ не заслоняет.
  const before = r.tasks.length > 0 && fields.length <= 8;
  return (
    <>
      <Back>{tr('Заявки')}</Back>
      <header className="portal-title">
        <div>
          <h1>{r.name}</h1>
          <p className="hint">{numberOf(r)}{r.owner && ` · ${r.owner}`}</p>
        </div>
        <State r={r} />
      </header>
      {r.reason && <p className="portal-reason">{r.reason}</p>}
      <div className="portal-two" data-one={r.talk === 'none' || undefined}>
        <div>
          {before && facts}
          {goods.length > 0 && (
            <section>
              <h2>{tr('Ваш заказ')}</h2>
              {goods.map((task) => <Received key={task} list={r.goods.filter((g) => g.task === task)} open={(x) => api.post<{ value: string }>(`/portal/tasks/${task}/reveal`, x).then((y) => y.value)} hint={tr('Никому это не показывайте.')} />)}
            </section>
          )}
          {r.tasks.map((t) => <Answer key={t.id} task={t.id} title={t.title} />)}
          {r.bookings.length > 0 && <section><h2>{tr('Запись')}</h2><Bookings list={r.bookings} zone={me.timezone} /></section>}
          {!before && facts}
          {r.documents.length > 0 && <section><h2>{tr('Документы')}</h2><Documents list={r.documents} /></section>}
          {!r.tasks.length && !goods.length && !r.bookings.length && !fields.length && !r.documents.length && <p className="portal-none">{r.closed ? tr('Заявка закрыта.') : tr('Мы работаем над заявкой. Когда появятся новости, вы увидите их здесь.')}</p>}
          {r.cancel && <ConfirmButton className="btn portal-cancel" title={tr('Отменить заявку?')} text={r.bookings.length ? tr('Работа по ней остановится, а запись на время освободится.') : tr('Работа по ней остановится. Вернуть её нельзя, но можно создать новую.')} confirm={tr('Отменить заявку')} disabled={cancel.isPending} onConfirm={() => cancel.mutate()}>{tr('Отменить заявку')}</ConfirmButton>}
        </div>
        {r.talk !== 'none' && (
          <section className="portal-side">
            <h2>{tr('Переписка')}</h2>
            <Chat request={id} write={r.talk === 'write' && !me.preview} files={me.files} />
            {r.talk === 'read' && <p className="hint">{tr('Переписку в этой заявке ведёт {name}.', { name: r.owner ?? tr('ваш коллега') })}</p>}
          </section>
        )}
      </div>
    </>
  );
}
