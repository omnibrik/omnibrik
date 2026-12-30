// Секреты и скрытая часть значений: открыть на полминуты, скопировать не показывая, заменить, придумать пароль.
import { Copy, Dices, Eye, EyeOff, LockKeyhole, Mail, Pencil, Phone, X } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { coverValue, isFilledMark, newPassword, type FieldDef, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { api } from '../app/api';
import { IconButton } from './kit';
import { say } from './toast';

/** Столько секунд открытое значение остаётся на экране. */
const SHOWN = 30;

/** Открытое значение. files: закрыт был файл, и теперь его можно скачать. */
interface Opened {
  value: string;
  files?: { id: string; name: string }[];
}
type Open = (field: string, copy: boolean) => Promise<Opened>;
const Place = createContext<Open | null>(null);

/** Откуда открывать скрытое во вложенных полях: POST <url>/reveal. С can: false кнопок нет. */
export function Reveals({ url, can, children }: { url: string; can: boolean; children: ReactNode }) {
  const open = useMemo<Open | null>(() => (can ? (field, copy) => api.post<Opened>(`${url}/reveal`, { field, copy }) : null), [url, can]);
  return <Place.Provider value={open}>{children}</Place.Provider>;
}

/** Кладёт в буфер значение, которое ещё едет с сервера. Safari пускает к буферу только прямо по нажатию, поэтому текст обещаем заранее. */
export async function copyFrom(get: () => Promise<string>): Promise<void> {
  if (!navigator.clipboard) throw new Error(tr('Браузер не даёт скопировать. Откройте CRM по защищённому адресу, он начинается с https'));
  const text = get();
  if (typeof ClipboardItem === 'function' && navigator.clipboard.write) {
    const item = new ClipboardItem({ 'text/plain': text.then((x) => new Blob([x], { type: 'text/plain' })) });
    await Promise.all([text, navigator.clipboard.write([item]).catch(refused)]);
  } else await navigator.clipboard.writeText(await text).catch(refused);
}
const refused = () => { throw new Error(tr('Браузер не дал скопировать. Щёлкните по странице и попробуйте ещё раз')); };

/** Значение с кнопками «Показать» и «Скопировать, не показывая». get обращается к серверу, и он записывает каждое открытие. */
export function CoveredValue({ name, text, get, call }: { name: string; /** Что видно без открытия. */ text: ReactNode; get: (copy: boolean) => Promise<string | Opened>; call?: 'tel' | 'mailto' }) {
  const [shown, setShown] = useState<{ text: string; files?: Opened['files']; until: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!shown) return;
    const tick = () => {
      const rest = Math.ceil((shown.until - Date.now()) / 1000);
      if (rest > 0) setLeft(rest);
      else setShown(null);
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [shown]);
  const run = (work: () => Promise<void>) => async () => {
    if (busy) return;
    setBusy(true);
    await work().catch((e: Error) => say(e.message));
    setBusy(false);
  };
  const textOf = (x: string | Opened) => (typeof x === 'string' ? x : x.value);
  const show = run(async () => { const x = await get(false); setShown({ text: textOf(x), files: typeof x === 'string' ? undefined : x.files, until: Date.now() + SHOWN * 1000 }); });
  const copy = run(async () => {
    await copyFrom(async () => textOf(await get(true)));
    say(tr('Скопировано: {name}', { name }));
  });
  const dial = run(async () => { location.href = `${call}:${textOf(await get(true))}`; });
  return (
    <span className="covered">
      <span className="covered-value" data-open={!!shown || undefined}>{shown?.files?.length ? shown.files.map((x) => <a key={x.id} href={`/api/files/${x.id}`} target="_blank" rel="noreferrer">{x.name}</a>) : shown ? shown.text : text}</span>
      <span className="covered-actions">
        {shown ? <IconButton label={tr('Скрыть')} onClick={() => setShown(null)}><EyeOff size={16} /></IconButton> : <IconButton label={tr('Показать на {n} секунд', { n: SHOWN })} disabled={busy} onClick={() => void show()}><Eye size={16} /></IconButton>}
        <IconButton label={tr('Скопировать, не показывая')} disabled={busy} onClick={() => void copy()}><Copy size={16} /></IconButton>
        {call && <IconButton label={call === 'tel' ? tr('Позвонить, не показывая номер') : tr('Написать письмо, не показывая адрес')} disabled={busy} onClick={() => void dial()}>{call === 'tel' ? <Phone size={16} /> : <Mail size={16} />}</IconButton>}
      </span>
      {shown && <small className="covered-left" role="timer">{tr('скроется через {n} с', { n: left })}</small>}
    </span>
  );
}

/** То, что видно без открытия: «Заполнено» или точки. */
export function CoverText({ field, value }: { field: FieldDef; value: Json | undefined }) {
  if (field.shut === 'dots') return <span className="cover-text">•••</span>;
  if (field.type === 'secret' || field.shut) return <span className="cover-text"><LockKeyhole size={13} aria-hidden="true" /> {tr('Заполнено')}</span>;
  return <span className="cover-text">{String(coverValue(field, value))}</span>;
}
/** Скрытое поле в карточке: с кнопками, если на странице есть откуда его открыть. */
export function CoveredField({ field, value }: { field: FieldDef; value: Json | undefined }) {
  const open = useContext(Place);
  const text = <CoverText field={field} value={value} />;
  if (!open || field.locked) return text;
  return <CoveredValue name={field.name} text={text} get={(copy) => open(field.id, copy)} call={field.type === 'phone' ? 'tel' : field.type === 'email' ? 'mailto' : undefined} />;
}

/** Ввод скрытого поля. Записанное значение не приходит с сервера, поэтому его можно только заменить или стереть. */
export function CoveredInput({ field, value, onChange, invalid, autoFocus, plain }: { field: FieldDef; value: Json | undefined; onChange: (value: Json) => void; invalid?: boolean; autoFocus?: boolean; /** Обычный ввод такого поля: им набирают новое значение, если закрыт не текст. */ plain: (value: Json | undefined, onChange: (value: Json) => void) => ReactNode }) {
  const secret = field.type === 'secret';
  const kept = isFilledMark(value) || (!secret && typeof value === 'string' && value.includes('•'));
  /** Прежнее значение: к нему возвращаемся, если новое так и не ввели. */
  const was = useRef<Json | undefined>(undefined);
  const mine = useRef(false);
  if (kept) was.current = value;
  const [typing, setTyping] = useState(false);
  const [seen, setSeen] = useState(false);
  const id = useId();
  useEffect(() => {
    // Форму сохранили: снова показываем «Заполнено», а не пустую строку ввода.
    if (kept && !mine.current) setTyping(false);
    mine.current = false;
  }, [kept, value]);
  const put = (v: Json) => { mine.current = true; onChange(v); };

  if (kept && !typing) {
    return (
      <div className="covered-input" data-kept>
        <CoveredField field={field} value={value} />
        <span className="row">
          <button type="button" className="btn small" onClick={() => setTyping(true)}><Pencil size={14} /> {secret ? tr('Заменить') : tr('Изменить')}</button>
          {!field.required && <button type="button" className="btn small" onClick={() => { was.current = undefined; put(null); }}><X size={14} /> {tr('Стереть')}</button>}
        </span>
      </div>
    );
  }
  const text = kept || value === undefined || value === null || typeof value === 'object' ? '' : String(value);
  const common = {
    className: 'input', 'aria-label': field.name, 'aria-invalid': invalid || undefined, autoFocus: autoFocus || typing, autoComplete: 'off', value: text,
    placeholder: was.current === undefined ? undefined : tr('Новое значение. Пусто: останется прежнее'),
    onChange: (e: { target: { value: string } }) => put(e.target.value || (was.current ?? null)),
  };
  const undo = was.current !== undefined && <button type="button" className="btn small" onClick={() => { put(was.current!); setTyping(false); }}>{tr('Не менять')}</button>;
  if (field.shut && !secret) return <div className="covered-input">{plain(kept ? null : value, (v) => put(v ?? was.current ?? null))}{undo && <span className="row">{undo}</span>}</div>;
  if (!secret) return <div className="covered-input"><input {...common} type={field.type === 'phone' ? 'tel' : field.type === 'email' ? 'email' : 'text'} />{undo && <span className="row">{undo}</span>}</div>;
  return (
    <div className="covered-input">
      <span className="secret-line">
        <textarea {...common} id={id} rows={text.includes('\n') ? 4 : 1} spellCheck={false} data-hide={(!seen && !!text) || undefined} />
        <IconButton label={seen ? tr('Скрыть то, что набрано') : tr('Показать то, что набрано')} aria-controls={id} onClick={() => setSeen(!seen)}>{seen ? <EyeOff size={16} /> : <Eye size={16} />}</IconButton>
      </span>
      <span className="row">
        <button type="button" className="btn small" onClick={() => { put(newPassword()); setSeen(true); }}><Dices size={14} /> {tr('Придумать пароль')}</button>
        {undo}
      </span>
    </div>
  );
}
