import { ArrowLeft, Archive, Check, CloudOff, CloudUpload, History, ListChecks, ListTree, Play, Plus, Redo2, Search, SlidersHorizontal, TriangleAlert, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearch } from 'wouter';
import type { ProcessFull } from '@crm/shared/builder';
import { tr } from '@crm/shared/i18n';
import type { Step, StepKind } from '@crm/shared/process';
import { branchesOf, closesAfter, endsHere } from '@crm/shared/tree';
import { api, queryClient, useGet, useSend } from '../../../app/api';
import { KIND_ICON } from '../../../ui/icons';
import { useBackCloses } from '../../../ui/back';
import { Empty, Icon, IconButton, Loading, Parts, Segmented, Tip } from '../../../ui/kit';
import { usePhone } from '../../../ui/media';
import { DeskHint, SheetBar } from '../../../ui/sheet';
import { kindGroups } from '../model/catalog';
import { useStepFind } from './find';
import { makeStep } from '../model/edit';
import { branchLine, choiceLines, describe, sentence, startParts } from '../model/text';
import { useStore, type Mode } from '../store';
import { Canvas } from './Canvas';
import { tellSight, viewerName, viewOf } from '@crm/shared/sight';
import { BuilderContext, useCtx } from './context';
import { useSight } from './sight/look';
import { SightPanel, SightView } from './sight/Table';
import { StepDialog } from './nodes';
import { SettingsPanel } from './Panel';
import { CheckPanel, LivePanel, RunPanel, useRunWorld, VersionsPanel } from './SidePanels';

function SaveState() {
  const saving = useStore((s) => s.saving);
  const bad = saving === 'conflict' || saving === 'offline' || saving === 'refused';
  const [Mark, text] = bad ? [CloudOff, tr('Не сохранено')] : saving === 'saved' ? [Check, tr('Сохранено')] : [CloudUpload, tr('Сохраняем…')];
  return (
    <span className="save-state" data-bad={bad || undefined} role="status" title={text}>
      <Mark size={14} /> <span>{text}</span>
    </span>
  );
}

/** Полоса под верхней панелью: почему правки не записаны и что с этим делать. */
function SaveProblem() {
  const saving = useStore((s) => s.saving);
  const error = useStore((s) => s.saveError);
  const { reload, flush } = useStore.getState();
  if (saving === 'conflict') {
    return (
      <p className="save-problem" role="alert">
        <TriangleAlert size={16} />
        <span>{tr('Пока вы правили, процесс изменил кто-то другой. Ваши последние правки не записаны.')}</span>
        <button type="button" className="btn small" onClick={() => void reload()}>{tr('Открыть свежую версию')}</button>
      </p>
    );
  }
  if (saving !== 'offline' && saving !== 'refused') return null;
  return (
    <p className="save-problem" role="alert">
      <TriangleAlert size={16} />
      <span>{error}. {saving === 'offline' ? tr('Правки сохранятся, как только связь появится.') : tr('Правки пока не записаны.')}</span>
      <button type="button" className="btn small" onClick={() => void flush()}>{tr('Повторить')}</button>
    </p>
  );
}

/** Опубликовать; если есть ошибки, сначала показать их. */
function usePublish() {
  const { issues } = useCtx();
  const { setSide, publish } = useStore.getState();
  const wrong = issues.filter((i) => !i.warn).length;
  const send = useSend(async () => {
    if (wrong) setSide('check');
    else await publish();
  });
  return { wrong, send };
}

