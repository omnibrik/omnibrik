// Правка статьи. Черновик сохраняется сам. Если его тем временем изменил другой, обе правки соединяются на глазах у человека.
import { ArrowLeft } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, mergeTexts, type KbArticle, type KbDraft, type KbReaders, type KbTree } from '@crm/shared/knowledge';
import { api, ApiFail, refresh, useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Dialog, Empty, IconButton, Loading, Radios } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Diff } from './Diff';
import { MarkdownEditor } from './MarkdownEditor';

interface Page { title: string; text: string }
interface Copy extends Page { rev: number; base: Page }
type State = 'saved' | 'dirty' | 'saving' | 'failed';
const same = (a: Page, b: Page) => a.title === b.title && a.text === b.text;
/** Копия в браузере живёт только пока правка не дошла до сервера: обрыв связи и закрытая вкладка её не теряют. */
const store = (key: string) => ({
  read: (): Copy | null => { try { return JSON.parse(localStorage.getItem(key) ?? 'null') as Copy | null; } catch { return null; } },
  write: (c: Copy) => { try { localStorage.setItem(key, JSON.stringify(c)); } catch { /* Места в браузере нет: останется черновик на сервере. */ } },
  drop: () => localStorage.removeItem(key),
});

function Publish({ a, page, onClose, onPublish, busy }: { a: KbArticle; page: Page; onClose: () => void; onPublish: (again: boolean) => void; busy: boolean }) {
  const { data } = useGet<KbReaders>(`/knowledge/articles/${a.id}/readers`);
  const [again, setAgain] = useState<'no' | 'yes'>('no');
  const people = data?.people.filter((p) => p.state !== 'closed').length ?? 0;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={a.publishes ? tr('Опубликовать правку') : tr('Отправить правку на проверку')}>
      <Diff before={a} after={page} />
      {a.publishes && people > 0 && (
        <Radios label={tr('Просить ли прочитать снова')} value={again} onChange={setAgain}
          options={[{ value: 'no', label: tr('Мелкая правка'), hint: tr('Кто уже прочитал, тому читать снова не нужно') }, { value: 'yes', label: tr('Смысл изменился'), hint: tr('Попросим прочитать снова: {n} {n|человек|человека|человек}', { n: people }) }]} />
      )}
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="button" className="btn primary" disabled={busy || !data} onClick={() => onPublish(again === 'yes')}>{a.publishes ? tr('Опубликовать') : tr('Отправить на проверку')}</button></div>
    </Dialog>
  );
}

/** Чужая правка пришла, пока человек писал. Ничего не решаем за него: показываем, что сделал другой, и три исхода. */
function Clash({ base, mine, theirs, onPick, onClose }: { base: Page; mine: Page; theirs: KbDraft; onPick: (page: Page, how: 'join' | 'mine' | 'theirs') => void; onClose: () => void }) {
  const name = useDirectory().user(theirs.by)?.name;
  const merged = useMemo(() => mergeTexts(base.text, mine.text, theirs.text), [base.text, mine.text, theirs.text]);
  const joined = { title: mine.title === base.title ? theirs.title : mine.title, text: merged.text };
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={tr('Статью сохранил кто-то ещё')} about={name ? tr('Пока вы писали, черновик сохранили под именем: {name}. Ваш текст на месте.', { name }) : tr('Пока вы писали, черновик сохранили из другого места. Ваш текст на месте.')}>
      <h3 className="kb-h3">{tr('Что изменили там')}</h3>
      <Diff before={base} after={theirs} />
      <p>{merged.clashes ? tr('Обе правки задели одни и те же места: {n}. После соединения там останутся оба варианта подряд, лишний уберёте сами.', { n: merged.clashes }) : tr('Правки в разных местах: соединятся без потерь.')}</p>
      <div className="dialog-actions kb-three">
        <button type="button" className="btn" onClick={() => onPick(theirs, 'theirs')}>{tr('Взять новую, мою убрать')}</button>
        <button type="button" className="btn" onClick={() => onPick(mine, 'mine')}>{tr('Оставить мою')}</button>
        <button type="button" className="btn primary" onClick={() => onPick(joined, 'join')}>{tr('Соединить обе')}</button>
      </div>
      <p className="hint">{tr('«Оставить мою» запишет ваш текст поверх. Новый останется в прошлых редакциях, его можно вернуть.')}</p>
    </Dialog>
  );
}

