// Обучение в конструкторе: инструкция шага или процесса, предпросмотр и кто её прочитал.
import './talk.css';
import { ArrowDown, ArrowUp, BookOpen, FileVideo, ImageIcon, Plus, Text, Trash2, Video, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { KbTree } from '@crm/shared/knowledge';
import type { Guide, GuideBlock } from '@crm/shared/process';
import { emptyGuide, guideEmpty, type LearningStats } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, Field, IconButton, Loading, Picker, TextField, Toggle } from '../../ui/kit';
import { uid } from '../processes/model/edit';
import { useStore } from '../processes/store';
import { GuideView } from './HowTo';
import { clock } from './parts';

const NAMES = (): Record<GuideBlock['kind'], string> => ({ text: tr('Текст'), image: tr('Картинка'), video: tr('Видео по ссылке'), videoFile: tr('Видео файлом'), article: tr('Статья базы знаний') });
const ICONS = { text: Text, image: ImageIcon, video: Video, videoFile: FileVideo, article: BookOpen };
const fresh = (kind: GuideBlock['kind']): GuideBlock => {
  const id = uid('g');
  return kind === 'text' ? { id, kind, text: '' } : kind === 'video' ? { id, kind, url: '' } : kind === 'article' ? { id, kind, articleId: null } : { id, kind, file: null, caption: '' };
};
function ArticlePick({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { data } = useGet<KbTree>('/knowledge');
  const options = (data?.articles ?? []).filter((a) => !a.draft).map((a) => ({ value: a.id, label: a.title, hint: data!.sections.find((s) => s.id === a.sectionId)?.name }));
  return (
    <>
      <Picker label={tr('Статья⟨базы знаний⟩')} placeholder={tr('Выберите статью')} value={value ? [value] : []} options={options} onChange={([id]) => onChange(id ?? null)} />
      <p className="hint">{data && !options.length ? tr('Опубликованных статей пока нет. Их пишут в разделе «База знаний».') : tr('Статью увидят те, кому открыт её раздел. Остальным покажем, что она закрыта, без названия.')}</p>
    </>
  );
}

function FilePart({ block, processId, onChange }: { block: Extract<GuideBlock, { kind: 'image' | 'videoFile' }>; processId: string; onChange: (p: { file?: string; caption?: string }, key?: string) => void }) {
  const pick = useRef<HTMLInputElement>(null);
  const image = block.kind === 'image';
  const send = useSend((file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post<{ id: string }>(`/processes/${processId}/guide-files`, form);
  }, { onDone: (f) => onChange({ file: f.id }) });
  return (
    <>
      {block.file && (image ? <img src={`/api/files/${block.file}`} alt={block.caption || tr('Картинка к инструкции')} /> : <video controls preload="metadata" src={`/api/files/${block.file}`} />)}
      <button type="button" className="btn small fit" disabled={send.isPending} onClick={() => pick.current?.click()}>{send.isPending ? tr('Загружаем файл…') : block.file ? tr('Заменить файл') : tr('Выбрать файл')}</button>
      <input ref={pick} type="file" hidden accept={image ? 'image/png,image/jpeg,image/webp,image/gif' : 'video/mp4,video/webm'} onChange={(e) => { const [f] = e.target.files ?? []; if (f) send.mutate(f); e.target.value = ''; }} />
      {!image && <p className="hint">{tr('MP4 или WebM до 25 МБ')}</p>}
      <TextField label={tr('Подпись')} placeholder={tr('Подпись, если нужна')} value={block.caption} onChange={(caption) => onChange({ caption }, `caption-${block.id}`)} />
    </>
  );
}

function Stats({ processId, stepId, onClose }: { processId: string; stepId: string; onClose: () => void }) {
  const d = useDirectory();
  const { data, error } = useGet<LearningStats>(`/processes/${processId}/learning`);
  const steps = [...(data?.steps ?? [])].sort((a, b) => Number(b.stepId === stepId) - Number(a.stepId === stepId) || Number(!a.stepId) - Number(!b.stepId) || b.stuck - a.stuck);
  const names = (ids: string[]) => ids.map((id) => d.user(id)?.name).filter(Boolean).join(', ');
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={tr('Кто прочитал и где просят помощи')} about={tr('По работающей версии процесса, за последние 90 дней.')}>
      {error && <p>{error.message}</p>}
      {!data && !error && <Loading />}
      {data && !data.steps.length && <Empty title={tr('Процесс ещё не опубликован')} text={tr('Данные появятся, когда по нему начнут работать.')} />}
      <div className="guide-stats">
        {steps.filter((s) => s.stepId || s.rev !== null).map((s) => (
          <section key={s.stepId}>
            <h3>{s.name}</h3>
            {s.stepId && <p>{s.stuck ? tr('Нажали «Не получается»: {n} {n|раз|раза|раз}', { n: s.stuck }) : tr('«Не получается» не нажимали')}</p>}
            {s.rev === null ? <p className="hint">{s.stuck ? tr('Инструкции нет. Здесь она помогла бы.') : tr('Инструкции нет.')}</p> : (
              <>
                {s.read.some((r) => !r.old) && <p>{tr('Прочитали')}: {s.read.filter((r) => !r.old).map((r) => `${d.user(r.userId)?.name ?? '…'} (${clock(r.at)})`).join(', ')}</p>}
                {s.read.some((r) => r.old) && <p>{tr('Читали прошлую редакцию')}: {names(s.read.filter((r) => r.old).map((r) => r.userId))}</p>}
                {s.waiting.length > 0 && <p>{tr('Работали, но не прочитали')}: {names(s.waiting)}</p>}
                {!s.read.length && !s.waiting.length && <p className="hint">{tr('Задач на этом шаге ещё не было.')}</p>}
              </>
            )}
          </section>
        ))}
      </div>
    </Dialog>
  );
}