function TopBar() {
  const { editable, ctx } = useCtx();
  const world = useRunWorld();
  const phone = usePhone();
  const item = useStore((s) => s.item)!;
  const name = useStore((s) => s.doc!.name);
  const mode = useStore((s) => s.mode);
  const back = useStore((s) => s.past.length > 0);
  const forth = useStore((s) => s.future.length > 0);
  const changed = useStore((s) => s.doc !== s.stored || !!s.item?.changed);
  const { patch, undo, redo, setMode, setSide, beginRun } = useStore.getState();
  const { wrong, send } = usePublish();
  const edit = item.grant.edit;
  const watch = item.grant.watch !== 'none' || edit || !editable;
  const modes: { value: Mode; label: string }[] = [{ value: 'map', label: tr('Схема') }, { value: 'text', label: tr('Текстом') }, { value: 'sight', label: tr('Кто что видит') }, ...(watch ? [{ value: 'live' as const, label: tr('Контроль') }] : [])];
  const title = <input className="name" aria-label={tr('Название процесса')} value={name} readOnly={!edit || item.archived} onChange={(e) => patch({ name: e.target.value }, 'name')} />;
  const status = item.archived ? tr('В архиве') : item.published === null ? tr('Черновик') : <><span className="long">{tr('Работает, версия {published}', { published: item.published })}</span><span className="short">{tr('Версия {published}', { published: item.published })}</span></>;
  const tools = edit && !item.archived && (
    <div className="top-group">
      <IconButton label={tr('Отменить (Ctrl+Z)')} disabled={!back || !editable} onClick={undo}><Undo2 size={17} /></IconButton>
      <IconButton label={tr('Вернуть (Ctrl+Y)')} disabled={!forth || !editable} onClick={redo}><Redo2 size={17} /></IconButton>
      <IconButton label={tr('Версии')} onClick={() => { setMode('map'); setSide('versions'); }}><History size={17} /></IconButton>
    </div>
  );
  const views = <Segmented label={tr('Вид⟨показа⟩')} options={modes} value={mode} onChange={setMode} />;
  if (phone) {
    return (
      <header className="top">
        <label className="top-title">{title}<small><span>{status}</span>{edit && !item.archived && <SaveState />}</small></label>
        {tools}
        {views}
      </header>
    );
  }
  return (
    <header className="top">
      <Tip text={tr('Все процессы')}><Link href="/processes" className="icon-btn" aria-label={tr('Все процессы')}><ArrowLeft size={18} /></Link></Tip>
      {title}
      <span className="status" data-on={(item.published !== null && !item.archived) || undefined}>{status}</span>
      {tools}
      {edit && !item.archived && <SaveState />}
      {views}
      <div className="top-group end">
        {edit && !item.archived && (
          <button type="button" className="btn" onClick={() => { if (mode === 'live') setMode('map'); setSide('check'); }}>
            {tr('Проверить')}
            {wrong > 0 && <b className="count">{wrong}</b>}
          </button>
        )}
        <button type="button" className="btn" onClick={() => beginRun(world)} disabled={!ctx.def.steps.length}>
          <Play size={14} /> <span className="long">{tr('Пробный запуск')}</span>
          <span className="short">{tr('Запуск')}</span>
        </button>
        {edit && !item.archived && (
          <button type="button" className="btn primary" disabled={send.isPending || !changed} title={changed ? undefined : tr('Работающая версия уже такая же')} onClick={() => send.mutate()}>
            {send.isPending ? tr('Публикуем…') : tr('Опубликовать')}
          </button>
        )}
      </div>
    </header>
  );
}

/** Телефон: действия внизу, под большим пальцем. */
function Foot({ onAdd, onPanel }: { onAdd?: () => void; onPanel: () => void }) {
  const { ctx } = useCtx();
  const world = useRunWorld();
  const mode = useStore((s) => s.mode);
  const edit = useStore((s) => !!s.item?.grant.edit && !s.item.archived);
  const changed = useStore((s) => s.doc !== s.stored || !!s.item?.changed);
  const { setMode, setSide, beginRun } = useStore.getState();
  const { wrong, send } = usePublish();
  return (
    <div className="builder-foot" role="group" aria-label={tr('Действия с процессом')}>
      {onAdd && <button type="button" onClick={onAdd}><Plus size={20} /><small>{tr('Шаг')}</small></button>}
      <button type="button" onClick={onPanel}>{mode === 'live' ? <ListTree size={20} /> : <SlidersHorizontal size={20} />}<small>{mode === 'live' ? tr('Сводка') : mode === 'sight' ? tr('Подсказка') : edit ? tr('Настройки') : tr('Описание')}</small></button>
      {edit && <button type="button" onClick={() => { if (mode === 'live') setMode('map'); setSide('check'); }}><span className="tab-icon"><ListChecks size={20} />{wrong > 0 && <b>{wrong}</b>}</span><small>{tr('Проверить')}</small></button>}
      <button type="button" disabled={!ctx.def.steps.length} onClick={() => beginRun(world)}><Play size={20} /><small>{tr('Запуск')}</small></button>
      {edit && <button type="button" className="btn primary" disabled={send.isPending || !changed} onClick={() => send.mutate()}>{send.isPending ? tr('Публикуем…') : tr('Опубликовать')}</button>}
    </div>
  );
}

