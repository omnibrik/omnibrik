// Редактор текста: кнопки вставляют разметку, рядом видно, что получится. Хранится как Markdown.
import { Bold, Eye, FileText, Heading2, ImageIcon, Link2, List, ListChecks, ListOrdered, Pencil, Table2, Video } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import { articleUrl, fileUrl, mdLabel, type KbTree } from '@crm/shared/knowledge';
import { safeLink, videoEmbed } from '@crm/shared/talk';
import { api, useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Field, IconButton, Picker, Segmented, TextField } from '../../ui/kit';
import { say } from '../../ui/toast';
import { PageText } from './Text';

type LinkKind = 'url' | 'article' | 'process' | 'base';
type Ask = { kind: 'link' | 'video'; label: string } | null;

function LinkWindow({ ask, onClose, onPut }: { ask: NonNullable<Ask>; onClose: () => void; onPut: (md: string) => void }) {
  const d = useDirectory();
  const tree = useGet<KbTree>('/knowledge').data;
  const [kind, setKind] = useState<LinkKind>('url');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState(ask.label);
  const [picked, setPicked] = useState<string | null>(null);
  const video = ask.kind === 'video';
  const lists: Record<Exclude<LinkKind, 'url'>, { id: string; name: string; link: string }[]> = {
    article: (tree?.articles ?? []).filter((a) => !a.draft).map((a) => ({ id: a.id, name: a.title, link: articleUrl(a.id) })),
    process: d.processes.filter((p) => p.published && !p.isBlock).map((p) => ({ id: p.id, name: p.name, link: `/requests?process=${p.id}` })),
    base: d.bases.map((b) => ({ id: b.id, name: b.name, link: `/bases/${b.id}` })),
  };
  const list = kind === 'url' ? [] : lists[kind];
  const chosen = list.find((x) => x.id === picked);
  const address = kind === 'url' ? (safeLink(/^[a-z][\w+.-]*:/i.test(url.trim()) ? url : `https://${url.trim()}`) ?? '') : (chosen?.link ?? '');
  const problem = !url.trim() || kind !== 'url' ? null : !address ? tr('Такой адрес вставить нельзя. Нужен адрес сайта, например https://example.com') : video && !videoEmbed(address) ? tr('Со страницы встраивается видео YouTube и Vimeo. Другое загрузите файлом') : null;
  const ready = !!address && !problem;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={video ? tr('Видео по ссылке') : tr('Ссылка')}>
      <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (ready) onPut(video ? `\n\n![${mdLabel(label)}](${address})\n\n` : `[${mdLabel(label || chosen?.name || address)}](${address})`); }}>
        {!video && <Segmented<LinkKind> label={tr('Куда ведёт')} value={kind} onChange={(k) => { setKind(k); setPicked(null); }} options={[{ value: 'url', label: tr('Сайт') }, { value: 'article', label: tr('Статья⟨базы знаний⟩') }, { value: 'process', label: tr('Процесс') }, { value: 'base', label: tr('База') }]} />}
        {kind === 'url' ? <Field q={tr('Адрес')}><TextField label={tr('Адрес')} placeholder={video ? 'https://www.youtube.com/watch?v=…' : 'https://'} value={url} onChange={setUrl} />{problem && <p className="form-error" role="alert">{problem}</p>}</Field>
          : <Field q={{ article: tr('Какая статья'), process: tr('Какой процесс'), base: tr('Какая база') }[kind]} hint={tr('Кому это закрыто, тот по ссылке ничего не увидит')}><Picker label={tr('Куда ведёт')} value={picked ? [picked] : []} options={list.map((x) => ({ value: x.id, label: x.name }))} onChange={([id]) => setPicked(id ?? null)} /></Field>}
        <Field q={tr('Подпись')}><TextField label={tr('Подпись')} placeholder={chosen?.name ?? tr('Что написать вместо адреса')} value={label} onChange={setLabel} /></Field>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={!ready}>{tr('Вставить')}</button></div>
      </form>
    </Dialog>
  );
}

