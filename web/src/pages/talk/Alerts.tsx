// Звук и уведомление браузера, когда клиент написал. Работают, пока CRM открыта хоть в одной вкладке.
import { useEffect } from 'react';
import { useLocation } from 'wouter';
import type { ClientAlert, InboxHabits } from '@crm/shared/talk';
import { api, queryClient } from '../../app/api';
import { onClient, tellNews } from './bell';
import { HABITS, useHabits } from './habits';

/** Две короткие тихие ноты. Файла со звуком нет: браузер играет их сам. */
let sound: AudioContext | null = null;
export async function chime(): Promise<void> {
  sound ??= new AudioContext();
  await sound.resume();
  for (const [i, hz] of [784, 1047].entries()) {
    const [tone, volume] = [sound.createOscillator(), sound.createGain()];
    const at = sound.currentTime + i * 0.13;
    tone.frequency.value = hz;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.12, at + 0.015);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
    tone.connect(volume).connect(sound.destination);
    tone.start(at);
    tone.stop(at + 0.35);
  }
}

/** Вкладок несколько, а сказать должна одна: кто первым взял замок, та и говорит. */
function first(id: string): Promise<boolean> {
  const name = `crm-client:${id}`;
  // Без https замков нет: хватит отметки в общей памяти браузера.
  if (!navigator.locks) {
    const free = localStorage.getItem('crm-client-last') !== id;
    localStorage.setItem('crm-client-last', id);
    return Promise.resolve(free);
  }
  return new Promise((done) => {
    void navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
      done(!!lock);
      if (lock) await new Promise((later) => setTimeout(later, 5000));
    });
  });
}

export const canPopup = (): boolean => 'Notification' in window;
async function popup(a: ClientAlert, go: (url: string) => void): Promise<void> {
  if (!canPopup() || Notification.permission !== 'granted') return;
  const url = `/inbox/${a.dialogId}`;
  // tag: новое сообщение того же клиента заменяет прежнее уведомление, а не складывается в стопку.
  const look = { body: a.text, tag: a.dialogId, renotify: true, icon: '/api/brand/icon/180', data: { url } };
  try {
    const n = new Notification(a.name, look);
    n.onclick = () => { n.close(); window.focus(); go(url); };
  } catch {
    // Андроид показывает уведомления только через service worker. Нажатие обработает он же: web/public/sw.js.
    await (await navigator.serviceWorker?.getRegistration())?.showNotification(a.name, look);
  }
}

export function ClientAlerts() {
  const [, go] = useLocation();
  const habits = useHabits();
  const wants = !!habits?.sound;
  useEffect(() => {
    onClient(async (id) => {
      const now = queryClient.getQueryData<InboxHabits>([HABITS]);
      const hidden = document.visibilityState === 'hidden';
      // «Входящие» на экране: о новом скажет строка над списком, и в каждой вкладке своя.
      const here = !hidden && /^\/inbox(\/|$)/.test(location.pathname);
      if (!here && !now?.sound && !now?.popup) return;
      // Вкладка, на которую смотрят, решает первой: может быть, этот диалог и так на экране.
      if (hidden) await new Promise((later) => setTimeout(later, 400));
      const mine = (now?.sound || now?.popup) && (await first(id));
      if (!here && !mine) return;
      const a = await api.get<ClientAlert>(`/inbox/alerts/${id}`).catch(() => null);
      if (!a || (!hidden && location.pathname === `/inbox/${a.dialogId}`)) return;
      if (here) tellNews({ id: a.dialogId, name: a.name });
      if (!mine) return;
      if (now.sound) void chime().catch(() => {});
      if (now.popup && hidden) void popup(a, go);
    });
    return () => onClient(null);
  }, [go]);
  // Браузер разрешает звук только после первого нажатия на странице.
  useEffect(() => {
    if (!wants) return;
    const wake = () => { sound ??= new AudioContext(); void sound.resume().then(off, () => {}); };
    const off = () => { removeEventListener('pointerdown', wake); removeEventListener('keydown', wake); };
    addEventListener('pointerdown', wake);
    addEventListener('keydown', wake);
    return off;
  }, [wants]);
  useEffect(() => {
    const open = (e: MessageEvent) => { const url = (e.data as { open?: unknown } | null)?.open; if (typeof url === 'string' && url.startsWith('/inbox/')) go(url); };
    navigator.serviceWorker?.addEventListener('message', open);
    return () => navigator.serviceWorker?.removeEventListener('message', open);
  }, [go]);
  return null;
}