/** stepId '': общая инструкция процесса. */
export function GuideForm({ guide, stepId, onChange }: { guide: Guide | undefined; stepId: string; onChange: (guide: Guide, key?: string) => void }) {
  const item = useStore((s) => s.item)!;
  const [look, setLook] = useState(false);
  const [stats, setStats] = useState(false);
  const learned = useGet<LearningStats>(item.published ? `/processes/${item.id}/learning` : null).data;
  // Черновик ушёл в работу: его редакция становится прошлой, и отметка «прочитать снова» снимается сама.
  const live = learned?.steps.find((s) => s.stepId === stepId)?.rev ?? null;
  const g = guide ?? emptyGuide();
  const set = (p: Partial<Guide>, key?: string) => onChange({ ...g, ...p }, key && `guide-${key}`);
  const edit = (id: string, p: Partial<GuideBlock>, key?: string) => set({ blocks: g.blocks.map((b) => (b.id === id ? ({ ...b, ...p } as GuideBlock) : b)) }, key);
  const move = (i: number, by: number) => {
    const blocks = [...g.blocks];
    [blocks[i], blocks[i + by]] = [blocks[i + by], blocks[i]];
    set({ blocks });
  };
  const names = NAMES();
  const q = stepId ? tr('Как это сделать?') : tr('Что нужно знать об этом процессе?');
  return (
    <Field q={q} hint={guide?.show ? undefined : stepId ? tr('Инструкция откроется прямо в задаче') : tr('Общая инструкция откроется в каждой задаче процесса')}>
      <Toggle on={!!guide?.show} onChange={(show) => set({ show })}>{tr('Показывать обучение')}</Toggle>
      {guide?.show && (
        <>
          {g.blocks.map((b, i) => {
            const I = ICONS[b.kind];
            return (
              <div key={b.id} className="guide-block" role="group" aria-label={names[b.kind]}>
                <header>
                  <I size={15} /> <span>{names[b.kind]}</span>
                  <IconButton label={tr('Выше')} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={15} /></IconButton>
                  <IconButton label={tr('Ниже')} disabled={i === g.blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></IconButton>
                  <IconButton label={tr('Убрать')} onClick={() => set({ blocks: g.blocks.filter((x) => x.id !== b.id) })}><Trash2 size={15} /></IconButton>
                </header>
                {b.kind === 'text' ? (
                  <>
                    <textarea className="input" rows={4} aria-label={tr('Текст инструкции')} placeholder={tr('Откройте карточку клиента и сверьте сумму…')} value={b.text} onChange={(e) => edit(b.id, { text: e.target.value }, `text-${b.id}`)} />
                    <p className="hint">{tr('**жирный**, *курсив*, строка с «- » станет списком, с «# » заголовком')}</p>
                  </>
                ) : b.kind === 'video' ? (
                  <TextField label={tr('Ссылка на видео')} placeholder="https://www.youtube.com/watch?v=…" value={b.url} onChange={(url) => edit(b.id, { url }, `url-${b.id}`)} />
                ) : b.kind === 'article' ? <ArticlePick value={b.articleId} onChange={(articleId) => edit(b.id, { articleId })} /> : <FilePart block={b} processId={item.id} onChange={(p, key) => edit(b.id, p, key)} />}
              </div>
            );
          })}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="add"><Plus size={15} /> {tr('Добавить в инструкцию')}</button></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="start" sideOffset={4}>
                {(Object.keys(names) as GuideBlock['kind'][]).map((k) => {
                  const I = ICONS[k];
                  return <DropdownMenu.Item key={k} className="menu-item" onSelect={() => set({ blocks: [...g.blocks, fresh(k)] })}><I size={16} /> {names[k]}</DropdownMenu.Item>;
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <div className="guide-self">
            <b>{tr('Проверь себя')}</b>
            {g.checks.map((c, i) => (
              <div key={i} className="row">
                <TextField label={tr('Пункт {n}', { n: i + 1 })} placeholder={tr('Например, сумма совпала с чеком')} value={c} onChange={(v) => set({ checks: g.checks.map((x, k) => (k === i ? v : x)) }, `check-${i}`)} />
                <IconButton label={tr('Убрать пункт')} side="left" onClick={() => set({ checks: g.checks.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
              </div>
            ))}
            <button type="button" className="add" onClick={() => set({ checks: [...g.checks, ''] })}><Plus size={15} /> {tr('Добавить пункт')}</button>
          </div>
          <Toggle on={g.must} onChange={(must) => set({ must })}>{tr('Нужно прочитать перед первой задачей')}</Toggle>
          {live !== null && (
            <Toggle on={g.rev > live} onChange={(again) => set({ rev: again ? live + 1 : live })}>{tr('После публикации попросить прочитать снова')}</Toggle>
          )}
          <button type="button" className="link" disabled={guideEmpty(g)} onClick={() => setLook(true)}>{tr('Посмотреть, как это увидит сотрудник')}</button>
        </>
      )}
      {item.published !== null && <button type="button" className="link" onClick={() => setStats(true)}>{tr('Кто прочитал и где просят помощи')}</button>}
      <Dialog open={look} onOpenChange={setLook} title={stepId ? tr('Как это сделать') : tr('Об этом процессе')}><GuideView guide={g} /></Dialog>
      {stats && <Stats processId={item.id} stepId={stepId} onClose={() => setStats(false)} />}
    </Field>
  );
}
