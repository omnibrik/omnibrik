// Странное, но живое: очень узкое окно и масштаб 200%, тёмная тема, две вкладки, выход в соседней, обрыв связи, перезагрузка посреди сохранения, «Назад» из окна, вставка с переводами строк.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser } from '../browser.ts';
import { Crawl } from './crawl.ts';
import type { Item } from './eye.ts';
import type { Farm } from './farm.ts';
import type { Made } from './fill.ts';
import { Walker, type Place, type Report } from './walker.ts';

/** Окна, которые открываются одной кнопкой и создают новое. */
const MAKERS: [page: string, button: string][] = [
  ['/people/teams', 'Создать команду'], ['/people', 'Добавить сотрудника'], ['/bases', 'Создать базу'], ['/people/roles', 'Создать роль'], ['/finance/operations', 'Расход'], ['/company', 'Написать новость'], ['/company/chats', 'Новая группа'], ['/settings/secrets', 'Добавить секрет'], ['/settings/api', 'Создать ключ'], ['/settings/api/hooks', 'Создать веб-хук'], ['/knowledge', 'Новая статья'], ['/finance/settings', 'Добавить счёт'], ['/reports', 'Создать отчёт'], ['/processes', 'Создать процесс'],
];
const LINES = 'first line\nsecond line\r\n\tthird line';

/** На телефоне «Назад» закрывает карточку. Если закрытие само кладёт в историю запись, «Назад» ходит по кругу и на прежнюю страницу не возвращает никогда. */
export async function backOut(w: Walker, pages: string[]): Promise<void> {
  const row = pages.find((x) => /^\/bases\/.*\?row=/.test(x));
  const cards: [from: string, card: string][] = [['/company/structure', 'a[href^="/company/people/"]']];
  if (row) cards.push([row.split('?')[0], '.row-list button']);
  for (const [from, card] of cards) for (const cross of [true, false]) {
    await w.open('/tasks');
    await w.open(from);
    await w.page.js(`document.querySelector('${card}')?.click()`);
    await w.settle(700);
    if (!(await w.page.js<boolean>("!!document.querySelector('[role=dialog]')"))) { await w.report.add(w, { kind: 'странное поведение', text: 'карточка не открылась', at: from }); continue; }
    if (cross) { await w.page.js("document.querySelector('[role=dialog] .dialog-head .icon-btn')?.click()"); await w.settle(500); }
    for (let i = 0; i < 4 && (await w.page.js<string>('location.pathname')) !== '/tasks'; i++) { await w.page.js('history.back()'); await w.settle(500); }
    const at = await w.page.js<string>('location.pathname');
    if (at !== '/tasks') await w.report.add(w, { kind: 'странное поведение', text: `«Назад» четыре раза, а прежней страницы нет${cross ? ' (закрыли крестиком)' : ''}`, at: from });
  }
}

