// Чат и форма внутри сайта компании. Страницу вставляет widget.js, а открыться ей разрешает сервер и только на сайтах из настройки.
import './portal.css';
import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { setCurrencies } from '@crm/shared/money';
import type { PortalFile, SiteForm, SiteLook, SiteReply } from '@crm/shared/portal';
import { api, ApiFail, ownHeaders, queryClient, useGet, useSend } from '../../app/api';
import { IconButton, Loading } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Message, OuterForm } from '../tasks/External';
import { Thread, Writer } from './Talk';

const query = new URLSearchParams(location.search);
const named = query.get('site') ?? '';
/** На каком сайте открыто. Имя называет widget.js, а сверяет сервер. */
const site = URL.canParse(named) ? new URL(named).origin : location.origin;
const widget = query.has('widget') && window.parent !== window;
/** Сообщение получит только названный сайт: метка посетителя другому окну не достанется. */
const tell = (message: { type: string; [key: string]: unknown }) => { if (widget) window.parent.postMessage({ crm: 1, ...message }, site); };

function useSiteTheme() {
  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const theme = query.get('theme');
    const set = () => { document.documentElement.dataset.theme = theme === 'dark' || (theme === 'auto' && dark.matches) ? 'dark' : 'light'; };
    set();
    dark.addEventListener('change', set);
    return () => dark.removeEventListener('change', set);
  }, []);
}
/** Поле, которого человек не видит. Заполняет его только робот. */
const Trap = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <input className="embed-trap" type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" value={value} onChange={(e) => onChange(e.target.value)} />;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Пропуск устарел или человек ответил слишком быстро: берём новый и повторяем сами. */
async function checked<T>(check: string, renew: () => Promise<{ check: string }>, send: (check: string) => Promise<T>): Promise<T> {
  try {
    return await send(check);
  } catch (e) {
    if (!(e instanceof ApiFail) || e.code !== 'check') throw e;
    const fresh = await renew();
    await wait(1800);
    return send(fresh.check);
  }
}

// ——— Чат ———

