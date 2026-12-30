// Статья: чтение, «Прочитал» и действия того, кто пишет.
import { ArrowLeft, Check, MoreHorizontal, Pencil } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, type KbArticle, type KbTree } from '@crm/shared/knowledge';
import { api, refresh, useOne, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, IconButton, Loading, Picker, Select } from '../../ui/kit';
import { say } from '../../ui/toast';
import { dayText, moved, pathOf, sectionOptions } from './data';
import { dueText } from './Duties';
import { Readers } from './Readers';
import { SendBack } from './SendBack';
import { PageText } from './Text';
import { Versions } from './Versions';

const MONTHS = ['1', '3', '6', '12', '24'];
function Details({ a, tree, onClose }: { a: KbArticle; tree: KbTree; onClose: () => void }) {
  const d = useDirectory();
  const [sectionId, setSection] = useState(a.sectionId);
  const [ownerId, setOwner] = useState(a.ownerId);
  const [months, setMonths] = useState(String(a.reviewMonths ?? 'never'));
  const known = a.reviewMonths && !MONTHS.includes(String(a.reviewMonths)) ? [String(a.reviewMonths), ...MONTHS] : MONTHS;
  const save = useSend(() => api.patch(`/knowledge/articles/${a.id}`, { sectionId, ownerId, reviewMonths: months === 'never' ? null : Number(months) }), { refresh: ['/knowledge'], done: tr('Сохранено'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Раздел и ответственный')}>
      <form className="form co-form" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <div className="input-field"><span>{tr('Раздел')}</span><Picker required label={tr('Раздел')} value={[sectionId]} options={sectionOptions(tree, (s) => s.write)} onChange={([id]) => setSection(id)} />{sectionId !== a.sectionId && <small className="hint">{tr('Читать статью будут те, кому открыт новый раздел')}</small>}</div>
        <div className="input-field"><span>{tr('Кто отвечает за статью')}</span><Picker label={tr('Кто отвечает за статью')} placeholder={tr('Не выбран')} value={ownerId ? [ownerId] : []} options={d.users.filter((u) => u.active && !u.agent).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name }))} onChange={([id]) => setOwner(id ?? null)} />{save.error?.fields.ownerId && <small className="form-error" role="alert">{save.error.fields.ownerId}</small>}</div>
        <div className="input-field"><span>{tr('Проверять, не устарела ли')}</span><Select label={tr('Проверять, не устарела ли')} value={months} onChange={setMonths} options={[{ value: 'never', label: tr('Не напоминать') }, ...known.map((m) => ({ value: m, label: tr('Раз в {n} {n|месяц|месяца|месяцев}', { n: Number(m) }) }))]} /><small className="hint">{tr('Напоминание придёт ответственному, а без него тем, кто управляет базой знаний')}</small></div>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

export function Article({ id, tree }: { id: string; tree: KbTree }) {
  const d = useDirectory();
  const [, go] = useLocation();
  const { data: a, error } = useOne<KbArticle>(`/knowledge/articles/${id}`);
  const [win, setWin] = useState<'versions' | 'readers' | 'details' | 'back' | null>(null);
  const read = useSend(() => api.post(`/knowledge/articles/${id}/read`, { version: a!.version }), { refresh: ['/knowledge', '/me'], done: tr('Отмечено: статья прочитана') });
  const checked = useSend(() => api.post(`/knowledge/articles/${id}/checked`), { refresh: ['/knowledge'], done: tr('Отмечено. Напомним снова через тот же срок') });
  const restore = useSend(() => api.post(`/knowledge/articles/${id}/restore`), { refresh: ['/knowledge'], done: tr('Статья вернулась') });
  const drop = useSend(() => api.del(`/knowledge/articles/${id}`), { refresh: ['/knowledge'], onDone: () => { go('/knowledge'); say(tr('Статья удалена'), () => restore.mutate(undefined, { onSuccess: () => go(articleUrl(id)) })); } });
  if (error && !a) return <Empty title={tr('Статья недоступна')} text={error.message}><Link href="/knowledge" className="btn">{tr('К базе знаний')}</Link></Empty>;
  if (!a) return <Loading />;
  const peers = tree.articles.filter((x) => x.sectionId === a.sectionId);
  const order = (ids: string[] | null) => ids && void api.put(`/knowledge/sections/${a.sectionId}/articles`, { ids }).then(() => refresh('/knowledge'), (e: Error) => say(e.message));
  const draft = a.version === null;
  const changed = !draft && !!a.draft && (a.draft.title !== a.title || a.draft.text !== a.text);
  const shown = draft ? (a.draft?.text ?? '') : a.text;
  const old = a.write && a.reviewOn && a.reviewOn <= new Date().toLocaleDateString('sv-SE');
  const item = (name: string, run: () => void) => <DropdownMenu.Item className="menu-item" onSelect={run}>{name}</DropdownMenu.Item>;
  return (
    <article className="kb-article">
      <header className="kb-head">
        <div className="kb-top">
          <span className="kb-back"><IconButton label={tr('К разделам')} onClick={() => go('/knowledge')}><ArrowLeft size={18} /></IconButton></span>
          <p className="hint kb-path">{pathOf(tree, a.sectionId).map((s) => s.name).join(' / ')}</p>
          {a.write && !a.archived && (
            <span className="kb-acts">
              <Link href={`${articleUrl(id)}/edit`} className="btn"><Pencil size={15} /> {tr('Править')}</Link>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={18} /></button></DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                    {item(tr('Обязательное чтение'), () => setWin('readers'))}
                    {item(tr('Прошлые редакции'), () => setWin('versions'))}
                    {item(tr('Раздел и ответственный'), () => setWin('details'))}
                    {moved(peers, id, -1) && item(tr('Переставить выше'), () => order(moved(peers, id, -1)))}
                    {moved(peers, id, 1) && item(tr('Переставить ниже'), () => order(moved(peers, id, 1)))}
                    {item(tr('Удалить'), () => drop.mutate())}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </span>
          )}
        </div>
        <h1>{a.title}</h1>
        <p className="hint">{draft ? tr('Черновик: читатели его не видят') : tr('Обновлена {date}', { date: dayText(a.publishedAt!) })}{a.ownerId && d.user(a.ownerId) && <>. {tr('Отвечает {name}', { name: d.user(a.ownerId)!.name })}</>}</p>
      </header>
      {a.archived && <div className="kb-note"><p>{tr('Статья удалена. Читатели её не видят.')}</p><button type="button" className="btn small" disabled={restore.isPending} onClick={() => restore.mutate()}>{tr('Вернуть')}</button></div>}
      {a.asked && !a.archived && (
        <div className="kb-note">
          <p>{tree.manages ? (a.asked.by && d.user(a.asked.by) ? tr('Статья ждёт вашей проверки. Автор: {name}.', { name: d.user(a.asked.by)!.name }) : tr('Статья ждёт вашей проверки.')) : tr('Статья на проверке. Когда её опубликуют или вернут, автору придёт уведомление.')}</p>
          {tree.manages && <button type="button" className="btn small" onClick={() => setWin('back')}>{tr('Вернуть автору')}</button>}
          {tree.manages && <Link href={`${articleUrl(id)}/edit`} className="btn small primary">{tr('Проверить и опубликовать')}</Link>}
        </div>
      )}
      {changed && !a.asked && <div className="kb-note"><p>{tr('Есть неопубликованная правка. Читатели видят прежний текст.')}</p><Link href={`${articleUrl(id)}/edit`} className="btn small">{tr('Открыть правку')}</Link></div>}
      {old && <div className="kb-note" data-warn><p>{tr('Пора проверить, всё ли в статье ещё верно.')}</p><button type="button" className="btn small" disabled={checked.isPending} onClick={() => checked.mutate()}>{tr('Проверено, всё верно')}</button></div>}
      {a.duty && <div className="kb-note" data-warn={a.duty.late || undefined}><p>{a.duty.again ? tr('Статья изменилась, её нужно прочитать снова.') : tr('Эту статью нужно прочитать.')} {dueText(a.duty)}. {tr('Кнопка «Прочитал» в конце.')}</p></div>}
      {shown.trim() ? <PageText text={shown} links={a.links} /> : <p className="hint">{tr('В статье пока нет текста.')}</p>}
      {a.duty && <footer className="kb-read"><button type="button" className="btn primary" disabled={read.isPending} onClick={() => read.mutate(undefined, { onError: (e) => { if (e.status === 409) void refresh('/knowledge'); } })}><Check size={16} /> {tr('Прочитал')}</button></footer>}
      {!a.duty && a.readAt && <p className="hint kb-read">{tr('Вы отметили статью прочитанной {date}', { date: dayText(a.readAt) })}</p>}
      {win === 'versions' && <Versions a={a} onClose={() => setWin(null)} />}
      {win === 'readers' && <Readers a={a} onClose={() => setWin(null)} />}
      {win === 'details' && <Details a={a} tree={tree} onClose={() => setWin(null)} />}
      {win === 'back' && <SendBack url={`/knowledge/articles/${id}/return`} about={a.title} refresh={['/knowledge']} onClose={() => setWin(null)} />}
    </article>
  );
}