export async function testOdd(farm: Farm, browser: Browser, report: Report, made: Made, o: { until: number; said: (x: string) => void }): Promise<void> {
  const late = () => Date.now() > o.until;
  const scene = async (name: string, place: Place, run: (w: Walker) => Promise<void>) => {
    if (late()) return;
    const from = Date.now();
    const before = report.hard().length;
    const w = await new Walker(farm, place, report).begin(browser);
    w.note = name;
    try {
      await run(w);
    } catch (e) {
      await report.add(w, { kind: 'обход остановился', text: String((e as Error).message).slice(0, 300), at: name });
    }
    await w.close().catch(() => {});
    await farm.restore();
    o.said(`${name}: ${((Date.now() - from) / 1000).toFixed(0)} с, нового сломанного ${report.hard().length - before}`);
  };

  /** Открывает окно создания. null: такой кнопки на странице нет. */
  const maker = async (w: Walker, page: string, button: string): Promise<Item | null> => {
    await w.open(page);
    const item = w.look.items.find((i) => i.label === w.tr(button)) ?? w.look.items.find((i) => i.kind === 'button' && !i.place.startsWith('меню') && /создать|добавить|новая|новый|написать|create|add|new|write/i.test(i.label));
    if (!item) return null;
    await w.press(item);
    return item;
  };
  const inputs = (w: Walker) => w.look.items.filter((i) => i.kind === 'field' && i.type !== 'search');
  const type = async (w: Walker, text?: string) => {
    for (const { sig } of inputs(w)) {
      const i = w.look.items.find((x) => x.sig === sig);
      if (i) { await w.put(i, text ?? w.usual(i)); await w.see(); }
    }
  };
  const submit = (w: Walker) => w.look.items.find((i) => i.submit);
  const net = (w: Walker, offline: boolean) => w.page.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const text = (w: Walker) => w.page.js<string>(`[...document.querySelectorAll('input:not([type=search]),textarea')].map((e) => e.value).join('|')`);

  for (const width of [1440, 390]) {
    await scene(`вставка с переводами строк ${width}`, { who: 'admin', width }, async (w) => {
      for (const [page, button] of MAKERS) if (!late() && (await maker(w, page, button))) { await type(w, LINES); const b = submit(w); if (b) await w.press(b); await w.shutAll(); }
    });
    await scene(`Esc и «Назад» на полпути ${width}`, { who: 'admin', width }, async (w) => {
      for (const [page, button] of MAKERS) {
        if (late()) continue;
        // Страница, на которую вернёт «Назад»: иначе первой в этой вкладке была бы пустая.
        await w.open('/me/profile');
        if (!(await maker(w, page, button))) continue;
        await type(w);
        const [was, layers] = [await text(w), w.look.layers.length];
        if (!layers) continue;
        // Esc: либо окно закрылось, либо спросило. «Остаться» возвращает всё набранное.
        await w.page.key('Escape');
        await w.settle();
        const look = await w.check();
        if (look.layers.length > layers || look.layers.at(-1) === w.tr('Закрыть без сохранения?')) {
          const stay = look.items.find((i) => i.label === w.tr('Остаться'));
          if (stay) await w.press(stay);
          if ((await text(w)) !== was) await report.add(w, { kind: 'пропало набранное', text: `после «Остаться» на ${page}`, at: button });
        }
        w.trail.push('Назад');
        await w.page.js('void history.back()').catch(() => {});
        await w.settle();
        await w.check();
        if (!(await w.page.js<string>('location.href')).startsWith(farm.url)) await report.add(w, { kind: 'странное поведение', text: `«Назад» из окна увёл с сайта: ${page}`, at: button });
        await w.shutAll();
      }
    });
    await scene(`нет связи ${width}`, { who: 'admin', width }, async (w) => {
      for (const [page, button] of MAKERS) {
        if (late() || !(await maker(w, page, button))) continue;
        await type(w);
        const was = await text(w);
        await net(w, true);
        w.trail.push('связь пропала');
        const b = submit(w);
        if (b) await w.press(b);
        if (b && (await text(w)) !== was) await report.add(w, { kind: 'пропало набранное', text: `без связи на ${page}`, at: button });
        await net(w, false);
        w.trail.push('связь вернулась');
        await sleep(400);
        await w.settle(300);
        // Красное в консоли «Failed to load» во время обрыва это сама сеть, а не ошибка страницы.
        w.page.errors.splice(0);
        await w.check();
        const again = submit(w);
        if (again) await w.press(again);
        await w.shutAll();
      }
    });
  }
  await scene('перезагрузка посреди сохранения', { who: 'admin', width: 1440 }, async (w) => {
    for (const [page, button] of MAKERS) {
      if (late() || !(await maker(w, page, button))) continue;
      await type(w);
      const b = submit(w);
      if (!b) continue;
      const aim = await w.page.js<{ x: number; y: number } | null>(`__eye.aim(${b.n})`);
      if (aim) await w.page.tap(aim.x, aim.y);
      w.trail.push(`«${b.label}» и сразу перезагрузка`);
      await w.page.send('Page.reload');
      await w.settle(200);
      await w.check();
    }
  });
  await scene('быстрые «Назад» и «Вперёд»', { who: 'admin', width: 1440 }, async (w) => {
    for (const url of ['/', '/tasks', '/bases', made.pages.find((x) => x.includes('?row=')) ?? '/people', '/settings', '/reports', '/shifts']) await w.open(url);
    for (const go of [-1, -1, -1, 2, -3, 1, 1, 1, 1, -4, 3]) {
      w.trail.push(go < 0 ? `Назад ${-go}` : `Вперёд ${go}`);
      await w.page.js(`void history.go(${go})`).catch(() => {});
      await sleep(40);
    }
    await w.settle(300);
    await w.check();
  });
  await scene('две вкладки одной страницы', { who: 'admin', width: 1440 }, async (a) => {
    const b = await new Walker(farm, { who: 'admin', width: 1440 }, report).begin(browser, a.page);
    b.note = 'вторая вкладка';
    for (const url of ['/people/teams', '/settings', '/settings/choices', '/finance/settings', '/company', '/bases', ...made.pages.filter((x) => /^\/(bases|processes)\/[^/?]+(\/settings)?$/.test(x)).slice(0, 3)]) {
      await a.open(url);
      await b.open(url);
      // Обе меняют первое же поле или переключатель и сохраняют.
      for (const x of [a, b]) {
        const field = x.look.items.find((i) => (i.kind === 'field' && i.type !== 'search' && !/найти|find|поиск|search/i.test(i.label)) || i.kind === 'check');
        if (field?.kind === 'field') await x.put(field, `Tab ${x === a ? 'one' : 'two'}`);
        else if (field) await x.press(field);
        await x.see();
        const save = x.look.items.find((i) => i.submit || /^(сохранить|save)/i.test(i.label));
        if (save) await x.press(save);
      }
      for (const x of [a, b]) { await x.settle(300); await x.check(); }
    }
    await b.close();
  });
  await scene('выход в соседней вкладке', { who: 'lead', width: 1440 }, async (a) => {
    const b = await new Walker(farm, { who: 'lead', width: 1440 }, report).begin(browser, a.page);
    b.note = 'вторая вкладка';
    await b.open('/tasks');
    await maker(a, '/processes', 'Запустить');
    await type(a, 'Not saved yet');
    const was = await text(a);
    await b.page.js(`fetch('/api/logout', { method: 'POST', headers: { 'x-crm': '1' } }).then(() => 1)`);
    b.trail.push('вышел');
    const save = submit(a);
    if (save) await a.press(save);
    await a.settle(400);
    await a.check();
    const asks = await a.page.js<boolean>(`!!document.querySelector('input[type=password]')`);
    if (!asks) await report.add(a, { kind: 'странное поведение', text: 'в соседней вкладке вышли, а здесь не предлагают войти', at: a.look.path });
    void was;
    await b.open('/tasks');
    if (!b.look.gate) await report.add(b, { kind: 'странное поведение', text: 'после выхода страница открывается без входа', at: '/tasks' });
    await b.close();
  });
  await scene('«Назад» после карточки со своим адресом', { who: 'admin', width: 390 }, (w) => backOut(w, made.pages));
  await scene('страницы без входа', { who: 'никто', width: 390 }, async (w) => {
    const c = new Crawl(w);
    for (const url of made.outside) await c.page(url, { depth: 3, cap: 12, until: Math.min(o.until, Date.now() + 60_000) });
    for (const url of ['/', '/tasks', '/settings']) await w.open(url);
  });
  for (const width of [1440, 390]) await scene('кабинет клиента', { who: 'клиент', width }, async (w) => {
    const c = new Crawl(w);
    for (const url of made.client) await c.page(url, { depth: 3, cap: 12, until: Math.min(o.until, Date.now() + 60_000) });
  });
  await scene('правый щелчок и перетаскивание', { who: 'admin', width: 1440 }, async (w) => {
    for (const url of ['/', '/settings/menu', '/shifts/team', '/people/roles', '/settings/sections', ...made.pages.filter((x) => /^\/(bases|processes|reports)\/[^/?]+$|^\/calculators\/.*edit|^\/settings\/sections\//.test(x)).slice(0, 8)]) {
      if (late()) return;
      await w.open(url);
      const list = w.look.items.filter((i) => !i.place.startsWith('меню') && !i.place.startsWith('вкладки') && i.kind !== 'field');
      for (const { sig } of list.slice(0, 14)) {
        const i = w.look.items.find((x) => x.sig === sig);
        if (!i) continue;
        await w.press(i, { right: true });
        const again = w.look.items.find((x) => x.sig === sig);
        if (again) { await w.drag(again, 1430, 5); await w.check(); }
        if (w.look.path.split('?')[0] !== url.split('?')[0]) await w.open(url);
        await w.shutAll();
      }
    }
  });
}