export function MarkdownEditor({ value, onChange, label, uploadUrl, links, tools }: { value: string; onChange: (text: string) => void; label: string; /** Куда грузить картинки и файлы. */ uploadUrl: string; links?: Record<string, string>; tools?: ReactNode }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [look, setLook] = useState<'write' | 'read'>('write');
  const [ask, setAsk] = useState<Ask>(null);
  const [loading, setLoading] = useState(0);
  const spot = useRef<[number, number]>([0, 0]);

  /** Через execCommand: так вставка попадает в обычную отмену Ctrl+Z. */
  const put = (text: string, from: number, to: number, select?: [number, number]) => {
    const el = box.current!;
    el.focus();
    el.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, text)) onChange(`${el.value.slice(0, from)}${text}${el.value.slice(to)}`);
    const [a, b] = select ?? [text.length, text.length];
    requestAnimationFrame(() => el.setSelectionRange(from + a, from + b));
  };
  const picked = (): [number, number, string] => { const el = box.current!; return [el.selectionStart, el.selectionEnd, el.value.slice(el.selectionStart, el.selectionEnd)]; };
  const bold = () => { const [a, b, s] = picked(); const text = s || tr('важное'); put(`**${text}**`, a, b, [2, 2 + text.length]); };
  /** Знак в начало каждой выбранной строки. Повторное нажатие его убирает. */
  const start = (mark: (i: number) => string, own: RegExp) => {
    const el = box.current!;
    const from = el.value.lastIndexOf('\n', el.selectionStart - 1) + 1;
    const next = el.value.indexOf('\n', el.selectionEnd);
    const to = next < 0 ? el.value.length : next;
    const rows = el.value.slice(from, to).split('\n');
    const off = rows.every((r) => own.test(r));
    const bare = (r: string) => r.replace(/^\s{0,3}(#{1,6}\s+|[-*]\s+\[[ xXхХ]\]\s+|[-*]\s+|\d+[.)]\s+)/, '');
    const text = rows.map((r, i) => (off ? r.replace(own, '') : mark(i) + bare(r))).join('\n');
    put(text, from, to, [text.length, text.length]);
  };
  const block = (text: string) => { const [, b] = picked(); const el = box.current!; const gap = !el.value.slice(0, b).trim() ? '' : el.value.slice(0, b).endsWith('\n\n') ? '' : el.value.slice(0, b).endsWith('\n') ? '\n' : '\n\n'; put(`${gap}${text}\n`, b, b); };
  const upload = async (files: File[]) => {
    for (const f of files) {
      setLoading((n) => n + 1);
      try {
        const form = new FormData();
        form.append('file', f);
        const saved = await api.post<{ id: string; name: string; mime: string }>(uploadUrl, form);
        const media = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm))$/.test(saved.mime);
        const name = mdLabel(media ? saved.name.replace(/\.\w+$/, '') : saved.name);
        block(`${media ? '!' : ''}[${name}](${fileUrl(saved.id, media ? saved.mime : '')})`);
      } catch (e) {
        say((e as Error).message);
      }
      setLoading((n) => n - 1);
    }
  };
  const choose = (accept: string) => { file.current!.accept = accept; file.current!.click(); };
  const open = (kind: 'link' | 'video') => { const [a, b, s] = picked(); spot.current = [a, b]; setAsk({ kind, label: s }); };
  const paste = (e: ClipboardEvent) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); void upload(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `${tr('Снимок⟨экрана⟩')} ${new Date().toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-')}${i ? ` ${i}` : ''}.png`, { type: f.type })))); } };
  const button = (name: string, icon: ReactNode, run: () => void) => <IconButton label={name} onClick={run} onMouseDown={(e) => e.preventDefault()}>{icon}</IconButton>;
  return (
    <div className="kb-editor" data-look={look}>
      <div className="kb-tools" role="toolbar" aria-label={tr('Вставить')}>
        <div className="kb-buttons">
          {button(tr('Заголовок⟨в тексте⟩'), <Heading2 size={18} />, () => start(() => '## ', /^\s{0,3}#{1,6}\s+/))}
          {button(tr('Жирный'), <Bold size={18} />, bold)}
          {button(tr('Список'), <List size={18} />, () => start(() => '- ', /^\s*[-*]\s+(?!\[)/))}
          {button(tr('Список по номерам'), <ListOrdered size={18} />, () => start((i) => `${i + 1}. `, /^\s*\d+[.)]\s+/))}
          {button(tr('Список проверки'), <ListChecks size={18} />, () => start(() => '- [ ] ', /^\s*[-*]\s+\[[ xX]\]\s+/))}
          {button(tr('Таблица'), <Table2 size={18} />, () => block(`| ${tr('Что')} | ${tr('Сколько')} |\n| --- | --- |\n|  |  |\n|  |  |`))}
          {button(tr('Ссылка'), <Link2 size={18} />, () => open('link'))}
          {button(tr('Картинка'), <ImageIcon size={18} />, () => choose('image/png,image/jpeg,image/webp,image/gif,image/avif'))}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Видео')} title={tr('Видео')}><Video size={18} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="start" sideOffset={4} onCloseAutoFocus={(e) => e.preventDefault()}>
                <DropdownMenu.Item className="menu-item" onSelect={() => open('video')}>{tr('По ссылке с YouTube или Vimeo')}</DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => choose('video/mp4,video/webm')}>{tr('Файлом, MP4 или WebM до 25 МБ')}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {button(tr('Файл'), <FileText size={18} />, () => choose(''))}
          {loading > 0 && <span className="hint" role="status">{tr('Загружаем файл…')}</span>}
        </div>
        <button type="button" className="btn small kb-look" aria-pressed={look === 'read'} onClick={() => setLook(look === 'read' ? 'write' : 'read')}>{look === 'read' ? <><Pencil size={14} /> {tr('Писать')}</> : <><Eye size={14} /> {tr('Как выйдет')}</>}</button>
        {tools}
      </div>
      <div className="kb-panes">
        <textarea ref={box} className="input" aria-label={label} placeholder={tr('Пишите обычный текст. Кнопки сверху добавят заголовок, список, таблицу или картинку')} value={value} onPaste={paste} onChange={(e) => onChange(e.target.value)} />
        <div className="kb-preview" aria-label={tr('Как выйдет')}>{value.trim() ? <PageText text={value} links={links} /> : <p className="hint">{tr('Здесь видно, как текст увидят читатели')}</p>}</div>
      </div>
      <input ref={file} type="file" hidden multiple onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ''; }} />
      {ask && <LinkWindow ask={ask} onClose={() => setAsk(null)} onPut={(md) => { setAsk(null); setTimeout(() => put(md, ...spot.current)); }} />}
    </div>
  );
}
