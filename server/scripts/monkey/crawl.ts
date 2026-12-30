// Обход: на каждой странице нажать каждую разную кнопку, а в открывшемся окне то же самое, вглубь до трёх уровней.
import type { Item, Look } from './eye.ts';
import { pattern, type Walker } from './walker.ts';

/** who: под кем форма нашлась. Под другим человеком на той же странице может не быть такой кнопки. */
export interface Form { url: string; path: string[]; name: string; submit: string; who: string }
export interface Reach { depth: number; /** Сколько похожих кнопок в одном месте нажимать. */ cap: number; until: number }

/** Выход из системы, пробная копия и обновление идут отдельно, в самом конце. */
const LAST = /^(Выйти|Sign out|Выйти на всех|Создать копию|Create the copy|Создать пробную копию|Create a test copy|Восстановить|Restore|Обновить до)/i;
/** Звонок и письмо открывают другую программу. Браузер спрашивает о ней своим окном, а без экрана закрыть его некому: дальше не нажималась бы ни одна кнопка. */
const OUTSIDE = /^(Позвонить, не показывая|Написать письмо, не показывая|Call without|Email without|Write an email without|Send an email without)/i;
const ORDER: Record<Item['kind'], number> = { field: 0, file: 1, select: 2, button: 2, option: 2, tab: 3, check: 4, link: 5 };
const weight = (i: Item) => (i.danger ? 9 : i.close ? 8 : i.submit ? 7 : ORDER[i.kind]);
/** Чужие сайты и то, что нажимается отдельно. */
export const avoid = (i: Item, home: string) => (i.kind === 'link' && !!i.href && !i.href.startsWith(home) && !i.href.startsWith('blob:')) || LAST.test(i.label) || OUTSIDE.test(i.label);

export class Crawl {
  readonly w: Walker;
  /** Общее на все страницы: меню, вкладки настроек и ссылки нажимаются по одному разу. */
  private done = new Set<string>();
  readonly forms = new Map<string, Form>();
  /** Страницы, на которые привели ссылки. */
  readonly found = new Map<string, string>();
  lost = 0;
  constructor(w: Walker) { this.w = w; }

  async page(url: string, o: Reach): Promise<void> {
    const { w } = this;
    const here = pattern(url).split('?')[0];
    const places = new Map<string, number>();
    const work: { sig: string; path: string[]; item: Item }[] = [];
    const admit = (look: Look, path: string[]) => {
      const fresh: typeof work = [];
      for (const item of look.items) {
        const shared = item.kind === 'link' || /^(меню|вкладки)\|/.test(item.place);
        const key = shared ? item.sig : `${here}|${item.sig}`;
        if (this.done.has(key) || avoid(item, w.farm.url)) continue;
        const place = `${path.length ? path.at(-1) : ''}|${item.place}`;
        const n = places.get(place) ?? 0;
        if (n >= (item.kind === 'option' && /listbox|picker/.test(item.place) ? Math.min(3, o.cap) : item.place.includes('icon-grid') ? 2 : o.cap)) continue;
        places.set(place, n + 1);
        this.done.add(key);
        fresh.push({ sig: item.sig, path, item });
      }
      const fields = look.items.filter((i) => i.kind === 'field' || i.kind === 'file' || i.kind === 'check').length;
      const submit = look.items.find((i) => i.submit);
      if (fields && submit && !avoid(submit, w.farm.url)) {
        const name = `${here} ${look.layers.at(-1) ?? ''}`.trim();
        if (!this.forms.has(name)) this.forms.set(name, { url, path, name, submit: submit.sig, who: w.place.who });
      }
      work.push(...fresh.sort((a, b) => weight(b.item) - weight(a.item)));
    };
    admit(await w.open(url), []);
    while (work.length && Date.now() < o.until) {
      const spot = work.pop()!;
      const item = await this.reach(url, spot.sig, spot.path);
      if (!item) {
        this.lost++;
        continue;
      }
      if (item.kind === 'field') {
        await w.press(item);
        const again = w.look.items.find((i) => i.sig === item.sig);
        if (again && again.type !== 'file') await w.put(again, w.usual(again));
        const look = await w.check();
        if (spot.path.length < o.depth) admit(look, [...spot.path, spot.sig]);
        continue;
      }
      const look = await w.press(item);
      for (const x of w.opened.splice(0)) {
        const path = x.startsWith(w.farm.url) ? x.slice(w.farm.url.length) : '';
        if (path && !path.startsWith('/api/') && !this.found.has(pattern(path))) this.found.set(pattern(path), path);
      }
      if (look.gate) {
        await this.w.farm.restore();
        await w.login();
        await w.open(url);
        continue;
      }
      if (look.path.split('?')[0] !== url.split('?')[0]) {
        const next = pattern(look.path);
        if (!this.found.has(next)) this.found.set(next, look.path);
        w.report.pages.add(next);
        await this.back(url);
        continue;
      }
      if (spot.path.length + 1 < o.depth || look.layers.length) if (spot.path.length < o.depth) admit(look, [...spot.path, spot.sig]);
    }
    if (work.length) console.log(`  не успели на ${here}: осталось ${work.length}`);
  }
  /** «Назад» браузера: заодно проверяется, что оно возвращает на ту же страницу. */
  private async back(url: string): Promise<void> {
    const { w } = this;
    w.trail.push('Назад');
    await w.page.js('void history.back()').catch(() => {});
    await w.settle();
    const look = await w.see();
    if (look.path.split('?')[0] !== url.split('?')[0] || look.layers.length) await w.open(url);
    else await w.check();
  }
  /** Приводит страницу в вид, где эта кнопка есть. */
  async reach(url: string, sig: string, path: string[]): Promise<Item | null> {
    const { w } = this;
    const find = (s = sig) => w.look.items.find((i) => i.sig === s) ?? null;
    if (find()) return find();
    for (let i = 0; w.look.layers.length && i < 5; i++) {
      await w.shut();
      if (find()) return find();
    }
    for (const fresh of [false, true]) {
      if (fresh || w.look.layers.length || w.look.path.split('?')[0] !== url.split('?')[0]) await w.open(url);
      let ok = true;
      for (const step of path) {
        const item = find(step);
        // Уже нажатое и открытое второй раз нажимать нельзя: закроется.
        if (!item) { ok = !!find(); if (ok) break; continue; }
        await w.press(item, { calm: true });
        if (find()) return find();
        ok = true;
      }
      if (ok && find()) return find();
      if (!path.length && fresh) break;
    }
    return null;
  }
}
