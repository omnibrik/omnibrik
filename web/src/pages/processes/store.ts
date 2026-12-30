import { create } from 'zustand';
import type { ProcessFull } from '@crm/shared/builder';
import { tr } from '@crm/shared/i18n';
import type { FormField, ProcessDef, Step } from '@crm/shared/process';
import { editList, editStep, endsHere, insertStep, locate, moveStep, removeStep, type InsertPoint } from '@crm/shared/tree';
import type { Issue } from '@crm/shared/validate';
import { api, ApiFail } from '../../app/api';
import { say } from '../../ui/toast';
import { cloneStep, patchField } from './model/edit';
import { advance, startRun, type Choice, type RunState, type RunWorld } from './model/run';

export type Mode = 'map' | 'text' | 'sight' | 'live';
export type Side = 'settings' | 'check' | 'run' | 'versions';
/** Что тянут на схему: новый шаг или уже стоящий. */
export type Dragging = { make: () => Step } | { move: string };

/** То, что меняет человек. Каждая правка попадает в историю отмены. */
export interface Doc {
  name: string;
  about: string;
  icon: string;
  kindId: string;
  /** null: отвечает автор процесса. */
  ownerIds: string[] | null;
  def: ProcessDef;
}
/** conflict: процесс тем временем изменил кто-то другой, наши правки не записаны. */
export type Saving = 'saved' | 'dirty' | 'saving' | 'offline' | 'refused' | 'conflict';

interface State {
  item: ProcessFull | null;
  doc: Doc | null;
  rev: number;
  /** Что уже лежит на сервере. */
  stored: Doc | null;
  saving: Saving;
  saveError: string;
  past: Doc[];
  future: Doc[];
  lastEdit: { key: string; at: number } | null;
  /** Замечания сервера к последней попытке публикации. Живут до следующей правки. */
  refused: { def: ProcessDef; issues: Issue[] } | null;
  viewing: { version: number; def: ProcessDef } | null;
  /** id шага, 'start' или null, когда открыты настройки всего процесса. */
  selected: string | null;
  mode: Mode;
  side: Side;
  drag: Dragging | null;
  drop: string | null;
  focusRole: string | null;
  team: string;
  run: RunState | null;
  reveal: { id: string; n: number } | null;
  /** Поле, открытое на вкладке «Кто что видит». */
  sightField: string | null;

  /** Вкладка «Кто что видит», сразу на этом поле. */
  showSight: (fieldId: string | null) => void;
  load: (p: ProcessFull) => void;
  leave: () => Promise<void>;
  select: (id: string | null, reveal?: boolean) => void;
  setMode: (mode: Mode) => void;
  setSide: (side: Side) => void;
  setTeam: (team: string) => void;
  setFocusRole: (role: string | null) => void;
  view: (v: State['viewing']) => void;
  patch: (patch: Partial<Doc>, key?: string) => void;
  patchDef: (patch: Partial<ProcessDef>, key?: string) => void;
  patchStep: (id: string, patch: object, key?: string) => void;
  patchField: (id: string, patch: Partial<FormField>, key?: string) => void;
  insert: (step: Step, at: InsertPoint) => void;
  append: (step: Step) => void;
  move: (id: string, to: InsertPoint) => void;
  nudge: (id: string, by: -1 | 1) => void;
  remove: (id: string) => void;
  duplicate: (id: string) => void;
  undo: () => void;
  redo: () => void;
  flush: () => Promise<boolean>;
  publish: () => Promise<void>;
  restore: (version: number) => Promise<void>;
  reload: () => Promise<void>;
  setDrag: (drag: Dragging | null) => void;
  setDrop: (key: string | null) => void;
  beginRun: (w: RunWorld) => void;
  stepRun: (w: RunWorld, choice?: Choice) => void;
  endRun: () => void;
}

const toDoc = (p: ProcessFull): Doc => ({ name: p.name, about: p.about, icon: p.icon, kindId: p.kindId, ownerIds: p.ownerIds, def: p.def });
const PAUSE = 1000;

