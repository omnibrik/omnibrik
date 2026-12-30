// Слева: поиск, разделы и статьи деревом.
import { ChevronRight, Download, FolderPlus, FolderUp, MoreHorizontal, Plus, Search } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useDeferredValue, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, HIT, type KbHit, type KbSection, type KbTree } from '@crm/shared/knowledge';
import { api, refresh, useGet, useSend } from '../../app/api';
import { Dialog, Loading, Picker, TextField } from '../../ui/kit';
import { say } from '../../ui/toast';
import { branches, moved, sectionOptions, type Branch } from './data';
import { FolderUpload } from './Folder';
import { SectionForm } from './SectionForm';

const FOLDED = 'crm-kb-folded';
const saved = (): string[] => { try { const x: unknown = JSON.parse(localStorage.getItem(FOLDED) ?? '[]'); return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };

/** Найденное место. Совпадения отмечены служебными знаками, а не разметкой: вставить свою вёрстку текст статьи не может. */
export function Place({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  for (const [i, piece] of text.split(HIT[0]).entries()) {
    const [hit, rest] = i ? piece.split(HIT[1]) : ['', piece];
    if (hit) parts.push(<mark key={i}>{hit}</mark>);
    parts.push(rest ?? '');
  }
  return <>{parts}</>;
}
function Found({ q }: { q: string }) {
  const { data, error } = useGet<KbHit[]>(`/knowledge/search?q=${encodeURIComponent(q)}`, { placeholderData: (old) => old });
  if (error) return <p className="hint pad">{error.message}</p>;
  if (!data) return <Loading />;
  if (!data.length) return <p className="hint pad">{tr('Ничего не нашлось. Попробуйте другие слова: поиск идёт по опубликованным статьям, которые вам открыты.')}</p>;
  return <ul className="kb-found">{data.map((h) => <li key={h.id}><Link href={articleUrl(h.id)}><b>{h.title}</b><small>{h.section}</small><span><Place text={h.place} /></span></Link></li>)}</ul>;
}

type Window = { kind: 'section'; section?: KbSection; parentId?: string | null } | { kind: 'article'; sectionId?: string } | { kind: 'folder'; sectionId?: string } | null;

function NewArticle({ tree, sectionId, onClose }: { tree: KbTree; sectionId?: string; onClose: () => void }) {
  const [, go] = useLocation();
  const options = sectionOptions(tree, (s) => s.write);
  const [section, setSection] = useState<string | null>(sectionId ?? (options.length === 1 ? options[0].value : null));
  const [title, setTitle] = useState('');
  const make = useSend(() => api.post<{ id: string }>('/knowledge/articles', { sectionId: section, title, text: '' }), { refresh: ['/knowledge'], onDone: (r) => { onClose(); go(`${articleUrl(r.id)}/edit`); } });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новая статья')}>
      <form className="form co-form" onSubmit={(e) => { e.preventDefault(); if (!make.isPending) make.mutate(); }}>
        <div className="input-field"><span>{tr('Название')}</span><TextField label={tr('Название')} placeholder={tr('О чём статья')} value={title} onChange={setTitle} />{make.error?.fields.title && <small className="form-error" role="alert">{make.error.fields.title}</small>}</div>
        <div className="input-field"><span>{tr('Раздел')}</span><Picker required label={tr('Раздел')} value={section ? [section] : []} options={options} onChange={([id]) => setSection(id ?? null)} /></div>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={!title.trim() || !section || make.isPending}>{tr('Начать писать')}</button></div>
      </form>
    </Dialog>
  );
}

export function Tree({ tree, open }: { tree: KbTree; open?: string }) {
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const [folded, setFolded] = useState(saved);
  const [win, setWin] = useState<Window>(null);
  const list = branches(tree);
  const writes = tree.sections.some((s) => s.write);
  const fold = (id: string) => { const next = folded.includes(id) ? folded.filter((x) => x !== id) : [...folded, id]; setFolded(next); localStorage.setItem(FOLDED, JSON.stringify(next)); };
  const order = (ids: string[] | null) => ids && void api.put('/knowledge/sections/order', { ids }).then(() => refresh('/knowledge'), (e: Error) => say(e.message));
  const remove = useSend((s: KbSection) => api.del(`/knowledge/sections/${s.id}`), { refresh: ['/knowledge'], onDone: (_, s) => say(tr('Раздел «{name}» удалён', { name: s.name }), () => void api.post(`/knowledge/sections/${s.id}/restore`).then(() => refresh('/knowledge'), (e: Error) => say(e.message))) });
  const branch = (b: Branch, peers: Branch[]): ReactNode => {
    const shut = folded.includes(b.id);
    const item = (name: string, run: () => void) => <DropdownMenu.Item className="menu-item" onSelect={run}>{name}</DropdownMenu.Item>;
    return (
      <li key={b.id}>
        <div className="kb-section">
          <button type="button" aria-expanded={!shut} onClick={() => fold(b.id)}><ChevronRight size={15} aria-hidden="true" /><span>{b.name}</span></button>
          {(b.write || tree.manages) && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Раздел «{name}»: действия', { name: b.name })}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                  {b.write && item(tr('Новая статья'), () => setWin({ kind: 'article', sectionId: b.id }))}
                  {b.write && item(tr('Новый раздел внутри'), () => setWin({ kind: 'section', parentId: b.id }))}
                  {tree.manages && item(tr('Настроить раздел и доступ'), () => setWin({ kind: 'section', section: b }))}
                  {tree.manages && moved(peers, b.id, -1) && item(tr('Переставить выше'), () => order(moved(peers, b.id, -1)))}
                  {tree.manages && moved(peers, b.id, 1) && item(tr('Переставить ниже'), () => order(moved(peers, b.id, 1)))}
                  {b.write && item(tr('Загрузить статьи папкой'), () => setWin({ kind: 'folder', sectionId: b.id }))}
                  <DropdownMenu.Item className="menu-item" asChild><a href={`/api/knowledge/folder?section=${b.id}`} download>{tr('Выгрузить папкой')}</a></DropdownMenu.Item>
                  {tree.manages && item(tr('Удалить раздел'), () => remove.mutate(b))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>
        {!shut && (
          <ul>
            {b.children.map((c) => branch(c, b.children))}
            {b.articles.map((a) => <li key={a.id}><Link href={articleUrl(a.id)} className="kb-item" aria-current={a.id === open ? 'page' : undefined}><span>{a.title}</span>{(a.draft || a.changed) && <small>{a.draft ? tr('Черновик') : tr('Есть правка')}</small>}</Link></li>)}
            {!b.children.length && !b.articles.length && <li className="hint kb-nothing">{tr('Статей пока нет')}</li>}
          </ul>
        )}
      </li>
    );
  };
  return (
    <section className="kb-tree" aria-label={tr('Разделы и статьи')}>
      <header>
        <h1>{tr('База знаний')}</h1>
        {(writes || tree.manages) && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="btn small"><Plus size={15} /> {tr('Добавить')}</button></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                {writes && <DropdownMenu.Item className="menu-item" onSelect={() => setWin({ kind: 'article' })}><Plus size={16} /> {tr('Статья⟨базы знаний⟩')}</DropdownMenu.Item>}
                {tree.manages && <DropdownMenu.Item className="menu-item" onSelect={() => setWin({ kind: 'section', parentId: null })}><FolderPlus size={16} /> {tr('Раздел')}</DropdownMenu.Item>}
                <DropdownMenu.Item className="menu-item" onSelect={() => setWin({ kind: 'folder' })}><FolderUp size={16} /> {tr('Загрузить папкой')}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
        {tree.articles.length > 0 && <a href="/api/knowledge/folder" download className="icon-btn" aria-label={tr('Выгрузить всё папкой')} title={tr('Выгрузить всё папкой')}><Download size={17} /></a>}
      </header>
      <label className="kb-search"><Search size={16} /><input className="input" type="search" aria-label={tr('Найти в базе знаний')} placeholder={tr('Найти в статьях')} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <div className="kb-scroll">
        {q ? <Found q={q} /> : list.length ? <ul className="kb-branches">{list.map((b) => branch(b, list))}</ul> : <p className="hint pad">{tr('Разделов пока нет.')}</p>}
      </div>
      {win?.kind === 'section' && <SectionForm tree={tree} section={win.section} parentId={win.parentId} onClose={() => setWin(null)} />}
      {win?.kind === 'article' && <NewArticle tree={tree} sectionId={win.sectionId} onClose={() => setWin(null)} />}
      {win?.kind === 'folder' && <FolderUpload tree={tree} sectionId={win.sectionId} onClose={() => setWin(null)} />}
    </section>
  );
}