function Editor({ a, tree }: { a: KbArticle; tree: KbTree }) {
  const me = useMe();
  const [, go] = useLocation();
  const copy = useMemo(() => store(`crm-kb:${me.id}:${a.id}`), [me.id, a.id]);
  const [first] = useState(() => { const c = copy.read(); return c && !same(c, a.draft!) ? c : null; });
  const [page, setPage] = useState<Page>(first ?? { title: a.draft!.title, text: a.draft!.text });
  const [state, setState] = useState<State>(first ? 'dirty' : 'saved');
  const [theirs, setTheirs] = useState<KbDraft | null>(null);
  const [later, setLater] = useState(false);
  const [asking, setAsking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  /** base: редакция на сервере, от которой человек пишет. sent: что отправлено последним. */
  const base = useRef<{ rev: number } & Page>(first ? { rev: first.rev, ...first.base } : { rev: a.draft!.rev, title: a.draft!.title, text: a.draft!.text });
  const sent = useRef<Page>(first ? first.base : page);
  const latest = useRef(page);
  latest.current = page;
  const run = useRef<Promise<boolean> | null>(null);
  const clash = useRef(false);

  const save = async (over = false): Promise<boolean> => {
    if (run.current) await run.current;
    const now = latest.current;
    if (clash.current && !over) return false;
    if (same(now, sent.current) && !over) return true;
    if (!now.title.trim()) { setState('failed'); return false; }
    setState('saving');
    const job = (async () => {
      try {
        const r = await api.put<{ rev: number; text: string }>(`/knowledge/articles/${a.id}/draft`, { title: now.title, text: now.text, rev: base.current.rev, over });
        base.current = { rev: r.rev, title: now.title.trim(), text: r.text };
        sent.current = now;
        const clean = same(latest.current, now);
        if (clean) copy.drop();
        setState(clean ? 'saved' : 'dirty');
        return true;
      } catch (e) {
        if (e instanceof ApiFail && e.code === 'edited') {
          const fresh = await api.get<KbArticle>(`/knowledge/articles/${a.id}`).catch(() => null);
          if (fresh?.draft) { clash.current = true; setTheirs(fresh.draft); }
          setState('dirty');
        } else {
          setState('failed');
          if (!(e instanceof ApiFail && e.status === 0)) say((e as Error).message);
        }
        return false;
      }
    })();
    run.current = job;
    const ok = await job;
    run.current = null;
    return ok;
  };
  const saving = useRef(save);
  saving.current = save;

  useEffect(() => {
    if (same(page, sent.current)) return;
    copy.write({ ...page, rev: base.current.rev, base: { title: base.current.title, text: base.current.text } });
    setState((s) => (s === 'saving' ? s : 'dirty'));
    const timer = setTimeout(() => void saving.current(), 1200);
    return () => clearTimeout(timer);
  }, [page, copy]);
  // Связь пропала: пробуем снова, пока не получится.
  useEffect(() => {
    if (state !== 'failed' || !page.title.trim()) return;
    const timer = setTimeout(() => void saving.current(), 6000);
    return () => clearTimeout(timer);
  }, [state, page]);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => { if (!same(latest.current, sent.current)) e.preventDefault(); };
    window.addEventListener('beforeunload', leave);
    return () => { window.removeEventListener('beforeunload', leave); void saving.current(); };
  }, []);
  // Статью сохранил другой: второй узнаёт об этом сразу, а не когда нажмёт «Сохранить».
  const live = a.draft!;
  useEffect(() => {
    if (live.rev <= base.current.rev || run.current || clash.current) return;
    if (same(latest.current, sent.current)) {
      const next = { title: live.title, text: live.text };
      base.current = { rev: live.rev, ...next };
      sent.current = next;
      if (!same(next, latest.current)) { setPage(next); say(tr('Статью сохранил кто-то ещё, текст обновился')); }
    } else {
      clash.current = true;
      setTheirs(live);
    }
  }, [live.rev]);

  const pick = (next: Page, how: 'join' | 'mine' | 'theirs') => {
    const t = theirs!;
    const over = how === 'mine';
    base.current = { rev: over ? base.current.rev : t.rev, title: t.title, text: t.text };
    sent.current = { title: t.title, text: t.text };
    clash.current = false;
    latest.current = { title: next.title, text: next.text };
    setPage(latest.current);
    setTheirs(null);
    setLater(false);
    if (how === 'theirs') { copy.drop(); setState('saved'); } else void save(over);
  };
  const publish = async (again: boolean) => {
    setPublishing(true);
    try {
      if (await save()) {
        const r = await api.post<{ asked: boolean }>(`/knowledge/articles/${a.id}/publish`, { rev: base.current.rev, again });
        await refresh('/knowledge');
        go(articleUrl(a.id));
        say(r.asked ? tr('Статья отправлена на проверку') : tr('Статья опубликована'));
      }
    } catch (e) {
      if (e instanceof ApiFail && e.code === 'edited') void refresh('/knowledge');
      say((e as Error).message);
    }
    setAsking(false);
    setPublishing(false);
  };
  const links = useMemo(() => ({ ...Object.fromEntries(tree.articles.map((x) => [x.id, x.title])), ...a.links }), [tree.articles, a.links]);
  const changed = a.version === null || !same(page, a);
  const words: Record<State, string> = theirs ? { saved: '', dirty: tr('Ждёт вашего решения'), saving: '', failed: '' } : { saved: tr('Черновик сохранён'), dirty: tr('Сохраняем…'), saving: tr('Сохраняем…'), failed: page.title.trim() ? tr('Не сохранено. Текст цел, пробуем снова') : tr('Напишите название, иначе не сохранить') };
  return (
    <div className="kb-edit">
      <header>
        <span className="kb-back-edit"><IconButton label={tr('К статье')} onClick={() => void save().then(() => refresh('/knowledge')).then(() => go(articleUrl(a.id)))}><ArrowLeft size={18} /></IconButton></span>
        <input className="input kb-title" aria-label={tr('Название статьи')} placeholder={tr('Название статьи')} maxLength={200} value={page.title} onChange={(e) => setPage({ ...page, title: e.target.value })} />
        <small className="hint" role="status" data-failed={state === 'failed' || undefined}>{words[state]}</small>
        <button type="button" className="btn primary" disabled={!changed || publishing || !page.title.trim()} onClick={() => (a.version === null ? void publish(false) : void save().then((ok) => ok && setAsking(true)))}>{a.publishes ? tr('Опубликовать') : tr('Отправить на проверку')}</button>
      </header>
      {theirs && later && <div className="kb-note" data-warn><p>{tr('Черновик сохранили в другом месте, поэтому ваша правка пока лежит только в этом браузере.')}</p><button type="button" className="btn small" onClick={() => setLater(false)}>{tr('Посмотреть и решить')}</button></div>}
      <MarkdownEditor value={page.text} onChange={(text) => setPage((p) => ({ ...p, text }))} label={tr('Текст статьи')} uploadUrl={`/knowledge/articles/${a.id}/files`} links={links} />
      {asking && <Publish a={a} page={page} busy={publishing} onClose={() => setAsking(false)} onPublish={(again) => void publish(again)} />}
      {theirs && !later && <Clash base={base.current} mine={page} theirs={theirs} onPick={pick} onClose={() => setLater(true)} />}
    </div>
  );
}
export function Edit({ id, tree }: { id: string; tree: KbTree }) {
  const { data: a, error } = useGet<KbArticle>(`/knowledge/articles/${id}`);
  if (error && !a) return <Empty title={tr('Статья недоступна')} text={error.message} />;
  if (!a) return <Loading />;
  if (!a.write || !a.draft) return <Empty title={tr('Менять эту статью вам не разрешено')} text={tr('Право писать даёт тот, кто управляет базой знаний.')} />;
  return <Editor key={id} a={a} tree={tree} />;
}