export const useStore = create<State>()((set, get) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | null = null;
  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void get().flush(), ms);
  };

  /** Любая правка проходит здесь, поэтому её можно отменить и она сохраняется сама. */
  const change = (fn: (d: Doc) => Doc, key?: string) => {
    const s = get();
    if (!s.doc || !s.item?.grant.edit || s.item.archived || s.viewing) return;
    const next = fn(s.doc);
    if (next === s.doc) return;
    const merge = !!key && s.lastEdit?.key === key && Date.now() - s.lastEdit.at < 1500;
    set({
      doc: next, past: merge ? s.past : [...s.past.slice(-80), s.doc], future: [], lastEdit: key ? { key, at: Date.now() } : null,
      saving: s.saving === 'conflict' ? 'conflict' : 'dirty', run: null, side: s.side === 'run' ? 'settings' : s.side,
    });
    later(PAUSE);
  };
  const steps = (fn: (steps: Step[]) => Step[], key?: string) =>
    change((d) => {
      const next = fn(d.def.steps);
      return next === d.def.steps ? d : { ...d, def: { ...d.def, steps: next } };
    }, key);

  const travel = (from: 'past' | 'future', to: 'past' | 'future') => {
    const s = get();
    const target = s[from].at(-1);
    if (!target || !s.doc || s.viewing) return;
    const alive = s.selected === 'start' || (s.selected && locate(target.def.steps, s.selected));
    set({ doc: target, [from]: s[from].slice(0, -1), [to]: [...s[to], s.doc], lastEdit: null, selected: alive ? s.selected : null, saving: s.saving === 'conflict' ? 'conflict' : 'dirty' } as Partial<State>);
    later(PAUSE);
  };
  const show = (id: string) => ({ id, n: (get().reveal?.n ?? 0) + 1 });

  /** Записывает всё, что ещё не на сервере. false: записать не удалось. */
  async function store(): Promise<boolean> {
    for (;;) {
      const { doc, stored, item, rev, saving } = get();
      if (!doc || !stored || !item || saving === 'conflict') return saving !== 'conflict';
      if (doc === stored) {
        set({ saving: 'saved', saveError: '' });
        return true;
      }
      set({ saving: 'saving' });
      try {
        const { def: _a, ...meta } = doc;
        const { def: _b, ...old } = stored;
        const here = () => get().item?.id === item.id;
        if (doc.def !== stored.def) {
          const next = await api.put<{ rev: number }>(`/processes/${item.id}/draft`, { rev, def: doc.def });
          if (here()) set({ rev: next.rev, stored: { ...stored, def: doc.def }, item: { ...get().item!, changed: true } });
        }
        if (JSON.stringify(meta) !== JSON.stringify(old)) {
          if (!meta.name.trim()) throw new ApiFail(400, 'bad', tr('Напишите название процесса'));
          await api.patch(`/processes/${item.id}`, meta);
        }
        if (!here()) return true;
        set({ stored: doc });
      } catch (e) {
        if (!(e instanceof ApiFail)) throw e;
        if (e.status === 409) set({ saving: 'conflict', saveError: e.message });
        else if (e.status === 0 || e.status >= 500) {
          set({ saving: 'offline', saveError: e.message });
          later(5000);
        } else set({ saving: 'refused', saveError: e.message });
        return false;
      }
    }
  }

  return {
    item: null, doc: null, rev: 0, stored: null, saving: 'saved', saveError: '', past: [], future: [], lastEdit: null, refused: null, viewing: null,
    selected: null, mode: 'map', side: 'settings', drag: null, drop: null, focusRole: null, team: 'all', run: null, reveal: null, sightField: null,

    showSight: (sightField) => set({ mode: 'sight', run: null, side: 'settings', viewing: null, sightField }),
    load: (p) => {
      const s = get();
      if (s.item?.id !== p.id) {
        // Правки прошлого процесса ещё не дошли до сервера: сначала дописываем их.
        if (s.item && s.doc !== s.stored && s.saving !== 'refused' && s.saving !== 'conflict') return void get().leave().then(() => get().load(p));
        const doc = toDoc(p);
        clearTimeout(timer);
        set({
          item: p, doc, stored: doc, rev: p.rev, saving: 'saved', saveError: '', past: [], future: [], lastEdit: null, refused: null, viewing: null, selected: null,
          mode: p.grant.edit ? 'map' : 'live', side: 'settings', drag: null, drop: null, focusRole: null, team: 'all', run: null, reveal: null, sightField: null,
        });
        return;
      }
      // Правок у нас нет, а на сервере свежее: просто показываем свежее.
      if (p.rev > s.rev && s.doc === s.stored && s.saving === 'saved') {
        const doc = toDoc(p);
        set({ item: p, doc, stored: doc, rev: p.rev, past: [], future: [], refused: null });
      } else if (p.rev >= s.rev) set({ item: p });
    },
    leave: async () => {
      const id = get().item?.id;
      await get().flush();
      if (get().item?.id !== id) return;
      clearTimeout(timer);
      set({ item: null, doc: null, stored: null, run: null, viewing: null, saving: 'saved' });
    },
    select: (id, reveal) =>
      set((s) => ({ selected: id, side: s.side === 'run' || s.side === 'versions' ? s.side : 'settings', reveal: reveal && id ? show(id) : s.reveal })),
    setMode: (mode) => set((s) => ({ mode, run: null, side: 'settings', viewing: null, selected: mode === 'live' ? null : s.selected })),
    setSide: (side) => set({ side, run: null, viewing: null }),
    setTeam: (team) => set({ team }),
    setFocusRole: (focusRole) => set({ focusRole }),
    view: (viewing) => set({ viewing, selected: null }),

    patch: (patch, key) => change((d) => ({ ...d, ...patch }), key),
    patchDef: (patch, key) => change((d) => ({ ...d, def: { ...d.def, ...patch } }), key),
    patchStep: (id, patch, key) => steps((l) => editStep(l, id, (s) => ({ ...s, ...patch }) as Step), key ? `${id}:${key}` : undefined),
    patchField: (id, patch, key) => change((d) => ({ ...d, def: patchField(d.def, id, patch) }), key ? `${id}:${key}` : undefined),
    insert: (step, at) => {
      steps((l) => insertStep(l, step, at));
      set({ selected: step.id, side: 'settings', drag: null, drop: null, reveal: show(step.id) });
    },
    append: (step) => {
      const { selected, doc, insert } = get();
      if (!doc) return;
      const root = doc.def.steps;
      const place = selected && selected !== 'start' ? locate(root, selected) : null;
      if (selected === 'start') return insert(step, { branch: null, index: 0 });
      if (place) return insert(step, { branch: place.branch, index: place.index + (endsHere(place.step) ? 0 : 1) });
      const stop = root.findIndex(endsHere);
      insert(step, { branch: null, index: stop < 0 ? root.length : stop });
    },
    move: (id, to) => {
      steps((l) => moveStep(l, id, to));
      set({ selected: id, side: 'settings' });
    },
    nudge: (id, by) =>
      steps((l) => {
        const at = locate(l, id);
        const target = at ? at.index + by : -1;
        if (!at || target < 0 || target >= at.list.length) return l;
        return editList(l, at.branch, (list) => {
          const next = [...list];
          [next[at.index], next[target]] = [next[target], next[at.index]];
          return next;
        });
      }),
    remove: (id) => {
      steps((l) => removeStep(l, id));
      set({ selected: null });
      say(tr('Шаг удалён'), () => get().undo());
    },
    duplicate: (id) => {
      const at = locate(get().doc?.def.steps ?? [], id);
      if (!at) return;
      const copy = cloneStep(at.step);
      steps((l) => insertStep(l, copy, { branch: at.branch, index: at.index + 1 }));
      set({ selected: copy.id, reveal: show(copy.id) });
    },
    undo: () => travel('past', 'future'),
    redo: () => travel('future', 'past'),

    flush: () => {
      clearTimeout(timer);
      running ??= store().finally(() => (running = null));
      return running;
    },
    publish: async () => {
      if (!(await get().flush())) return;
      const { item, rev, doc } = get();
      if (!item || !doc) return;
      try {
        const r = await api.post<{ version: number; rev: number }>(`/processes/${item.id}/publish`, { rev });
        // Сервер привёл набранные значения к виду для хранения: берём его вариант.
        if (r.rev !== rev && get().doc === doc) {
          const next = toDoc(await api.get<ProcessFull>(`/processes/${item.id}`));
          set({ doc: next, stored: next, rev: r.rev });
        }
        // Дальше человек хочет запустить: проверка показывает, что процесс работает и кому он открыт.
        set((s) => ({ item: s.item && { ...s.item, published: r.version, changed: false }, refused: null, side: s.mode === 'map' && !s.run ? 'check' : s.side, selected: s.mode === 'map' && !s.run ? null : s.selected }));
        say(tr('Опубликовано, версия {version}. Новые заявки пойдут по ней', { version: r.version }));
      } catch (e) {
        if (!(e instanceof ApiFail)) throw e;
        if (e.status === 409) return set({ saving: 'conflict', saveError: e.message });
        if (e.code === 'issues') {
          const issues = Object.entries(e.fields).flatMap(([stepId, text]) => text.split('\n').map((x) => ({ stepId, text: x })));
          set({ refused: { def: doc.def, issues }, side: 'check', run: null });
        }
        say(e.message);
      }
    },
    restore: async (version) => {
      if (!(await get().flush())) return;
      const { item, rev, doc } = get();
      if (!item || !doc) return;
      try {
        const r = await api.post<{ rev: number; def: ProcessDef }>(`/processes/${item.id}/versions/${version}/restore`, { rev });
        const next = { ...doc, def: r.def };
        set((s) => ({ doc: next, stored: next, rev: r.rev, past: [...s.past, doc], future: [], viewing: null, selected: null, side: 'settings', item: s.item && { ...s.item, changed: version !== s.item.published } }));
        say(tr('Версия {version} теперь в черновике', { version }), () => get().undo());
      } catch (e) {
        say((e as Error).message);
      }
    },
    reload: async () => {
      const id = get().item?.id;
      if (!id) return;
      const p = await api.get<ProcessFull>(`/processes/${id}`);
      const doc = toDoc(p);
      set({ item: p, doc, stored: doc, rev: p.rev, saving: 'saved', saveError: '', past: [], future: [], selected: null, viewing: null });
    },

    setDrag: (drag) => set({ drag, drop: null }),
    setDrop: (drop) => {
      if (get().drop !== drop) set({ drop });
    },
    beginRun: (w) => {
      const run = startRun(w);
      set({ run, side: 'run', mode: 'map', viewing: null, selected: null, focusRole: null, reveal: run.current ? show(run.current) : null });
    },
    stepRun: (w, choice) => {
      const { run, reveal } = get();
      if (!run) return;
      const next = advance(run, w, choice);
      set({ run: next, reveal: next.current ? show(next.current) : reveal });
    },
    endRun: () => set({ run: null, side: 'settings' }),
  };
});
