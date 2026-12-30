// Поле ввода сообщения: файлы, картинка из буфера, подсказка имён, черновик. Общее для обсуждения и ответа клиенту.
import { Paperclip, Send, X } from 'lucide-react';
import { useEffect, useImperativeHandle, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import type { Mention } from '@crm/shared/talk';
import { api, useOnce } from '../../app/api';
import { useMe } from '../../app/session';
import { IconButton } from '../../ui/kit';
import { say } from '../../ui/toast';

interface Attached {
  id: string;
  name: string;
}
interface Saved {
  text: string;
  files: Attached[];
}
export interface Draft extends Saved {
  mentions: { kind: Mention['kind']; id: string }[];
}
export interface ComposerHandle {
  insert: (text: string) => void;
}

const EMPTY: Saved = { text: '', files: [] };
/** Черновик лежит в браузере под именем сотрудника: переход на другую страницу и обрыв связи его не теряют. */
function useDraft(key: string): [Saved, (next: Saved) => void] {
  const name = `crm-talk:${useMe().id}:${key}`;
  const [value, setValue] = useState<Saved>(() => {
    try {
      return { ...EMPTY, ...JSON.parse(localStorage.getItem(name) ?? '{}') };
    } catch {
      return EMPTY;
    }
  });
  return [value, (next) => {
    setValue(next);
    if (next.text || next.files.length) localStorage.setItem(name, JSON.stringify(next));
    else localStorage.removeItem(name);
  }];
}

const AT = /(?:^|[^\p{L}\p{N}_])@([\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,40}|)$/u;

export function Composer({ draftKey, label, placeholder, button, main, onSend, people, onAsk, above, tools, maxFiles = 20, disabled, ref }: {
  draftKey: string;
  label: string;
  placeholder: string;
  button: string;
  /** Отправка здесь главное действие экрана. */
  main?: boolean;
  /** Отклонено: текст остаётся в поле. */
  onSend: (d: Draft) => Promise<unknown>;
  people?: Mention[];
  /** Человек начал набирать @: пора загрузить имена. */
  onAsk?: () => void;
  above?: ReactNode;
  tools?: ReactNode;
  maxFiles?: number;
  disabled?: boolean;
  ref?: Ref<ComposerHandle>;
}) {
  const [draft, setDraft] = useDraft(draftKey);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(0);
  const [query, setQuery] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const picked = useRef<Draft['mentions']>([]);
  const latest = useRef(draft);
  latest.current = draft;
  const box = useRef<HTMLTextAreaElement>(null);
  const pickFile = useRef<HTMLInputElement>(null);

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
  }));

  const low = query?.toLowerCase() ?? '';
  const shown = query === null ? [] : (people ?? []).filter((p) => p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(low)) || p.name.toLowerCase().startsWith(low)).slice(0, 8);
  const look = () => {
    const el = box.current;
    if (!people && !onAsk) return;
    const found = el && AT.exec(el.value.slice(0, el.selectionStart));
    if (found) onAsk?.();
    setQuery(found ? found[1] : null);
    setCursor(0);
  };
  useEffect(() => setCursor(0), [people]);
  const choose = (p: Mention) => {
    const el = box.current!;
    const start = el.selectionStart - (query ?? '').length - 1;
    picked.current.push({ kind: p.kind, id: p.id });
    put(`${draft.text.slice(0, start)}@${p.name} ${draft.text.slice(el.selectionStart)}`, start + p.name.length + 2);
    setQuery(null);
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
        setDraft({ ...latest.current, files: [...latest.current.files, { id: saved.id, name: saved.name }] });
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

  const ready = !disabled && !busy && !loading && (!!draft.text.trim() || draft.files.length > 0);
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
  const onKey = (e: KeyboardEvent) => {
    if (shown.length) {
      if (e.key === 'ArrowDown') setCursor((cursor + 1) % shown.length);
      else if (e.key === 'ArrowUp') setCursor((cursor + shown.length - 1) % shown.length);
      else if (e.key === 'Enter' || e.key === 'Tab') choose(shown[cursor]);
      else if (e.key === 'Escape') setQuery(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  };
  return (
    <form className="talk-form" data-kept onSubmit={(e: FormEvent) => { e.preventDefault(); void send(); }}>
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
      {!!query && people && !shown.length && !people.some((p) => low.startsWith(p.name.toLowerCase())) && <p className="hint" role="status">{tr('Среди тех, кому это открыто, такого имени нет')}</p>}
      <textarea ref={box} className="input" rows={2} aria-label={label} placeholder={placeholder} value={draft.text} disabled={disabled} onPaste={paste} onKeyDown={onKey} onClick={look} onBlur={() => setQuery(null)}
        onChange={(e) => { setDraft({ ...draft, text: e.target.value }); look(); }} />
      {(draft.files.length > 0 || loading > 0) && (
        <div className="files">
          {draft.files.map((f) => (
            <span key={f.id} className="file">
              <Paperclip size={14} /><span>{f.name}</span>
              <button type="button" aria-label={tr('Убрать файл «{name}»', { name: f.name })} onClick={() => setDraft({ ...draft, files: draft.files.filter((x) => x.id !== f.id) })}><X size={14} /></button>
            </span>
          ))}
          {loading > 0 && <span className="hint" role="status">{tr('Загружаем файл…')}</span>}
        </div>
      )}
      <div className="talk-tools">
        {maxFiles > 0 && (
          <>
            <IconButton label={tr('Приложить файл')} side="top" disabled={disabled} onClick={() => pickFile.current?.click()}><Paperclip size={18} /></IconButton>
            <input ref={pickFile} type="file" multiple hidden onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </>
        )}
        {tools}
        <button type="submit" className={main ? 'btn primary' : 'btn'} disabled={!ready} title="Ctrl + Enter"><Send size={15} /> {busy ? tr('Отправляем…') : button}</button>
      </div>
    </form>
  );
}