function Palette() {
  const { blocks, makeBlock, ctx } = useCtx();
  const { setDrag, append } = useStore.getState();
  const item = (key: string, name: string, hint: string, icon: React.ReactNode, make: () => Step) => (
    <Tip key={key} text={hint} side="right">
      <button type="button" draggable aria-label={name} data-best={key === find.best || undefined}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', name);
          e.dataTransfer.effectAllowed = 'copy';
          setDrag({ make });
        }}
        onDragEnd={() => setDrag(null)}
        onClick={() => append(make())}>
        {icon}
        <span>{name}</span>
      </button>
    </Tip>
  );
  const kind = (k: StepKind) => {
    const I = KIND_ICON[k];
    return <I size={17} />;
  };
  const find = useStepFind(kindGroups(!!ctx.world.aiOn), blocks, (x) => append('kind' in x ? makeStep(x.kind.kind) : makeBlock(x.block)));
  const [all, setAll] = useState(false);
  return (
    <aside className="palette" aria-label={tr('Шаги')}>
      {/* Узкий экран: от списка остаются значки, а названия, пояснения и поиск открывает эта кнопка. */}
      <button type="button" className="palette-all" aria-label={tr('Найти шаг')} title={tr('Найти шаг')} onClick={() => setAll(true)}><Search size={17} /></button>
      <StepDialog open={all} onOpenChange={setAll} put={(step) => { setAll(false); append(step); }} />
      {find.field}
      {find.none}
      {find.groups.map((g) => (
        <section key={g.name}>
          <h3>{g.name}</h3>
          {g.kinds.map((k) => item(k.kind, k.name, k.hint, kind(k.kind), () => makeStep(k.kind)))}
        </section>
      ))}
      {find.blocks.length > 0 && (
        <section>
          <h3>{tr('Свои блоки')}</h3>
          {find.blocks.map((b) => item(b.id, b.name, b.about || tr('Свой блок «{name}»', { name: b.name }), <Icon name={b.icon} size={17} />, () => makeBlock(b)))}
        </section>
      )}
      <p className="palette-hint">{tr('Перетащите шаг на схему или нажмите на него')}</p>
    </aside>
  );
}

/** Без З и О: рядом с номером шага они читаются как 3 и 0. Строчная «б» читалась бы как 6. */
const LETTERS = tr('АБВГДЕЖИКЛ⟨ветки⟩');

