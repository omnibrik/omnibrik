// Отметки активной работы. Отсюда уходят только номера минут: ни нажатий, ни адресов страниц здесь нет.
import { useEffect } from 'react';
import { ACTIVE_FOR, LATE_MARKS } from '@crm/shared/worktime';
import { api, refresh } from '../../app/api';
import { useMe } from '../../app/session';
import { lastActed } from '../settings/signin/idle';
import { useTimeNow } from './data';

const MINUTE = 60_000;
/** Очередь общая для вкладок и своя у каждого, кто входит на этом компьютере. */
const keyOf = (userId: string) => `crm-time:${userId}`;
function queued(key: string): number[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? list.filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}
function keep(key: string, minutes: number[]): void {
  if (minutes.length) localStorage.setItem(key, JSON.stringify(minutes));
  else localStorage.removeItem(key);
}

/** Раз в минуту отмечает, что человек работает: вкладка на экране и он недавно что-то делал. Что не ушло из-за обрыва связи, уйдёт следующей отметкой. */
export function useTracker(): void {
  const { id } = useMe();
  const { data, dataUpdatedAt } = useTimeNow();
  const on = !!data?.activity;
  // Часы компьютера бывают сбиты, поэтому минуты считаем по часам сервера.
  const first = data ? data.now - dataUpdatedAt : 0;
  useEffect(() => {
    const key = keyOf(id);
    if (!on) return keep(key, []);
    let skew = first;
    let sent = 0;
    let busy = false;
    const present = () => Math.floor((Date.now() + skew) / MINUTE);
    const waiting = () => queued(key).filter((m) => m > present() - LATE_MARKS && m <= present());
    const note = () => {
      const now = present();
      if (document.visibilityState !== 'visible' || Date.now() - lastActed() > ACTIVE_FOR * MINUTE || sent === now) return;
      keep(key, [...new Set([...waiting(), now])]);
    };
    const send = async () => {
      const list = waiting();
      if (busy || !list.length) return;
      busy = true;
      try {
        const r = await api.post<{ on: boolean; now: number }>('/time/marks', { minutes: list });
        skew = r.now - Date.now();
        sent = Math.max(...list);
        keep(key, queued(key).filter((m) => !list.includes(m)));
        if (!r.on) void refresh('/time/now');
      } catch {
        // Связи нет: минуты остаются в очереди.
      }
      busy = false;
    };
    const timer = setInterval(() => { note(); void send(); }, 15_000);
    note();
    void send();
    // Вкладку закрывают или убирают с экрана: последняя минута уходит сразу, не дожидаясь ответа.
    const leave = () => {
      const list = waiting();
      if (document.visibilityState !== 'hidden' || !list.length) return;
      void fetch('/api/time/marks', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-crm': '1', 'x-away': '1' }, body: JSON.stringify({ minutes: list }) })
        .then((r) => { if (r.ok) keep(key, queued(key).filter((m) => !list.includes(m))); }, () => undefined);
    };
    document.addEventListener('visibilitychange', leave);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', leave);
    };
    // Поправка часов нужна только на старте, дальше её уточняет каждый ответ.
  }, [id, on]);
}
