// Общее для графика: запросы, правки с отменой и короткие подписи.
import { useCallback, useEffect, useRef, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { can, ledFor } from '@crm/shared/rights';
import { hoursText, isNight, problemText, shiftDay, type BoardPerson, type Hours, type Problem, type ShiftBody, type ShiftEdit, type ShiftEdited, type ShiftKind, type ShiftView } from '@crm/shared/shifts';
import { api, refresh } from '../../app/api';
import { useMe } from '../../app/session';
import { say } from '../../ui/toast';

export const SHIFTS = ['/shifts', '/settings/shifts'];
/** Ведёт ли человек чей-то график: всех или своих команд. */
export function usePlans(): { all: boolean; any: boolean; teams: string[] } {
  const { access } = useMe();
  const [all, teams] = [can(access, 'schedule'), ledFor(access, 'schedule')];
  return { all, any: all || teams.length > 0, teams };
}

export interface Edits {
  /** Записывает правку. false: не получилось, человеку уже сказано почему. */
  send: (what: ShiftEdit | (() => Promise<ShiftEdited>), done?: string) => Promise<boolean>;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  /** После публикации прежние правки уже не вернуть. */
  forget: () => void;
}
/** Каждая правка сразу на сервере. Отмена это тоже правка, поэтому отменённое можно вернуть. */
export function useEdits(): Edits {
  const [back, setBack] = useState<string[]>([]);
  const [forth, setForth] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => { say((e as Error).message); return false; };
  const turn = async (from: string[], setFrom: typeof setBack, setTo: typeof setBack, done: string) => {
    const id = from.at(-1);
    if (!id) return;
    setBusy(true);
    try {
      const r = await api.post<ShiftEdited>(`/shifts/edits/${id}/undo`);
      setFrom((x) => x.filter((y) => y !== id));
      if (r.edit) setTo((x) => [...x, r.edit!]);
      say(done);
      await refresh('/shifts');
    } catch (e) {
      // Правку уже опубликовали или поверх неё кто-то поработал: вернуть её нельзя, и предлагать незачем.
      setFrom((x) => x.filter((y) => y !== id));
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const latest = useRef<() => void>(() => {});
  const undo = () => void turn(back, setBack, setForth, tr('Отменено'));
  latest.current = undo;
  const send = useCallback<Edits['send']>(async (what, done) => {
    setBusy(true);
    try {
      const r = typeof what === 'function' ? await what() : await api.post<ShiftEdited>('/shifts/edit', what);
      if (r.edit) { setBack((x) => [...x.slice(-49), r.edit!]); setForth([]); }
      await refresh('/shifts');
      if (done && r.edit) say(done, () => latest.current());
      return true;
    } catch (e) {
      return fail(e);
    } finally {
      setBusy(false);
    }
  }, []);
  return { send, undo, redo: () => void turn(forth, setForth, setBack, tr('Возвращено')), canUndo: back.length > 0, canRedo: forth.length > 0, busy, forget: useCallback(() => { setBack([]); setForth([]); }, []) };
}
/** Ctrl+Z и Ctrl+Shift+Z, пока человек не печатает в поле и не открыл окно. */
export function useUndoKeys(e: Edits, on: boolean): void {
  const last = useRef(e);
  last.current = e;
  useEffect(() => {
    if (!on) return;
    const press = (x: KeyboardEvent) => {
      if (!(x.ctrlKey || x.metaKey) || x.code !== 'KeyZ' || last.current.busy || (x.target as HTMLElement).closest('input, textarea, [contenteditable], [role=dialog]')) return;
      x.preventDefault();
      if (x.shiftKey) last.current.redo();
      else last.current.undo();
    };
    document.addEventListener('keydown', press);
    return () => document.removeEventListener('keydown', press);
  }, [on]);
}

export const plain = ({ userId, teamId, roleId, kindId, day, from, to, rest, note }: ShiftBody): ShiftBody => ({ userId, teamId, roleId, kindId, day, from, to, rest, note });
export const fresh = (day: string, k: Pick<ShiftKind, 'from' | 'to' | 'rest'> & { id: string | null }, more: Partial<ShiftBody> = {}): ShiftBody => ({ userId: null, teamId: null, roleId: null, kindId: k.id, day, from: k.from, to: k.to, rest: k.rest, note: '', ...more });
export const colorOf = (s: Pick<ShiftBody, 'kindId'>, kinds: ShiftKind[]): string => kinds.find((k) => k.id === s.kindId)?.color ?? 'slate';
/** «9–18» и «9:30–18»: в узкой клетке нули ни к чему. */
const short = (t: string) => `${Number(t.slice(0, 2))}${t.slice(3) === '00' ? '' : t.slice(2)}`;
export const tight = (h: Hours): string => `${short(h.from)}–${short(h.to)}`;
export const hours = (minutes: number): string => tr('{n} ч', { n: (Math.round(minutes / 6) / 10).toLocaleString() });
export const range = (from: string, to: string): string[] => { const out: string[] = []; for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10)); return out; };

/** Полное описание смены одной строкой: подсказка и подпись для чтения с экрана. */
export function describe(s: ShiftView, o: { person?: string; kind?: string; role?: string; problems?: Problem[] }): string {
  return [
    o.person ?? tr('Свободная смена'), shiftDay(s.day), hoursText(s) + (isNight(s) ? ` ${tr('(до следующего дня)')}` : ''), o.kind, o.role, s.rest ? tr('перерыв {n} мин', { n: s.rest }) : null, s.note || null,
    s.draft === 'new' ? tr('ещё не опубликована') : s.draft === 'changed' ? (s.was ? tr('изменена, у людей пока {time}', { time: `${shiftDay(s.was.day)}, ${hoursText(s.was)}` }) : null) : s.draft === 'gone' ? tr('будет убрана после публикации') : null,
    ...(o.problems ?? []).map(problemText),
  ].filter(Boolean).join('. ');
}
export const activePeople = (list: BoardPerson[]): BoardPerson[] => list.filter((p) => p.manage && p.active);
