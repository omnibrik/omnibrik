// Переписка глазами клиента: в кабинете и в чате на сайте. Внутренних обсуждений и состояний отправки здесь нет.
import { FileText, Paperclip, Send, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import type { PortalFile, PortalMessage, PortalTalk } from '@crm/shared/portal';
import { api, refresh, useGet, useOnce } from '../../app/api';
import { IconButton, Loading } from '../../ui/kit';
import { SafeLink } from '../talk/SafeLink';
import { clock, urlsOf } from '../talk/parts';

const MAX_FILES = 5;

/** Текст как написан. Адреса можно нажать, всё остальное остаётся текстом. */
function Words({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let rest = text;
  for (const [i, url] of urlsOf(text).entries()) {
    const at = rest.indexOf(url);
    out.push(rest.slice(0, at), <SafeLink key={i} href={url}>{url}</SafeLink>);
    rest = rest.slice(at + url.length);
  }
  return <p className="portal-text">{out}{rest}</p>;
}

export const FileLink = ({ file }: { file: PortalFile }) => <a href={`/api/portal/files/${file.id}`} target="_blank" rel="noreferrer" className="file"><FileText size={15} aria-hidden="true" /><span>{file.name}</span></a>;

export function Thread({ messages, file = (f) => <FileLink key={f.id} file={f} />, before, children }: { messages: PortalMessage[]; file?: (f: PortalFile) => ReactNode; before?: ReactNode; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const last = messages.at(-1)?.id;
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [last]);
  return (
    <div className="portal-thread" ref={box} role="log" tabIndex={0} aria-label={tr('Сообщения')}>
      {before}
      {messages.map((m) => (
        <article key={m.id} data-mine={m.mine || undefined}>
          {!m.mine && m.who && <b>{m.who}</b>}
          {m.text && <Words text={m.text} />}
          {m.files.length > 0 && <div className="files">{m.files.map(file)}</div>}
          <time dateTime={m.at}>{clock(m.at)}</time>
        </article>
      ))}
      {children}
    </div>
  );
}

/** Ввод сообщения. При неудаче текст остаётся в поле. upload null: файл приложить пока нельзя. */
export function Writer({ onSend, upload, children }: { onSend: (text: string, files: string[]) => Promise<unknown>; upload: string | null; children?: ReactNode }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const ready = !busy && !loading && (!!text.trim() || files.length > 0);
  const send = useOnce(async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await onSend(text.trim(), files.map((f) => f.id));
      setText('');
      setFiles([]);
      requestAnimationFrame(() => box.current?.focus());
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  });
  const add = async (list: File[]) => {
    const free = MAX_FILES - files.length;
    setError(list.length > free ? tr('Можно приложить не больше {n} {n|файла|файлов|файлов}', { n: MAX_FILES }) : '');
    setLoading(true);
    try {
      for (const file of list.slice(0, free)) {
        const form = new FormData();
        form.append('file', file);
        const saved = await api.post<{ id: string; name: string }>(upload!, form);
        setFiles((old) => [...old, { id: saved.id, name: saved.name }]);
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  };
  // На телефоне Enter это новая строка: кнопка отправки там под пальцем.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    void send();
  };
  return (
    <form className="portal-writer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(); }}>
      {children}
      {(files.length > 0 || loading) && (
        <div className="files">
          {files.map((f) => <span key={f.id} className="file"><Paperclip size={14} aria-hidden="true" /><span>{f.name}</span><button type="button" aria-label={tr('Убрать файл «{name}»', { name: f.name })} onClick={() => setFiles(files.filter((x) => x.id !== f.id))}><X size={14} /></button></span>)}
          {loading && <span className="hint" role="status">{tr('Загружаем файл…')}</span>}
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div>
        {upload && (
          <>
            <IconButton label={tr('Приложить файл')} side="top" disabled={loading || files.length >= MAX_FILES} onClick={() => pick.current?.click()}><Paperclip size={18} /></IconButton>
            <input ref={pick} type="file" multiple hidden onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </>
        )}
        <textarea ref={box} className="input" rows={1} aria-label={tr('Сообщение')} placeholder={tr('Сообщение')} maxLength={10_000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
        <button type="submit" className="btn primary" aria-label={tr('Отправить')} disabled={!ready}><Send size={17} /></button>
      </div>
    </form>
  );
}

const merge = (a: PortalMessage[], b: PortalMessage[]) => [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) => x.at.localeCompare(y.at));
/** Переписка в кабинете: общая или одной заявки. write false: её ведёт другой человек из фирмы или это просмотр. */
export function Chat({ request, write, files }: { request?: string; write: boolean; files: boolean }) {
  const url = `/portal/messages${request ? `?request=${request}` : ''}`;
  const { data, error } = useGet<PortalTalk>(url, { refetchInterval: 8_000 });
  const [kept, setKept] = useState<PortalMessage[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const all = useMemo(() => merge(kept, data?.messages ?? []), [kept, data]);
  const last = data?.messages.at(-1)?.id;
  useEffect(() => { if (data) setKept((old) => merge(old, data.messages)); }, [data]);
  // Открытое считается прочитанным: числа рядом с разделом и заявкой меняются сразу.
  useEffect(() => { if (last) void refresh('/portal/me', '/portal/requests'); }, [last]);
  if (error && !data) return <p className="hint" role="status">{error.message}</p>;
  if (!data) return <Loading />;
  const older = async () => {
    setBusy(true);
    const page = await api.get<PortalTalk>(`${url}${request ? '&' : '?'}before=${all[0].id}`).catch(() => null);
    if (page) {
      setKept((old) => merge(old, page.messages));
      setMore(page.more);
    }
    setBusy(false);
  };
  return (
    <div className="portal-chat">
      <Thread messages={all} before={(more ?? data.more) && all.length > 0 ? <button type="button" className="link" disabled={busy} onClick={() => void older()}>{tr('Показать раньше')}</button> : undefined}>
        {!all.length && <p className="hint">{write ? tr('Сообщений пока нет. Напишите нам, ответ появится здесь.') : tr('Сообщений пока нет.')}</p>}
      </Thread>
      {write && <Writer upload={files ? '/portal/messages/files' : null} onSend={async (text, files) => { await api.post('/portal/messages', { ...(request ? { request } : {}), text, files }); await refresh('/portal/messages'); }} />}
    </div>
  );
}
