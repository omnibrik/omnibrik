// Документы строки и заявки: создать по шаблону, скачать, попросить у клиента согласие.
import { Copy, FileText, MoreHorizontal, Plus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import type { ConsentView, PaperChoice, PaperMade, PapersOf } from '@crm/shared/papers';
import { api, refresh, useGet, useSend } from '../../app/api';
import { ConfirmButton, Dialog, Loading, Pill, Radios, TextField } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Block, copy } from '../tasks/parts';
import './papers.css';

export type At = { rowId: string } | { requestId: string };
const urlOf = (at: At) => `/papers/for?${'rowId' in at ? `rowId=${at.rowId}` : `requestId=${at.requestId}`}`;
const when = (at: string, time = true) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'long', ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });
const again = () => refresh('/papers/for', '/rows', '/requests');
const useDocs = (at: At) => useGet<PapersOf>(urlOf(at), { refetchInterval: (q) => (q.state.data?.made.some((d) => d.status === 'making') ? 3000 : false) });

function AskDialog({ doc, info, onClose }: { doc: PaperMade; info: PapersOf; onClose: () => void }) {
  const [to, setTo] = useState(info.contacts[0]?.id ?? '+');
  const [address, setAddress] = useState('');
  const send = useSend(() => api.post<{ consent: ConsentView; sent: boolean }>(`/documents/${doc.id}/consent`, to === '+' ? { address } : { contact: to }), {
    onDone: (r) => { void again(); onClose(); say(r.sent ? tr('Клиент получит ссылку на документ') : tr('Ссылка готова. Отправьте её клиенту сами: по SMS система присылает только код')); },
  });
  const none = !info.ways.length && !info.contacts.length;
  const ways = info.ways.length > 1 ? tr('Почта или телефон с кодом страны') : info.ways[0] === 'phone' ? tr('Телефон с кодом страны') : tr('Почта');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Попросить согласие')} about={doc.title}>
      {none ? <p>{tr('Код клиенту сейчас прислать нечем: не подключены ни почта, ни SMS, ни чат. Их подключает администратор в «Настройках».')}</p> : (
        <form onSubmit={(e) => { e.preventDefault(); if (!send.isPending && (to !== '+' || address.trim())) send.mutate(); }}>
          <p className="hint">{tr('Клиент откроет документ по личной ссылке, введёт код, который придёт на этот адрес, и ответит. Это простое подтверждение, а не усиленная электронная подпись: достаточно ли его, зависит от вашего договора и страны.')}</p>
          {!info.contacts.length ? <label className="input-field"><span>{tr('Куда прислать код')}</span><TextField label={tr('Куда прислать код')} placeholder={ways} value={address} onChange={setAddress} /></label> : <Radios label={tr('Куда прислать код')} value={to} onChange={setTo}
            options={[...info.contacts.map((c) => ({ value: c.id, label: c.name, hint: c.shown })), ...(info.ways.length ? [{ value: '+', label: tr('Другой адрес') }] : [])]}
            extra={{ '+': <TextField label={ways} placeholder={ways} value={address} onChange={setAddress} /> }} />}
          {send.error && Object.keys(send.error.fields).length > 0 && <p className="form-error" role="alert">{send.error.message}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
            <button type="submit" className="btn primary" disabled={send.isPending || (to === '+' && !address.trim())}>{tr('Попросить согласие')}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Ask({ c, can }: { c: ConsentView; can: boolean }) {
  const close = useSend(() => api.post(`/consents/${c.id}/close`), { onDone: () => { void again(); say(tr('Просьба закрыта, ссылка больше не работает')); } });
  if (c.state === 'agreed') {
    return (
      <div className="paper-ask">
        <span><Pill color="green">{tr('Клиент согласен')}</Pill></span>
        <small>{[c.answeredAt && when(c.answeredAt), c.contact, c.ip && tr('адрес устройства {ip}', { ip: c.ip })].filter(Boolean).join(', ')}</small>
        {c.sheet ? <a className="link" href={`/api/files/${c.sheet}`} target="_blank" rel="noreferrer">{tr('Лист с отметкой о согласии')}</a> : <small>{tr('Лист с отметкой ещё собирается')}</small>}
      </div>
    );
  }
  if (c.state === 'refused') return <div className="paper-ask"><span><Pill color="red">{tr('Клиент не согласен')}</Pill></span><small>{[c.answeredAt && when(c.answeredAt), c.contact].filter(Boolean).join(', ')}</small>{c.note && <p>{tr('«{note}»', { note: c.note })}</p>}</div>;
  if (c.state === 'closed') return <div className="paper-ask"><small>{tr('Просьба о согласии закрыта без ответа. Код уходил: {contact}', { contact: c.contact })}</small></div>;
  return (
    <div className="paper-ask">
      <span><Pill color="gold">{c.openedAt ? tr('Клиент открыл документ, ответа ждём') : tr('Ждём, когда клиент откроет документ')}</Pill></span>
      <small>{tr('Код придёт: {contact}. Ссылка работает до {date}', { contact: c.contact, date: when(c.expiresAt) })}</small>
      {c.link && (
        <div className="row">
          <input className="input" readOnly value={c.link} aria-label={tr('Личная ссылка клиента')} onFocus={(e) => e.target.select()} />
          <button type="button" className="btn small" onClick={() => void copy(c.link!, tr('Ссылка скопирована'))}><Copy size={14} /> {tr('Скопировать')}</button>
        </div>
      )}
      {can && <ConfirmButton className="link" title={tr('Закрыть просьбу?')} text={tr('Ссылка перестанет работать. Если ответа ждёт заявка, она пойдёт так, будто клиент не согласился.')} confirm={tr('Закрыть просьбу')} onConfirm={() => close.mutate()}>{tr('Больше не ждать ответа')}</ConfirmButton>}
    </div>
  );
}

function Doc({ doc, info, make, busy }: { doc: PaperMade; info: PapersOf; make: (before: PaperMade) => void; busy: boolean }) {
  const [asking, setAsking] = useState(false);
  const [print, setPrint] = useState(false);
  const retry = useSend(() => api.post(`/documents/${doc.id}/retry`), { onDone: () => void again() });
  const live = doc.consents.find((c) => c.state !== 'closed') ?? doc.consents[0];
  const may = info.can && !doc.old;
  const renew = may && doc.status !== 'making' && info.papers.some((p) => p.id === doc.paper.id);
  const ask = may && doc.status === 'ready' && !!doc.pdf && live?.state !== 'agreed' && live?.state !== 'open';
  return (
    <article className="paper-doc">
      <header>
        <span>
          <b>{doc.title}</b>
          <small>{[doc.edition > 1 ? tr('Версия {n}', { n: doc.edition }) : '', when(doc.createdAt), doc.by ?? tr('создала заявка')].filter(Boolean).join(', ')}</small>
          <small>{tr('Шаблон «{name}», версия {n}', { name: doc.paper.name, n: doc.paper.version })}</small>
        </span>
        {(renew || ask || doc.print) && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Действия с документом «{name}»', { name: doc.title })}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                {ask && <DropdownMenu.Item className="menu-item" onSelect={() => setAsking(true)}>{tr('Попросить клиента согласиться')}</DropdownMenu.Item>}
                {renew && <DropdownMenu.Item className="menu-item" disabled={busy} onSelect={() => make(doc)}><span>{tr('Сделать новую версию')}<small>{tr('Со свежими данными. Номер прежний, этот файл останется')}</small></span></DropdownMenu.Item>}
                {doc.print && <DropdownMenu.Item className="menu-item" onSelect={() => setPrint(!print)}>{print ? tr('Скрыть отпечаток файла') : tr('Показать отпечаток файла')}</DropdownMenu.Item>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </header>
      {doc.status === 'making' && <p className="hint" role="status">{tr('Собираем файлы…')}</p>}
      {doc.status === 'failed' && <><p className="form-error" role="alert">{doc.error ?? tr('Файлы не собрались')}</p>{doc.byStep ? <small>{tr('Исправьте причину и нажмите «Повторить шаг» в заявке')}</small> : may && <div><button type="button" className="btn small" disabled={retry.isPending} onClick={() => retry.mutate()}>{retry.isPending ? tr('Собираем…') : tr('Собрать ещё раз')}</button></div>}</>}
      {doc.status === 'ready' && (
        <div className="paper-files">
          {doc.pdf && <a className="btn small" href={`/api/files/${doc.pdf}`} target="_blank" rel="noreferrer"><FileText size={14} /> PDF</a>}
          {doc.word && <a className="btn small" href={`/api/files/${doc.word}`}><FileText size={14} /> Word</a>}
        </div>
      )}
      {doc.status === 'ready' && doc.error && <p className="paper-warn">{doc.error}</p>}
      {print && doc.print && <p className="paper-print">{doc.print}</p>}
      {live && <Ask c={live} can={info.can} />}
      {asking && <AskDialog doc={doc} info={info} onClose={() => setAsking(false)} />}
    </article>
  );
}

function Docs({ at, info }: { at: At; info: PapersOf }) {
  const [older, setOlder] = useState(false);
  const make = useSend((v: { paperId: string; before?: string }) => api.post<PaperMade>('/documents', { ...v, ...(v.before ? {} : at) }), {
    onDone: (r) => { void again(); say(r.status === 'failed' ? (r.error ?? tr('Файлы не собрались')) : tr('Документ «{name}» готов', { name: r.title })); },
  });
  const old = info.made.filter((d) => d.old).length;
  const button = (p?: PaperChoice) => <button type="button" className="btn paper-create" disabled={make.isPending} onClick={p && (() => make.mutate({ paperId: p.id }))}><Plus size={15} /> {make.isPending ? tr('Собираем…') : p ? tr('Создать «{name}»', { name: p.name }) : tr('Создать документ')}</button>;
  return (
    <>
      {info.papers.length === 1 && <div>{button(info.papers[0])}</div>}
      {info.papers.length > 1 && (
        <DropdownMenu.Root>
          <div><DropdownMenu.Trigger asChild>{button()}</DropdownMenu.Trigger></div>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="menu" align="start" sideOffset={4}>
              {info.papers.map((p) => <DropdownMenu.Item key={p.id} className="menu-item" onSelect={() => make.mutate({ paperId: p.id })}><span>{p.name}{p.about && <small>{p.about}</small>}</span></DropdownMenu.Item>)}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      {info.made.length ? (
        <div className="paper-docs">
          {info.made.filter((d) => older || !d.old).map((d) => <Doc key={d.id} doc={d} info={info} busy={make.isPending} make={(x) => make.mutate({ paperId: x.paper.id, before: x.id })} />)}
          {old > 0 && <button type="button" className="link paper-older" onClick={() => setOlder(!older)}>{older ? tr('Скрыть прошлые версии') : tr('Показать прошлые версии: {n}', { n: old })}</button>}
        </div>
      ) : <p className="hint">{tr('Документов пока нет.')}</p>}
    </>
  );
}

/** Кнопка в карточке строки. Нечего ни создать, ни показать: кнопки нет. */
export function DocumentButton({ rowId, title }: { rowId: string; title: string }) {
  const at = { rowId };
  const { data } = useDocs(at);
  const [open, setOpen] = useState(false);
  if (!data || (!data.papers.length && !data.made.length)) return null;
  const n = data.made.filter((d) => !d.old).length;
  return (
    <>
      <button type="button" className="btn small" onClick={() => setOpen(true)}><FileText size={14} /> {n ? tr('Документы: {n}', { n }) : tr('Документ')}</button>
      <Dialog open={open} onOpenChange={setOpen} title={tr('Документы')} about={title}><Docs at={at} info={data} /></Dialog>
    </>
  );
}

/** Документы на экране заявки. */
export function DocumentBlock({ requestId }: { requestId: string }) {
  const at = { requestId };
  const { data, error } = useDocs(at);
  if (error && !data) return <Block title={tr('Документы')}><p className="hint">{error.message}</p></Block>;
  if (!data) return <Block title={tr('Документы')}><Loading /></Block>;
  if (!data.papers.length && !data.made.length) return null;
  return <Block title={tr('Документы')}><Docs at={at} info={data} /></Block>;
}
