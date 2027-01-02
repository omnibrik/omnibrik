// Поле ввода сообщения: файлы, картинка из буфера, голосовое, подсказка имён и заготовок, черновик. Общее для обсуждения и ответа клиенту.
import { Mic, Paperclip, Send, Square, X } from 'lucide-react';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { findReplies, replyLook, splitText, type Mention, type ReplyTemplate } from '@crm/shared/talk';
import { api, useOnce } from '../../app/api';
import { IconButton } from '../../ui/kit';
import { isTouch, usePhone } from '../../ui/media';
import { say } from '../../ui/toast';
import { useDraft, type Attached, type Saved } from './drafts';
import { sendsNow, useHabits } from './habits';
import { Count, isLong, seconds } from './parts';
import { useRecorder } from './recorder';

export interface Draft extends Saved {
  mentions: { kind: Mention['kind']; id: string }[];
}
export interface ComposerHandle {
  insert: (text: string) => void;
  attach: (files: File[]) => void;
  focus: () => void;
}

const EMPTY: Saved = { text: '', files: [] };
const AT = /(?:^|[^\p{L}\p{N}_])@([\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,40}|)$/u;
/** Заготовку зовёт «/» в начале строки. Посреди фразы это обычный знак: «и/или», «10/12». */
const SLASH = /(?:^|\n)\/([^\n/]{0,60})$/;
/** Черновики, в которых уже сказали, что голосовое уйдёт файлом. До обновления страницы второй раз не говорим. */
const told = new Set<string>();

