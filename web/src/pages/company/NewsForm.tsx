// Объявление: текст, кому, когда выйдет и нужно ли подтверждение.
import { useState, type FormEvent } from 'react';
import { EVERYONE, NOBODY, type Audience, type NewsItem, type NewsScope } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useSend } from '../../app/api';
import { Dialog, Radios, TextField, Toggle } from '../../ui/kit';
import { MarkdownEditor } from '../knowledge/MarkdownEditor';
import { AudiencePick } from './Audience';

type When = 'now' | 'later' | 'draft';
/** Значение поля даты и времени в часах этого компьютера. */
const local = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function NewsForm({ item, scope, onClose }: { item?: NewsItem; scope: NewsScope; onClose: (id?: string) => void }) {
  const out = item?.state === 'published';
  const [title, setTitle] = useState(item?.title ?? '');
  const [text, setText] = useState(item?.text ?? '');
  const [audience, setAudience] = useState<Audience>(item?.audience ?? (scope.all ? EVERYONE : { ...NOBODY, teams: scope.teams.length === 1 ? scope.teams : [] }));
  const [flags, setFlags] = useState({ pinned: item?.pinned ?? false, must: item?.must ?? false, reactions: item?.reactionsOn ?? true, comments: item?.commentsOn ?? true });
  // Автор просил выпустить: форма сразу стоит на том, о чём он просил.
  const wanted = item?.publishAt ?? item?.asked?.at;
  const [when, setWhen] = useState<When>(item ? (wanted ? 'later' : item.asked ? 'now' : 'draft') : 'now');
  const [at, setAt] = useState(() => local(wanted ? new Date(wanted) : new Date(new Date().setHours(new Date().getHours() + 1, 0, 0, 0))));
  const [again, setAgain] = useState(false);
  const save = useSend(() => {
    const body = { title, text, audience, ...flags, ...(out ? {} : { when: when === 'later' ? new Date(at).toISOString() : when }) };
    return item ? api.patch<{ id?: string }>(`/news/${item.id}`, { ...body, rev: item.rev, again }) : api.post<{ id?: string }>('/news', body);
  }, { refresh: ['/news', '/company/unread'], done: out ? tr('Сохранено') : scope.check && when !== 'draft' ? tr('Отправлено на проверку') : when === 'now' ? tr('Объявление вышло') : when === 'later' ? tr('Объявление выйдет в назначенное время') : tr('Черновик сохранён'), onDone: (r) => onClose(item?.id ?? r.id) });
  const errors = save.error?.fields ?? {};
  const error = (k: string) => errors[k] && <small className="form-error" role="alert">{errors[k]}</small>;
  const submit = (e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); };
  const flag = (k: keyof typeof flags, name: string) => <Toggle on={flags[k]} onChange={(on) => setFlags({ ...flags, [k]: on })}>{name}</Toggle>;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? tr('Изменить объявление') : tr('Новое объявление')}>
      <form className="form co-form" onSubmit={submit}>
        <div className="input-field"><span>{tr('Заголовок')}</span><TextField label={tr('Заголовок')} value={title} onChange={setTitle} />{error('title')}</div>
        <div className="input-field kb-small"><span>{tr('Текст')}</span><MarkdownEditor label={tr('Текст объявления')} value={text} onChange={setText} uploadUrl="/news/files" />{error('text')}</div>
        <div className="input-field co-audience"><span>{tr('Кому')}</span><AudiencePick label={tr('Кому')} value={audience} onChange={setAudience} all={scope.all} teams={scope.all ? undefined : scope.teams} />{error('audience')}</div>
        <div className="co-flags">
          {flag('must', tr('Важное: просить подтвердить, что прочитали'))}
          {flag('pinned', tr('Закрепить сверху'))}
          {flag('reactions', tr('Разрешить отклики'))}
          {flag('comments', tr('Разрешить комментарии'))}
        </div>
        {out ? <Toggle on={again} onChange={setAgain}>{flags.must ? tr('Сообщить всем снова и попросить подтвердить ещё раз') : tr('Сообщить всем снова')}</Toggle> : (
          <div className="input-field"><span>{tr('Когда выйдет')}</span>{scope.check && <small className="hint">{tr('Сначала его прочитает тот, кто ведёт объявления. Он и опубликует.')}</small>}
            <Radios<When> label={tr('Когда выйдет')} value={when} onChange={setWhen} options={[{ value: 'now', label: tr('Сразу') }, { value: 'later', label: tr('В назначенное время') }, { value: 'draft', label: tr('Пока черновик'), hint: tr('Видите только вы и те, кто ведёт объявления') }].map((o) => (scope.check && o.value === 'now' ? { ...o, label: tr('Как только проверят') } : o)) as { value: When; label: string; hint?: string }[]}
              extra={{ later: <input type="datetime-local" max={`${LAST_DAY}T23:59`} className="input" aria-label={tr('Дата и время выхода')} value={at} min={local(new Date())} onChange={(e) => setAt(e.target.value)} /> }} />{error('when')}</div>
        )}
        <div className="dialog-actions"><button type="button" className="btn" onClick={() => onClose()}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={save.isPending || !title.trim() || (when === 'later' && !out && !at)}>{out || when === 'draft' ? tr('Сохранить') : scope.check ? tr('Отправить на проверку') : when === 'later' ? tr('Запланировать') : tr('Опубликовать')}</button></div>
      </form>
    </Dialog>
  );
}
