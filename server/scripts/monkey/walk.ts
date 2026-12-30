// Случайная прогулка: человек, экран и каждое действие выбраны по зерну. Упала: то же зерно повторит её.
import type { Browser } from '../browser.ts';
import { avoid } from './crawl.ts';
import type { Farm } from './farm.ts';
import { BAD } from './forms.ts';
import { ROLES } from './fill.ts';
import { Walker, type Report } from './walker.ts';

/** mulberry32: один и тот же ряд чисел от одного зерна. */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export async function walk(farm: Farm, browser: Browser, report: Report, pages: string[], o: { seed: number; steps: number; who: string | null; until: number; said: (x: string) => void }): Promise<void> {
  const roll = dice(o.seed);
  const any = <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)];
  await farm.restore();
  const who = o.who ?? any([...ROLES, 'admin', 'admin']);
  const width = any([1440, 1440, 390, 390, 1024]);
  const w = await new Walker(farm, { who, width, dark: roll() < 0.3 }, report).begin(browser);
  const before = report.hard().length;
  let step = 0;
  try {
    w.note = `прогулка ${o.seed}`;
    await w.open(any(pages));
    for (step = 1; step <= o.steps && Date.now() < o.until; step++) {
      w.note = `прогулка ${o.seed}, шаг ${step}`;
      const { look, page } = w;
      if (look.gate) {
        await w.login();
        await w.open(any(pages));
        continue;
      }
      const items = look.items.filter((i) => !avoid(i, farm.url));
      const what = roll();
      const item = items.length ? any(items) : null;
      if (what < 0.72 && item) {
        await w.press(item, what > 0.68 ? { times: 1 + Math.ceil(roll() * 2) } : {});
        const now = item.kind === 'field' && w.look.items.find((i) => i.sig === item.sig);
        if (now) await w.put(now, roll() < 0.5 ? w.usual(now) : any(BAD)[1]);
      } else if (what < 0.77) {
        const key = any(['Escape', 'Enter', 'Tab', 'ArrowDown', ' ']);
        w.trail.push(key);
        await page.key(key);
      } else if (what < 0.83) {
        const back = roll() < 0.7;
        w.trail.push(back ? 'Назад' : 'Вперёд');
        await page.js(`void history.${back ? 'back' : 'forward'}()`).catch(() => {});
      } else if (what < 0.92 || !item) await w.open(any(pages));
      else if (what < 0.94) {
        w.trail.push('перезагрузка');
        await page.send('Page.reload');
      } else if (what < 0.96) await w.press(item, { right: true });
      else if (what < 0.98) await w.drag(item, Math.round(roll() * width), Math.round(roll() * 800));
      else {
        w.trail.push('связь пропала и вернулась');
        await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        if (item) await w.press(item, { calm: true });
        await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      }
      w.opened = [];
      await w.settle();
      // Адрес мог уйти со страницы системы: «Назад» с самой первой.
      if (!(await page.js<string>('location.href').catch(() => '')).startsWith(farm.url)) await w.open(any(pages));
      else await w.check();
    }
  } catch (e) {
    await report.add(w, { kind: 'обход остановился', text: String((e as Error).message).slice(0, 300), at: `прогулка ${o.seed}, шаг ${step}` });
  }
  o.said(`прогулка ${o.seed}: ${who}, ${width}, шагов ${step - 1}, нового сломанного ${report.hard().length - before}`);
  await w.close().catch(() => {});
}