const TALK = '/site/messages';
function ChatPage() {
  const [started, setStarted] = useState(!widget);
  const [open, setOpen] = useState(!widget);
  const [known, setKnown] = useState(false);
  const [seen, setSeen] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const [trap, setTrap] = useState('');
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if (e.source !== window.parent || e.origin !== site || e.data?.crm !== 1) return;
      if (e.data.type === 'start') {
        if (typeof e.data.visitor === 'string' && e.data.visitor) {
          ownHeaders['x-visitor'] = e.data.visitor;
          setKnown(true);
        }
        setSeen(typeof e.data.seen === 'string' ? e.data.seen : null);
        setLeft(!!e.data.contact);
        setStarted(true);
      }
      if (e.data.type === 'open') setOpen(!!e.data.on);
    };
    addEventListener('message', listen);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') tell({ type: 'close' }); };
    addEventListener('keydown', esc);
    tell({ type: 'ready' });
    return () => { removeEventListener('message', listen); removeEventListener('keydown', esc); };
  }, []);
  // Пока окно чата закрыто, ответы приходят, но прочитанными не считаются.
  if (open) delete ownHeaders['x-away'];
  else ownHeaders['x-away'] = '1';
  const look = useGet<SiteLook>(started ? '/site/look' : null, { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const { data, refetch } = useGet<SiteReply>(started && known ? TALK : null, { refetchInterval: open ? 5_000 : 30_000 });
  const messages = data?.messages ?? [];
  const last = messages.at(-1)?.id ?? null;
  useEffect(() => { if (open && known) void refetch(); }, [open, known, refetch]);
  useEffect(() => {
    if (!last) return;
    if (open) {
      setSeen(last);
      tell({ type: 'seen', id: last });
    }
    const from = messages.findIndex((m) => m.id === seen);
    tell({ type: 'unread', n: open ? 0 : messages.slice(from + 1).filter((m) => !m.mine).length });
  }, [last, open]);
  const put = (r: SiteReply) => queryClient.setQueryData([TALK], r);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const send = async (text: string, files: string[]) => {
    const first = !known && look.data!.contact === 'before' ? { name, contact } : {};
    const r = await checked(look.data!.check, () => look.refetch().then((x) => x.data!), (check) => api.post<SiteReply>(TALK, { text, files, check, trap, ...first }));
    if (r.visitor) {
      ownHeaders['x-visitor'] = r.visitor;
      tell({ type: 'visitor', visitor: r.visitor });
      setKnown(true);
      if ('contact' in first) {
        setLeft(true);
        tell({ type: 'contact' });
      }
    }
    put(r);
  };
  const leave = useSend(() => api.post<SiteReply>('/site/contact', { name, contact }), { onDone: (r) => { put(r); setLeft(true); tell({ type: 'contact' }); } });
  // Файл отдаётся только с меткой посетителя, поэтому обычной ссылкой его не открыть.
  const save = async (f: PortalFile) => {
    const r = await fetch(`/api/site/files/${f.id}`, { headers: ownHeaders }).catch(() => null);
    if (!r?.ok) return say(tr('Файл не открылся. Попробуйте ещё раз'));
    const url = URL.createObjectURL(await r.blob());
    Object.assign(document.createElement('a'), { href: url, download: f.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  if (look.error && !look.data) return <main className="embed"><Message title={tr('Чат не открылся')} text={look.error.message}><button type="button" className="btn" onClick={() => void look.refetch()}>{tr('Повторить')}</button></Message></main>;
  if (!look.data) return <main className="embed"><Loading /></main>;
  // Контакт спрашивают один раз: до первого сообщения или сразу после него.
  const inputs = (
    <>
      <input className="input" aria-label={tr('Ваше имя')} placeholder={tr('Имя')} autoComplete="name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      <input className="input" aria-label={tr('Телефон или почта')} placeholder={tr('Телефон или почта')} maxLength={200} value={contact} onChange={(e) => setContact(e.target.value)} aria-invalid={!!leave.error || undefined} />
    </>
  );
  return (
    <main className="embed embed-chat">
      <header>
        <h1>{look.data.title}</h1>
        {widget && <IconButton label={tr('Закрыть чат')} side="left" onClick={() => tell({ type: 'close' })}><X size={19} /></IconButton>}
      </header>
      <Thread messages={messages} file={(f) => <button key={f.id} type="button" className="file embed-file" onClick={() => void save(f)}><span>{f.name}</span></button>} before={look.data.hello ? <article><p className="portal-text">{look.data.hello}</p></article> : !messages.length ? <p className="hint">{tr('Напишите нам. Ответ появится здесь.')}</p> : undefined}>
        {look.data.contact === 'after' && messages.some((m) => m.mine) && !left && (
          <form className="embed-contact" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!leave.isPending) leave.mutate(); }}>
            <p>{tr('Оставьте телефон или почту, чтобы мы ответили, даже если вы уйдёте со страницы.')}</p>
            {inputs}
            {leave.error && <small className="form-error" role="alert">{leave.error.fields.contact ?? leave.error.message}</small>}
            <div><button className="btn small" disabled={leave.isPending || contact.trim().length < 3}>{tr('Оставить')}</button><button type="button" className="link" onClick={() => { setLeft(true); tell({ type: 'contact' }); }}>{tr('Не сейчас')}</button></div>
          </form>
        )}
      </Thread>
      <Writer onSend={send} upload={known && look.data.files ? '/site/files' : null}>
        <Trap value={trap} onChange={setTrap} />
        {look.data.contact === 'before' && !messages.length && <div className="embed-first"><p className="hint">{tr('Куда вам ответить?')}</p>{inputs}</div>}
      </Writer>
    </main>
  );
}

// ——— Форма ———

function FormPage({ token }: { token: string }) {
  const url = `/site/forms/${encodeURIComponent(token)}`;
  const { data, error, refetch, isFetching } = useGet<SiteForm>(url, { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const [trap, setTrap] = useState('');
  const [sent, setSent] = useState(false);
  const [n, setN] = useState(0);
  const box = useRef<HTMLElement>(null);
  useMemo(() => data && setCurrencies(data.page.currencies, data.page.currency), [data]);
  // Рамка растёт и сжимается вместе с формой: второй полосы прокрутки на сайте не будет.
  useEffect(() => {
    const watch = new ResizeObserver(() => tell({ type: 'height', height: Math.ceil(box.current!.offsetHeight) }));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  const again = () => { setSent(false); setN(n + 1); void refetch(); };
  return (
    <main className="embed embed-form" ref={box}>
      {sent ? <Message title={tr('Заявка отправлена')} text={tr('Спасибо! Мы свяжемся с вами.')}><button type="button" className="btn" onClick={again}>{tr('Отправить ещё одну')}</button></Message>
        : error && !data ? <Message title={tr('Форма не открылась')} text={error.message}><button type="button" className="btn" disabled={isFetching} onClick={() => void refetch()}>{tr('Повторить')}</button></Message>
        : !data ? <Loading /> : (
          <>
            <Trap value={trap} onChange={setTrap} />
            <OuterForm key={n} page={data.page} url={url} starts post={(body) => checked(data.check, () => api.get<SiteForm>(url), (check) => api.post(url, { ...body, check, trap }))} done={() => setSent(true)} />
          </>
        )}
    </main>
  );
}

export default function Embed() {
  useSiteTheme();
  const [path] = useLocation();
  const [, , kind, token = ''] = path.split('/');
  ownHeaders['x-site'] = site;
  return kind === 'form' ? <FormPage token={token} /> : <ChatPage />;
}
