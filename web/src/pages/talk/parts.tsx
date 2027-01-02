// Общие части сообщений: текст со ссылками, файлы, время.
import { FileText } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { articleOf, pageLink } from '@crm/shared/knowledge';
import { findMentions, textSize, type Mention, type TalkFile } from '@crm/shared/talk';
import { SafeLink } from './SafeLink';
import { isPicture, usePictures, Viewer } from './Viewer';

export const clock = (at: string): string => {
  const d = new Date(at);
  const now = new Date();
  const today = d.toDateString() === now.toDateString();
  return d.toLocaleString(locale(), { hour: '2-digit', minute: '2-digit', ...(today ? {} : { day: 'numeric', month: 'short' }), ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
};
/** Когда, одним коротким словом для строки списка: сегодня это время, раньше день. */
export function when(at: string): string {
  const [d, now] = [new Date(at), new Date()];
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(now) - day(d)) / 86_400_000);
  if (ago === 0) return hour(at);
  if (ago === 1) return tr('Вчера');
  // Год нужен, только когда без него день можно принять за недавний.
  return ago < 300 ? d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
}
export const hour = (at: string): string => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
/** День над сообщениями: «Сегодня», «Вчера», «12 марта». */
export function dayName(at: string): string {
  const [d, now] = [new Date(at), new Date()];
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(now) - day(d)) / 86_400_000);
  return ago === 0 ? tr('Сегодня') : ago === 1 ? tr('Вчера') : d.toLocaleDateString(locale(), { day: 'numeric', month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
export const seconds = (n: number): string => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;

const URLS = /https?:\/\/[^\s<>"«»]+[^\s<>"«».,;:!?)\]]/g;
/** Страница этой же системы: по ней переходят внутри, а не в новой вкладке. */
export const ownPage = (url: string): string | null => (typeof location !== 'undefined' && url.startsWith(`${location.origin}/`) ? pageLink(url.slice(location.origin.length)) : null);
export const urlsOf = (text: string): string[] => [...text.matchAll(URLS)].map((m) => m[0]);
/** Длинный адрес мешает читать. Своя страница названа словом, у чужой обрезан конец: сайт виден всегда. */
function urlText(url: string, page: string | null): string {
  if (page && /^\/requests\/[0-9a-f-]{36}/.test(page)) return tr('заявка');
  if (page && articleOf(page)) return tr('статья');
  return url.length > 60 ? `${url.slice(0, 57)}…` : url;
}
/** Текст как написан. Ссылки можно нажать, упомянутые выделены. */
export function MessageText({ text, mentions = [] }: { text: string; mentions?: Mention[] }) {
  const marks = [
    ...[...text.matchAll(URLS)].map((m) => ({ at: m.index, length: m[0].length, link: true })),
    ...findMentions(text, mentions).map((m) => ({ at: m.at, length: m.length, link: false })),
  ].sort((a, b) => a.at - b.at);
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of marks) {
    if (m.at < from) continue;
    const part = text.slice(m.at, m.at + m.length);
    const page = m.link && ownPage(part);
    out.push(text.slice(from, m.at), page ? <Link key={m.at} href={page}>{urlText(part, page)}</Link> : m.link ? <SafeLink key={m.at} href={part}>{urlText(part, null)}</SafeLink> : <b key={m.at} className="talk-at">{part}</b>);
    from = m.at + m.length;
  }
  return <p className="talk-text">{out}{text.slice(from)}</p>;
}

/** Длиннее канал не примет. Считаем так же, как сервер: без пробелов по краям. */
export const isLong = (text: string, max?: number): boolean => max !== undefined && textSize(text.trim()) > max;
/** Сколько знаков набрано из скольких. Пока до предела далеко, молчим. */
export function Count({ text, max }: { text: string; max?: number }) {
  const n = textSize(text.trim());
  if (!max || n < max * 0.8) return null;
  return (
    <p className="chat-count" data-over={n > max || undefined}>
      <span>{tr('{n} из {max} {max|знака|знаков|знаков}', { n, max })}</span>
      {n > max && <span role="alert">{tr('Длиннее сервис не примет')}</span>}
    </p>
  );
}

const size = (n: number) => (n < 1024 * 1024 ? tr('{n} КБ', { n: Math.max(1, Math.round(n / 1024)).toLocaleString(locale()) }) : tr('{n} МБ', { n: (n / 1024 / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 }) }));
const SOUND = /^audio\/(mpeg|ogg|wav|mp4|aac|webm)$/;
const FILM = /^video\/(mp4|webm)$/;

const FileLink = ({ f }: { f: TalkFile }) => <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="file"><FileText size={15} /><span>{f.name}</span><small>{size(f.size)}</small></a>;
/** Проигрыватель. Старый браузер играет не всякий звук и видео: тогда остаётся ссылка, чтобы скачать. */
function Play({ f }: { f: TalkFile }) {
  const [mute, setMute] = useState(false);
  const url = `/api/files/${f.id}`;
  if (mute) return <FileLink f={f} />;
  if (SOUND.test(f.mime)) return <audio controls preload="metadata" src={url} aria-label={f.name} onError={() => setMute(true)} />;
  // #t: айфон показывает первый кадр, а не чёрное поле.
  return <video controls playsInline preload="metadata" src={`${url}#t=0.1`} aria-label={f.name} onError={() => setMute(true)} />;
}
export function FileList({ files }: { files: TalkFile[] }) {
  const pictures = usePictures(files.filter(isPicture));
  const [open, setOpen] = useState<string | null>(null);
  if (!files.length) return null;
  return (
    <div className="talk-files">
      {files.map((f) => {
        if (isPicture(f)) return <button key={f.id} type="button" className="talk-picture" aria-label={tr('Открыть картинку «{name}»', { name: f.name })} onClick={() => setOpen(f.id)}><img src={`/api/files/${f.id}`} alt={f.name} loading="lazy" /></button>;
        return SOUND.test(f.mime) || FILM.test(f.mime) ? <Play key={f.id} f={f} /> : <FileLink key={f.id} f={f} />;
      })}
      {open && <Viewer list={pictures} id={open} onShow={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}