export function Composer({ draftKey, label, placeholder, button, main, onSend, onType, people, onAsk, replies, onReply, voice, asFile, max, notes, above, tools, maxFiles = 20, disabled, ref }: {
  draftKey: string;
  label: string;
  placeholder: string;
  button: string;
  /** Отправка здесь главное действие экрана. */
  main?: boolean;
  /** Отклонено: текст остаётся в поле. */
  onSend: (d: Draft) => Promise<unknown>;
  /** Человек меняет текст: собеседник увидит «печатает». */
  onType?: () => void;
  people?: Mention[];
  /** Человек начал набирать @: пора загрузить имена. */
  onAsk?: () => void;
  /** Заготовки: их ищут, набрав «/» в начале строки. */
  replies?: ReplyTemplate[];
  /** Текст заготовки с подставленными значениями. */
  onReply?: (id: string) => Promise<string>;
  /** Какой звук примут как голосовое. Нет списка: записывать некуда. */
  voice?: string[];
  /** Что из voice собеседник получит обычным файлом, а не голосовым: говорим до записи. */
  asFile?: { mimes: string[]; text: string };
  /** Сколько знаков примут в одном сообщении. Длиннее предлагаем отправить частями. */
  max?: number;
  /** Что знать до отправки именно этого сообщения. */
  notes?: (d: Saved) => ReactNode;
  above?: ReactNode;
  tools?: ReactNode;
  maxFiles?: number;
  disabled?: boolean;
  ref?: Ref<ComposerHandle>;
}) {
  const [draft, saveDraft] = useDraft(draftKey);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(0);
  const [query, setQuery] = useState<string | null>(null);
  const [slash, setSlash] = useState<string | null>(null);
  const habits = useHabits();
  const [cursor, setCursor] = useState(0);
  const picked = useRef<Draft['mentions']>([]);
  const latest = useRef(draft);
  latest.current = draft;
  // Со страницы могли уйти, пока файл загружается: экрана уже нет, а черновик всё равно дополняется по порядку.
  const setDraft = (next: Saved) => { latest.current = next; saveDraft(next); };
  const box = useRef<HTMLTextAreaElement>(null);
  const pickFile = useRef<HTMLInputElement>(null);
  const phone = usePhone();
  // Поле растёт вместе с текстом. Браузер постарше сам этого не умеет.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [draft.text]);

  const put = (text: string, caret: number) => {
    setDraft({ ...latest.current, text });
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(caret, caret);
    });
  };
  useImperativeHandle(ref, () => ({
    insert: (text) => {
      const old = latest.current.text;
      const next = old.trim() ? `${old.trimEnd()}\n${text}` : text;
      put(next, next.length);
    },
    attach: (files) => void upload(files),
    focus: () => {
      const el = box.current;
      if (!el) return;
      // Курсор ещё не ставили, а черновик уже есть: продолжают его с конца.
      if (document.activeElement !== el && !el.selectionStart && !el.selectionEnd) el.setSelectionRange(el.value.length, el.value.length);
      el.focus();
    },
  }));

  const low = query?.toLowerCase() ?? '';
  const shown = query === null ? [] : (people ?? []).filter((p) => p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(low)) || p.name.toLowerCase().startsWith(low)).slice(0, 8);
  const look = () => {
    const before = box.current?.value.slice(0, box.current.selectionStart) ?? '';
    if (replies?.length) setSlash(SLASH.exec(before)?.[1] ?? null);
    setCursor(0);
    if (!people && !onAsk) return;
    const name = AT.exec(before);
    if (name) onAsk?.();
    setQuery(name ? name[1] : null);
  };
  useEffect(() => setCursor(0), [people]);
  const choose = (p: Mention) => {
    const el = box.current!;
    const start = el.selectionStart - (query ?? '').length - 1;
    picked.current.push({ kind: p.kind, id: p.id });
    put(`${draft.text.slice(0, start)}@${p.name} ${draft.text.slice(el.selectionStart)}`, start + p.name.length + 2);
    setQuery(null);
  };
  const found = slash === null || !onReply ? [] : findReplies(replies ?? [], slash).slice(0, 8);
  const [filling, setFilling] = useState(false);
  const takeReply = async (t: ReplyTemplate) => {
    if (filling || slash === null) return;
    const [asked, end] = [`/${slash}`, box.current!.selectionStart];
    setSlash(null);
    setFilling(true);
    try {
      const text = await onReply!(t.id);
      // Пока сервер подставлял значения, человек мог печатать дальше: меняем только набранное после «/».
      const now = latest.current.text;
      const at = now.slice(end - asked.length, end) === asked ? end - asked.length : now.lastIndexOf(asked);
      if (at < 0) put(`${now}${text}`, now.length + text.length);
      else put(`${now.slice(0, at)}${text}${now.slice(at + asked.length)}`, at + text.length);
    } catch (e) {
      say((e as Error).message);
    }
    setFilling(false);
  };

  const upload = async (files: File[]) => {
    const list = files.slice(0, Math.max(0, maxFiles - latest.current.files.length));
    if (list.length < files.length) say(maxFiles ? tr('Можно приложить не больше {n} {n|файла|файлов|файлов}', { n: maxFiles }) : tr('Файлы сюда приложить нельзя'));
    for (const file of list) {
      setLoading((n) => n + 1);
      try {
        const form = new FormData();
        form.append('file', file);
        const saved = await api.post<Attached>('/files', form);
        setDraft({ ...latest.current, files: [...latest.current.files, { id: saved.id, name: saved.name, mime: saved.mime }] });
      } catch (e) {
        say((e as Error).message);
      }
      setLoading((n) => n - 1);
    }
  };
  const paste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    void upload(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `${tr('Снимок⟨экрана⟩')} ${new Date().toLocaleTimeString(locale()).replaceAll(':', '-')}${i ? ` ${i}` : ''}.png`, { type: f.type }))));
  };

  const drop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    void upload([...e.dataTransfer.files]);
  };
  const record = useRecorder(maxFiles > 0 ? voice : undefined, async (f) => { await upload([f]); box.current?.focus(); });

  /** Голосовое уйдёт файлом, и человек ещё не решил, нужно ли ему такое. */
  const [warning, setWarning] = useState(false);
  const toRecord = () => { if (asFile && record.mime && asFile.mimes.includes(record.mime) && !told.has(draftKey)) setWarning(true); else record.start(); };

  const long = isLong(draft.text, max);
  const parts = long ? splitText(draft.text, max!) : [];
  const idle = !disabled && !busy && !loading && record.state === 'off';
  const ready = idle && !long && (!!draft.text.trim() || draft.files.length > 0);
  const give = useRef(onSend);
  give.current = onSend;
  const send = useOnce(async () => {
    if (!ready) return;
    setBusy(true);
    try {
      await onSend({ ...draft, text: draft.text.trim(), mentions: picked.current });
      picked.current = [];
      setDraft(EMPTY);
      requestAnimationFrame(() => box.current?.focus());
    } catch (e) {
      say((e as Error).message);
    }
    setBusy(false);
  });
  /** Файлы идут с первой частью. Ушедшая часть сразу исчезает из поля: оборвётся связь, и второй раз её не отправят. */
  const sendParts = useOnce(async () => {
    if (!idle || !long) return;
    setBusy(true);
    try {
      for (const [i, text] of parts.entries()) {
        await give.current({ text, files: i ? [] : draft.files, mentions: i ? [] : picked.current });
        setDraft({ text: parts.slice(i + 1).join('\n\n'), files: [] });
      }
      picked.current = [];
      requestAnimationFrame(() => box.current?.focus());
    } catch (e) {
      say((e as Error).message);
    }
    setBusy(false);
  });
  const onKey = (e: KeyboardEvent) => {
    if (found.length) {
      if (e.key === 'ArrowDown') setCursor((cursor + 1) % found.length);
      else if (e.key === 'ArrowUp') setCursor((cursor + found.length - 1) % found.length);
      else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') void takeReply(found[cursor] ?? found[0]);
      else if (e.key === 'Escape') setSlash(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    } else if (shown.length) {
      if (e.key === 'ArrowDown') setCursor((cursor + 1) % shown.length);
      else if (e.key === 'ArrowUp') setCursor((cursor + shown.length - 1) % shown.length);
      else if (e.key === 'Enter' || e.key === 'Tab') choose(shown[cursor]);
      else if (e.key === 'Escape') setQuery(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    } else if (sendsNow(e, habits?.enter)) {
      e.preventDefault();
      void send();
    }
  };
  return (
    <form className="talk-form" data-kept onSubmit={(e: FormEvent) => { e.preventDefault(); void send(); }} onDrop={drop} onDragOver={(e) => { if (maxFiles > 0 && e.dataTransfer.types.includes('Files')) e.preventDefault(); }}>
      {above}
      {shown.length > 0 && (
        <div className="menu talk-names" role="listbox" aria-label={tr('Кого упомянуть')}>
          {shown.map((p, i) => (
            <button key={`${p.kind}:${p.id}`} type="button" role="option" aria-selected={i === cursor} className="menu-item" data-highlighted={i === cursor || undefined} onMouseDown={(e) => { e.preventDefault(); choose(p); }}>
              <span>{p.name}{p.kind !== 'user' && <small>{p.kind === 'role' ? tr('Роль') : tr('Команда')}</small>}</span>
            </button>
          ))}
        </div>
      )}
      {found.length > 0 && (
        <div className="menu talk-names talk-replies" role="listbox" aria-label={tr('Заготовки')}>
          {found.map((t, i) => (
            <button key={t.id} type="button" role="option" aria-selected={i === cursor} className="menu-item" data-highlighted={i === cursor || undefined} onMouseDown={(e) => { e.preventDefault(); void takeReply(t); }}>
              <span>{t.name}<small className="chat-preview">{replyLook(t.text)}</small></span>
            </button>
          ))}
        </div>
      )}
      {!!query && people && !shown.length && !people.some((p) => low.startsWith(p.name.toLowerCase())) && <p className="hint" role="status">{tr('Среди тех, кому это открыто, такого имени нет')}</p>}
      <textarea ref={box} className="input" rows={phone ? 1 : 2} aria-label={label} placeholder={placeholder} value={draft.text} disabled={disabled} onPaste={paste} onKeyDown={onKey} onClick={look} onBlur={() => { setQuery(null); setSlash(null); }}
        onChange={(e) => { setDraft({ ...draft, text: e.target.value }); look(); if (e.target.value.trim()) onType?.(); }} />
      {(draft.files.length > 0 || loading > 0) && (
        <div className="files">
          {draft.files.map((f) => (
            <span key={f.id} className="file" data-look={f.mime?.startsWith('image/') || f.mime?.startsWith('audio/') || undefined}>
              {f.mime?.startsWith('image/') ? <img src={`/api/files/${f.id}`} alt="" /> : f.mime?.startsWith('audio/') ? <audio controls preload="metadata" src={`/api/files/${f.id}`} aria-label={f.name} /> : <Paperclip size={14} />}
              {!f.mime?.startsWith('audio/') && <span>{f.name}</span>}
              <button type="button" aria-label={tr('Убрать файл «{name}»', { name: f.name })} onClick={() => setDraft({ ...draft, files: draft.files.filter((x) => x.id !== f.id) })}><X size={14} /></button>
            </span>
          ))}
          {loading > 0 && <span className="hint" role="status">{tr('Загружаем файл…')}</span>}
        </div>
      )}
      {max && <Count text={draft.text} max={max} />}
      {long && <div className="talk-long"><button type="button" className="btn small" disabled={!idle} onClick={() => void sendParts()}>{tr('Отправить частями: {n} {n|сообщение|сообщения|сообщений}', { n: parts.length })}</button></div>}
      {notes?.(draft)}
      {warning && (
        <div className="talk-long" role="alert">
          <p className="hint">{asFile!.text}</p>
          <button type="button" className="btn small" onClick={() => { told.add(draftKey); setWarning(false); record.start(); }}>{tr('Всё равно записать')}</button>
          <button type="button" className="btn small" onClick={() => setWarning(false)}>{tr('Отмена')}</button>
        </div>
      )}
      {record.state === 'on' || record.state === 'making' ? (
        <div className="talk-record" role="group" aria-label={tr('Запись голосового')}>
          <i aria-hidden="true" /><span role="timer">{record.state === 'on' ? seconds(record.seconds) : tr('Готовим запись…')}</span>
          <button type="button" className="btn" disabled={record.state !== 'on'} onClick={() => record.stop(false)}>{tr('Отмена')}</button>
          <button type="button" className="btn primary" autoFocus disabled={record.state !== 'on'} onClick={() => record.stop(true)}><Square size={13} fill="currentColor" /> {tr('Готово')}</button>
        </div>
      ) : <div className="talk-tools">
        {maxFiles > 0 && (
          <>
            <IconButton label={tr('Приложить файл')} side="top" disabled={disabled} onClick={() => pickFile.current?.click()}><Paperclip size={18} /></IconButton>
            <input ref={pickFile} type="file" multiple hidden onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </>
        )}
        {record.can && <IconButton label={tr('Записать голосовое')} side="top" disabled={disabled || record.state !== 'off' || draft.files.length >= maxFiles} onClick={toRecord}><Mic size={18} /></IconButton>}
        {tools}
        <button type="submit" className={main ? 'btn primary' : 'btn'} disabled={!ready} title={isTouch() ? undefined : habits?.enter === 'enter' ? 'Enter' : 'Ctrl + Enter'}><Send size={15} /> <span>{busy ? tr('Отправляем…') : button}</span></button>
      </div>}
    </form>
  );
}
