// Письмо в переписке: тема, предупреждение о подделке и само письмо целиком в закрытой рамке.
import { ExternalLink, ImageOff, MailOpen, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { LetterView, MailMark } from '@crm/shared/mail';
import { useGet } from '../../../app/api';
import { Dialog, Loading } from '../../../ui/kit';
import './mail.css';

function Letter({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useGet<LetterView>(`/mail/letters/${id}`);
  const [images, setImages] = useState(false);
  const facts = data ? [[tr('От кого'), data.from], [tr('Кому'), data.to], [tr('Копия⟨письма⟩'), data.cc]].filter(([, v]) => v) : [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={data?.subject || tr('Письмо')} wide>
      {error ? <p className="form-error" role="alert">{error.message}</p> : !data ? <Loading /> : (
        <div className="mail letter">
          {data.doubt && <p className="mail-warn"><TriangleAlert size={16} /> {tr('Почта сообщила, что отправитель не подтверждён. Адрес мог подделать кто угодно: не платите и не открывайте файлы, пока не спросите клиента другим способом.')}</p>}
          {facts.length > 0 && <dl className="mail-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
          {data.html ? (
            <>
              {data.remote && !images && <p className="mail-note"><ImageOff size={16} /> <span>{tr('Картинки с чужих серверов не загружены: по ним отправитель узнаёт, что письмо открыли.')} <button type="button" className="link" onClick={() => setImages(true)}>{tr('Показать картинки')}</button></span></p>}
              {/* Пустой sandbox: внутри не работают ни скрипты, ни формы, ни переходы. */}
              <iframe key={String(images)} className="letter-body" sandbox="" referrerPolicy="no-referrer" title={tr('Текст письма')} src={`/api/mail/letters/${id}/body${images ? '?images=1' : ''}`} />
            </>
          ) : <p className="letter-text">{data.text || tr('В письме нет текста.')}</p>}
          {data.links.length > 0 && (
            <details>
              <summary>{tr('Ссылки в письме: {n}', { n: data.links.length })}</summary>
              <p className="hint">{tr('Внутри письма ссылки не нажимаются. Здесь видно, куда они ведут на самом деле.')}</p>
              <ul className="letter-links">{data.links.map((l) => <li key={l.url}>{l.text && l.text !== l.url && <span>{l.text}</span>}<a href={l.url} target="_blank" rel="noreferrer noopener">{l.url} <ExternalLink size={13} /></a></li>)}</ul>
            </details>
          )}
          {data.notes.map((n) => <p key={n} className="hint">{n}</p>)}
        </div>
      )}
    </Dialog>
  );
}

/** Над текстом сообщения. */
export function LetterHead({ mail }: { mail: MailMark }) {
  return (
    <>
      {mail.subject && <b className="letter-subject">{mail.subject}</b>}
      {mail.doubt && <p className="mail-warn"><TriangleAlert size={15} /> {tr('Отправитель не подтверждён, адрес могли подделать')}</p>}
    </>
  );
}
export function LetterButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="link letter-open" onClick={() => setOpen(true)}><MailOpen size={14} /> {tr('Письмо целиком')}</button>
      {open && <Letter id={id} onClose={() => setOpen(false)} />}
    </>
  );
}
