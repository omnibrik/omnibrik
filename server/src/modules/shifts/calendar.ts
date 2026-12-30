// Мои смены в личной ссылке на календарь.
import { tr } from '@crm/shared/i18n';
import type { IcsEvent } from '@crm/shared/ics';
import { hoursText } from '@crm/shared/shifts';
import { config } from '../../config.ts';
import type { Db, Fragment } from '../../db.ts';
import { loadWorkdays } from '../engine/time.ts';
import { published } from './store.ts';

export async function shiftEvents(db: Db, userId: string, from: string, to: string, max: number): Promise<IcsEvent[]> {
  const { timezone } = await loadWorkdays(db);
  const names = new Map((await db<{ id: string; name: string }[]>`select id, name from shift_kinds`).map((k) => [k.id, k.name]));
  const changed = new Map((await db<{ id: string; changed_at: Date }[]>`select id, changed_at from shifts where user_id = ${userId}`).map((s) => [s.id, s.changed_at]));
  const list = await published(db, timezone, db`s.user_id = ${userId} and s.day between ${from}::date and ${to}::date` as unknown as Fragment);
  return list.slice(0, max).map((s) => ({
    uid: `shift-${s.id}@crm`, title: s.kindId && names.has(s.kindId) ? tr('Смена «{name}»', { name: names.get(s.kindId)! }) : tr('Смена {time}', { time: hoursText(s) }),
    about: [s.rest ? tr('Перерыв {n} мин', { n: s.rest }) : '', s.note].filter(Boolean).join('. '), url: `${config.publicUrl}/shifts?day=${s.day}`, at: s.start, minutes: Math.round((s.end.getTime() - s.start.getTime()) / 60_000), changed: changed.get(s.id) ?? s.start,
  }));
}
