// «Как это сделать»: инструкция процесса и шага на странице задачи.
import './talk.css';
import { ChevronDown, Play } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { Guide } from '@crm/shared/process';
import type { TaskDetail, TaskLearning } from '@crm/shared/runtime';
import { videoEmbed, type MyLearning } from '@crm/shared/talk';
import { api, refresh, useGet, useSend } from '../../app/api';
import { Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Markdown } from './Markdown';

// Статья тянет за собой страницу базы знаний: в задаче без статей она не нужна.
const ArticlePart = lazy(() => import('../knowledge/ArticlePart'));

/** До нажатия с YouTube и Vimeo ничего не загружается. */
export function Video({ url }: { url: string }) {
  const [on, setOn] = useState(false);
  const src = videoEmbed(url);
  if (!src) return null;
  const site = src.includes('vimeo') ? 'Vimeo' : 'YouTube';
  return on
    ? <iframe className="guide-video" src={`${src}?autoplay=1`} title={tr('Видео')} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" />
    : <button type="button" className="guide-video" onClick={() => setOn(true)}><Play size={22} /><span>{tr('Смотреть видео')}<small>{tr('Откроется проигрыватель {site}', { site })}</small></span></button>;
}

export function GuideView({ guide }: { guide: Guide }) {
  const checks = guide.checks.filter((c) => c.trim());
  return (
    <div className="guide">
      {guide.blocks.map((b) => {
        if (b.kind === 'text') return b.text.trim() && <Markdown key={b.id} text={b.text} />;
        if (b.kind === 'video') return <Video key={b.id} url={b.url} />;
        if (b.kind === 'article') return b.articleId && <Suspense key={b.id} fallback={null}><ArticlePart id={b.articleId} /></Suspense>;
        if (!b.file) return null;
        return (
          <figure key={b.id}>
            {b.kind === 'image' ? <a href={`/api/files/${b.file}`} target="_blank" rel="noreferrer"><img src={`/api/files/${b.file}`} alt={b.caption || tr('Картинка к инструкции')} loading="lazy" /></a> : <video controls preload="metadata" src={`/api/files/${b.file}`} aria-label={b.caption || tr('Видео')} />}
            {b.caption && <figcaption>{b.caption}</figcaption>}
          </figure>
        );
      })}
      {checks.length > 0 && (
        <section>
          <h4>{tr('Проверь себя')}</h4>
          {/* Отметки только для себя: никуда не отправляются. */}
          <ul className="guide-checks">{checks.map((c, i) => <li key={i}><label><input type="checkbox" /> <span>{c}</span></label></li>)}</ul>
        </section>
      )}
    </div>
  );
}

function Part({ part, taskId }: { part: TaskLearning['parts'][number]; taskId: string }) {
  const { stepId, guide } = part;
  const must = guide.must && !part.read;
  const [open, setOpen] = useState(must || !part.folded);
  const fold = (next: boolean) => {
    setOpen(next);
    void api.put('/learning/fold', { taskId, stepId, folded: !next }).catch((e: Error) => say(e.message));
  };
  const read = useSend(() => api.post('/learning/read', { taskId, stepId, rev: guide.rev }), { refresh: ['/tasks', '/learning'], onDone: () => setOpen(false) });
  return (
    <section className="tk-block guide-part">
      <h2>
        <button type="button" aria-expanded={open} disabled={must} onClick={() => fold(!open)}>
          {stepId ? tr('Как это сделать') : tr('Об этом процессе')} {!must && <ChevronDown size={18} />}
        </button>
      </h2>
      {must && <p className="guide-must">{tr('Прочитайте перед работой. Форма задачи откроется после кнопки «Понятно» внизу инструкции.')}</p>}
      {open && <GuideView guide={guide} />}
      {open && !part.read && <button type="button" className={must ? 'btn primary fit' : 'btn fit'} disabled={read.isPending} onClick={() => read.mutate(undefined, { onError: (e) => { if (e.status === 409) void refresh('/tasks'); } })}>{tr('Понятно')}</button>}
    </section>
  );
}

export function HowTo({ task }: { task: TaskDetail }) {
  const off = useSend(() => api.put<MyLearning>('/learning/me', { on: false }), {
    refresh: ['/tasks', '/learning'],
    onDone: () => say(tr('Обучение выключено. Включить его можно в профиле'), () => void api.put('/learning/me', { on: true }).then(() => refresh('/tasks', '/learning'), (e: Error) => say(e.message))),
  });
  if (!task.learning) return null;
  return (
    <div className="guide-parts">
      {task.learning.parts.map((p) => <Part key={`${p.stepId}:${p.guide.rev}:${p.read}`} part={p} taskId={task.id} />)}
      {!task.learning.locked && <button type="button" className="link" disabled={off.isPending} onClick={() => off.mutate()}>{tr('Больше не показывать обучение')}</button>}
    </div>
  );
}

/** Переключатель в профиле. */
export function LearningToggle() {
  const { data } = useGet<MyLearning>('/learning/me');
  const save = useSend((on: boolean) => api.put('/learning/me', { on }), { refresh: ['/tasks', '/learning'], done: tr('Сохранено') });
  if (!data) return null;
  return (
    <section className="people-section">
      <h2>{tr('Обучение')}</h2>
      <Toggle on={data.on} onChange={(on) => !save.isPending && save.mutate(on)}>{tr('Показывать «Как это сделать» в задачах')}</Toggle>
      <p className="hint">{tr('Инструкции, которые нужно прочитать перед первой задачей, показываются всегда.')}</p>
    </section>
  );
}