function TextSteps({ steps, prefix }: { steps: Step[]; prefix: string }) {
  const { ctx } = useCtx();
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  return (
    <ol>
      {steps.map((step, i) => {
        const no = `${prefix}${i + 1}`;
        const info = describe(step, ctx);
        const view = viewOf(step);
        const extra = [view ? tr('Видит только: {list}', { list: view.map((r) => ctx.field(r)?.name).filter(Boolean).join(', ') || tr('то, что заполняет сам') }) : null,(step.kind === 'task' || step.kind === 'approval' || step.kind === 'calculator' || step.kind === 'answer' || step.kind === 'ai') && info.aside ? tr('Срок: {aside}', { aside: info.aside }) : null, step.kind === 'goto' || step.kind === 'end' ? null : info.detail].filter(Boolean);
        return (
          <li key={step.id}>
            <button type="button" className="text-step" aria-pressed={selected === step.id} onClick={() => select(step.id)}>
              <span className="text-no">{no}</span>
              <span>
                <Parts parts={sentence(step, ctx)} />
                {extra.length > 0 && <small>{extra.join('. ')}</small>}
                {(step.kind === 'task' || step.kind === 'approval') && choiceLines(step.form, ctx).map((x) => <small key={x}>{x}</small>)}
              </span>
            </button>
            {branchesOf(step).map((b, k) => (
              <div key={b.id} className="text-branch">
                <h4>{branchLine(step, b, ctx)}</h4>
                {b.steps.length ? <TextSteps steps={b.steps} prefix={`${no}${LETTERS[k] ?? ''}.`} /> : !closesAfter(step, b.id) && <p>{tr('Ничего не делаем, идём дальше')}</p>}
                {closesAfter(step, b.id) && !b.steps.some(endsHere) && <p>{tr('Заявка закрывается отказом')}</p>}
              </div>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

function TextView() {
  const { ctx } = useCtx();
  const phone = usePhone();
  const doc = useStore((s) => s.doc)!;
  const select = useStore((s) => s.select);
  const selected = useStore((s) => s.selected);
  return (
    <div className="text-view">
      <article>
        <h1>{doc.name}</h1>
        {doc.about && <p className="text-about">{doc.about}</p>}
        <button type="button" className="text-step" aria-pressed={selected === 'start'} onClick={() => select('start')}>
          <span className="text-no"><Play size={13} fill="currentColor" /></span>
          <span>
            <Parts parts={startParts(ctx)} />
            {ctx.def.form.length > 0 && <small>{tr('Заполняет: {list}', { list: ctx.def.form.map((f) => f.name).join(', ') })}</small>}
            {choiceLines(ctx.def.form, ctx).map((x) => <small key={x}>{x}</small>)}
          </span>
        </button>
        {ctx.def.steps.length ? <TextSteps steps={ctx.def.steps} prefix="" /> : <p className="hint">{phone ? tr('Шагов пока нет. Нажмите «Шаг» внизу, чтобы добавить первый.') : tr('Шагов пока нет. Нажмите на шаг слева, чтобы добавить первый.')}</p>}
        <TextSight />
      </article>
    </div>
  );
}

/** Кому что видно, теми же словами, что и остальной пересказ. Правил нет: сказать нечего. */
function TextSight() {
  const k = useSight();
  const { showSight } = useStore.getState();
  const list = k.fields.filter((f) => f.see && !k.taken.has(f.id));
  if (!list.length) return null;
  return (
    <section className="text-sight">
      <h2>{tr('Кому что видно')}</h2>
      <ul>{list.map((f) => <li key={f.id}><button type="button" className="text-step" onClick={() => showSight(f.id)}><span><b>{f.name}</b><small>{tellSight(f.see!, (who) => viewerName(who, k.ctx.def, k.names))}</small></span></button></li>)}</ul>
    </section>
  );
}

function useHotkeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="dialog"], [role="alertdialog"]');
      if (!s.doc || typing) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
        e.preventDefault();
        s.redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !s.run && !s.viewing && s.item?.grant.edit && s.mode !== 'live' && s.mode !== 'sight' && s.selected && s.selected !== 'start') {
        e.preventDefault();
        s.remove(s.selected);
      } else if (e.key === 'Escape') {
        if (s.run) s.endRun();
        else s.select(null);
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      const s = useStore.getState();
      if (s.doc === s.stored) return;
      void s.flush();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onLeave);
    };
  }, []);
}

/** Замечаний нет, а менять нельзя: коротко объясняем, что здесь можно делать. */
function ReadOnlyPanel() {
  const { ctx } = useCtx();
  const item = useStore((s) => s.item)!;
  const restore = useSend(() => api.post(`/processes/${item.id}/restore`), { refresh: ['/processes', '/directory'], done: tr('Процесс вернулся из архива') });
  return (
    <div className="side-body">
      <header className="side-head">{item.archived && <Archive size={17} />}<h2>{item.archived ? tr('Процесс в архиве') : tr('Как устроен процесс')}</h2></header>
      <p className="hint">{item.archived ? tr('Новые заявки не начинаются. Верните процесс, чтобы менять и запускать его.') : tr('Менять этот процесс вам нельзя, но можно посмотреть схему, прочитать её текстом и пройти пробный запуск.')}</p>
      {item.archived && item.grant.edit && <button type="button" className="btn fit" onClick={() => restore.mutate()}>{tr('Вернуть из архива')}</button>}
      <p className="run-step"><Parts parts={startParts(ctx)} /></p>
    </div>
  );
}

function Workspace() {
  useHotkeys();
  const mode = useStore((s) => s.mode);
  const side = useStore((s) => s.side);
  const running = useStore((s) => !!s.run);
  const { editable } = useCtx();
  const edit = useStore((s) => !!s.item?.grant.edit && !s.item.archived);
  const selected = useStore((s) => s.selected);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => void panel.current?.scrollTo(0, 0), [selected, side, mode]);
  const palette = editable && mode !== 'live' && mode !== 'sight' && !running && side !== 'versions';
  const content = mode === 'live' ? <LivePanel /> : running ? <RunPanel /> : mode === 'sight' && side !== 'versions' && side !== 'check' ? <SightPanel /> : !edit ? <ReadOnlyPanel /> : side === 'versions' ? <VersionsPanel /> : side === 'check' ? <CheckPanel /> : <SettingsPanel />;
  const main = mode === 'text' ? <TextView /> : mode === 'sight' ? <SightView /> : <Canvas />;

  // Телефон: панель выезжает снизу, когда выбрали шаг, поле, проверку, версии или запуск, и по кнопке внизу.
  const phone = usePhone();
  const field = useStore((s) => (s.mode === 'sight' ? s.sightField : null));
  const [asked, setAsked] = useState(false);
  const [full, setFull] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => setAsked(mode === 'live'), [mode]);
  const shown = asked || running || side !== 'settings' || selected !== null || field !== null;
  useEffect(() => { if (!shown) setFull(false); }, [shown]);
  const shut = () => {
    const s = useStore.getState();
    setAsked(false);
    if (s.run) s.endRun();
    if (s.side !== 'settings') s.setSide('settings');
    if (s.selected) s.select(null);
    if (s.sightField) s.showSight(null);
  };
  useBackCloses(phone && shown, shut);
  if (phone) {
    return (
      <div className="builder">
        <TopBar />
        <SaveProblem />
        <DeskHint />
        <div className="work" data-sheet={shown || undefined}>
          {main}
          {shown && (
            <aside ref={panel} className="side" data-full={full || undefined} aria-label={tr('Панель настроек')}>
              <SheetBar full={full} onFull={setFull} onClose={shut} />
              {content}
            </aside>
          )}
        </div>
        {!shown && <Foot onAdd={palette ? () => setAdding(true) : undefined} onPanel={() => setAsked(true)} />}
        <StepDialog open={adding} onOpenChange={setAdding} put={(step) => { setAdding(false); useStore.getState().append(step); }} />
      </div>
    );
  }
  return (
    <div className="builder">
      <TopBar />
      <SaveProblem />
      <div className="work" data-wide={!palette || undefined}>
        {palette && <Palette />}
        {main}
        <aside ref={panel} className="side" aria-label={tr('Панель настроек')}>{content}</aside>
      </div>
    </div>
  );
}

export function Builder({ id }: { id: string }) {
  const url = `/processes/${id}`;
  const full = useGet<ProcessFull>(url, { staleTime: Infinity, refetchOnWindowFocus: false });
  const ready = useStore((s) => s.item?.id === id);
  // Из «Присмотра» процесс открывают сразу в «Контроле», на проблемном шаге.
  const asked = new URLSearchParams(useSearch());
  const [live, step] = [asked.get('view') === 'live', asked.get('step')];
  const sight = asked.get('view') === 'sight';
  useEffect(() => {
    if (ready && sight) useStore.getState().showSight(null);
  }, [ready, sight]);
  useEffect(() => {
    if (!ready || !live) return;
    useStore.getState().setMode('live');
    if (step) useStore.getState().select(step, true);
  }, [ready, live, step]);
  useEffect(() => {
    if (full.data) useStore.getState().load(full.data);
  }, [full.data]);
  useEffect(
    () => () => {
      // Правки последней секунды дописываются уже после ухода со страницы.
      void useStore.getState().leave().finally(() => queryClient.removeQueries({ queryKey: [url], type: 'inactive' }));
    },
    [url],
  );
  if (full.error) return <Empty title={full.error.status === 403 ? tr('Этот процесс вам не открыт') : tr('Процесс не найден')} text={full.error.status === 403 ? tr('Попросите доступ у администратора или у того, кто отвечает за процесс.') : full.error.message}><Link href="/processes" className="btn">{tr('Все процессы')}</Link></Empty>;
  if (!ready) return <Loading />;
  return <BuilderContext><Workspace /></BuilderContext>;
}
