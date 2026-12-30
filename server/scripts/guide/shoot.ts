// Снимки для гайда: сцена говорит, кто смотрит, какую страницу, что нажать и какие места отметить номерами.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Box, Browser, Page } from '../browser.ts';
import type { Frame, Mark, Side } from './book.ts';
import type { Shop } from './demo.ts';
import { root, ZONE, type Person, type Stand } from './stand.ts';

export type Who = 'admin' | 'vera' | 'igor' | 'mark' | 'lina' | 'dan' | 'nobody';
export interface Shot {
  who: Who;
  /** Адрес страницы. */
  open: string | ((x: Shop) => string | Promise<string>);
  /** Что сделать на странице перед снимком. */
  act?: (p: Page, x: Shop) => Promise<void>;
  /** Что сделать после снимка. */
  after?: (p: Page, x: Shop) => Promise<void>;
  /** Что обвести: место в списке это номер шага. null: шаг без рамки. Несколько мест обводятся вместе. */
  marks?: (string | string[] | { at: string | string[]; side: Side } | null)[];
  /** Снять не весь экран, а эти места и немного вокруг. */
  clip?: { of: string | string[]; pad?: number };
  /** Ширина и высота окна. */
  size?: [number, number];
  phone?: boolean;
}
/** Страница гайда и её снимки. */
export interface Scene {
  id: string;
  /** Снимать на пустой системе, до того как в ней появилась мастерская. */
  empty?: boolean;
  shots: Shot[];
}
export const SIZE: [number, number] = [1120, 868];
const PHONE: [number, number] = [390, 780];
export const shotsDir = (lang: string) => resolve(root, `.verify/guide-shots/${lang}`);

const union = (list: Box[]): Box => {
  const x = Math.min(...list.map((b) => b.x));
  const y = Math.min(...list.map((b) => b.y));
  return { x, y, width: Math.max(...list.map((b) => b.x + b.width)) - x, height: Math.max(...list.map((b) => b.y + b.height)) - y };
};
export class Camera {
  /** Открыта одна страница: каждая лишняя занимает около сотни мегабайт. */
  private last: { key: string; page: Page } | null = null;
  readonly problems: string[] = [];
  private s: Stand;
  private b: Browser;
  private people: Map<Who, Person>;
  constructor(s: Stand, b: Browser, people: Map<Who, Person>) {
    this.s = s;
    this.b = b;
    this.people = people;
    mkdirSync(shotsDir(s.lang), { recursive: true });
  }
  /** У каждого человека своё окно: вход, размер и память страницы не смешиваются. */
  private async page(who: Who, size: [number, number], phone: boolean): Promise<Page> {
    const key = `${who}:${size.join('x')}:${phone}`;
    if (this.last?.key === key) return this.last.page;
    await this.last?.page.close();
    this.last = null;
    const page = await this.b.page({ width: size[0], height: size[1], scale: 0, phone, lang: this.s.lang === 'ru' ? 'ru-RU' : 'en-US', timezone: ZONE });
    const person = this.people.get(who);
    if (person?.cookie) {
      const [name, value] = person.cookie.split('=');
      await page.send('Network.setCookie', { name, value, url: this.s.url, httpOnly: true });
    }
    this.last = { key, page };
    return page;
  }
  async take(scene: Scene, x: Shop): Promise<Frame[]> {
    const out: Frame[] = [];
    for (const [i, shot] of scene.shots.entries()) {
      const size = shot.size ?? (shot.phone ? PHONE : SIZE);
      const p = await this.page(shot.who, size, !!shot.phone);
      const at = typeof shot.open === 'string' ? shot.open : await shot.open(x);
      if (at) await p.go(at.startsWith('http') ? at : `${this.s.url}${at}`);
      await p.settle(300);
      await shot.act?.(p, x);
      await p.settle(300);
      // Всплывающие сообщения и мигающий курсор на снимке лишние.
      await p.js(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
        for (const e of document.querySelectorAll<HTMLElement>('.toast-zone')) e.style.visibility = 'hidden';
      });
      // «all .icon-btn»: не первое место, а все сразу.
      const every = (css: string) => p.js<Box[]>((q: string) => [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => ({ x: b.x, y: b.y, width: b.width, height: b.height })), css);
      const boxes = async (sel: string | string[]) => union((await Promise.all([sel].flat().map(async (q) => (q.startsWith('all ') ? every(q.slice(4)) : [await p.box(q, false, 2500)])))).flat());
      const area = shot.clip ? await boxes(shot.clip.of) : { x: 0, y: 0, width: size[0], height: size[1] };
      const pad = shot.clip ? (shot.clip.pad ?? 16) : 0;
      const clip = { x: Math.max(0, area.x - pad), y: Math.max(0, area.y - pad), width: 0, height: 0 };
      clip.width = Math.min(size[0], area.x + area.width + pad) - clip.x;
      clip.height = Math.min(size[1], area.y + area.height + pad) - clip.y;
      const marks: Mark[] = [];
      for (const [n, sel] of (shot.marks ?? []).entries()) {
        if (!sel) continue;
        const near = typeof sel === 'string' || Array.isArray(sel) ? { at: sel, side: 'left' as const } : sel;
        const b = await boxes(near.at);
        const m = near.side === 'left' || near.side === 'right' ? 6 : 3;
        const left = Math.max(clip.x + 2, b.x - m);
        const top = Math.max(clip.y + 2, b.y - m);
        marks.push({ n: n + 1, side: near.side, x: left - clip.x, y: top - clip.y, width: Math.min(clip.x + clip.width - 2, b.x + b.width + m) - left, height: Math.min(clip.y + clip.height - 2, b.y + b.height + m) - top });
        if (b.y > clip.y + clip.height || b.x > clip.x + clip.width || b.y + b.height < clip.y) this.problems.push(`${scene.id}: место ${n + 1} не попало на снимок`);
      }
      const file = join(shotsDir(this.s.lang), `${scene.id}-${i + 1}.png`);
      // Весь экран снимается без вырезки: от неё вложенный PDF меняет размер.
      writeFileSync(file, await p.shot(shot.clip ? { clip } : {}));
      out.push({ file, width: clip.width, height: clip.height, marks, phone: !!shot.phone });
      await shot.after?.(p, x);
      if (p.errors.length) this.problems.push(...p.errors.splice(0).map((e) => `${scene.id}: ${e}`));
    }
    return out;
  }
}
