// То, что выбивает из системы или меняет её целиком: выход, пароль администратора, чужие сеансы, пробная копия. Идёт последним.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser } from '../browser.ts';
import { PASSWORD } from '../guide/stand.ts';
import { Crawl } from './crawl.ts';
import type { Farm } from './farm.ts';
import { Walker, type Report } from './walker.ts';

const NEXT = 'novyi-klyuch-dlya-obhoda-2027';
export async function testLast(farm: Farm, browser: Browser, report: Report, o: { until: number; said: (x: string) => void }): Promise<void> {
  const scene = async (name: string, width: number, run: (w: Walker) => Promise<void>) => {
    if (Date.now() > o.until) return;
    const from = Date.now();
    const w = await new Walker(farm, { who: 'admin', width }, report).begin(browser);
    w.note = name;
    try {
      await run(w);
    } catch (e) {
      await report.add(w, { kind: 'обход остановился', text: String((e as Error).message).slice(0, 300), at: name });
    }
    await w.close().catch(() => {});
    o.said(`${name}: ${((Date.now() - from) / 1000).toFixed(0)} с`);
  };
  const must = async (w: Walker, ok: boolean, text: string) => { if (!ok) await report.add(w, { kind: 'странное поведение', text, at: w.look.path }); };
  const by = (w: Walker, text: string) => w.look.items.find((i) => i.label === w.tr(text));
  const click = async (w: Walker, text: string): Promise<boolean> => {
    const i = by(w, text);
    if (i) await w.press(i);
    return !!i;
  };
  const signIn = async (w: Walker, password: string) => {
    for (const [name, value] of [['Логин', 'admin'], ['Пароль', password]]) {
      const i = by(w, name);
      if (i) { await w.put(i, value); await w.see(); }
    }
    await click(w, 'Войти');
    await w.settle(300);
    await w.check();
  };

  for (const width of [1440, 390]) {
    await scene(`выход и вход ${width}`, width, async (w) => {
      await w.open('/tasks');
      if (width < 700) await click(w, 'Меню');
      // «Выйти» лежит в меню человека, а оно подписано его именем.
      const mine = await w.page.js<string>(`document.querySelector('.nav-item.profile')?.textContent.trim() ?? ''`);
      const card = w.look.items.find((i) => i.kind === 'button' && mine && i.label.replace(/\s/g, '').endsWith(mine.replace(/\s/g, '')));
      if (card) await w.press(card);
      if (!(await click(w, 'Выйти'))) return void (await must(w, false, 'не нашлась кнопка «Выйти»'));
      await must(w, w.look.gate, 'после «Выйти» нет страницы входа');
      await signIn(w, 'ne tot parol');
      await must(w, w.look.gate, 'вошёл с неверным паролем');
      await signIn(w, 'W'.repeat(5000));
      await must(w, w.look.gate, 'вошёл с паролем из 5000 знаков');
      await signIn(w, PASSWORD);
      await must(w, !w.look.gate, 'не вошёл с верным паролем');
    });
  }
  await scene('страница входа', 390, async (w) => {
    await w.page.send('Network.clearBrowserCookies');
    const c = new Crawl(w);
    await c.page('/', { depth: 3, cap: 12, until: Date.now() + 60_000 });
  });
  // На странице входа выбирали язык, и он остался у администратора.
  await farm.restore();
  await scene('пароль администратора', 1440, async (w) => {
    const start = async () => {
      await w.open('/me/security');
      for (let i = 0; i < 20 && !by(w, 'Сменить пароль'); i++) { await sleep(250); await w.see(); }
      await click(w, 'Сменить пароль');
    };
    await start();
    const fill = async (current: string, next: string) => {
      for (const [name, value] of [['Текущий пароль', current], ['Новый пароль', next]]) {
        const i = by(w, name);
        if (i) { await w.put(i, value); await w.see(); }
      }
      await click(w, 'Сохранить пароль');
      await w.settle(300);
      await w.check();
    };
    if (!by(w, 'Текущий пароль')) return void (await must(w, false, 'нет поля «Текущий пароль»'));
    for (const [current, next] of [['', ''], ['ne tot', NEXT], [PASSWORD, '123'], [PASSWORD, ' '.repeat(12)], [PASSWORD, 'W'.repeat(5000)]]) await fill(current, next);
    await start();
    await fill(PASSWORD, NEXT);
    await click(w, 'Выйти везде, кроме этого');
    const old = farm.person('admin');
    await must(w, await old.post('/login', { login: 'admin', password: PASSWORD }).then(() => false, () => true), 'старый пароль ещё действует');
    await must(w, await farm.person('admin').post('/login', { login: 'admin', password: NEXT }).then(() => true, () => false), 'новый пароль не подходит');
  });
  await farm.restore();
  await scene('пробная копия', 1440, async (w) => {
    await w.open('/settings/sandbox');
    const make = w.look.items.find((i) => /^(Создать|Create)/.test(i.label));
    if (!make) return void (await must(w, false, 'нет кнопки создания копии'));
    await w.press(make);
    for (let i = 0; i < 120 && !by(w, 'Открыть копию'); i++) { await sleep(1000); await w.see(); }
    if (!by(w, 'Открыть копию')) return void (await must(w, false, 'копия не создалась за две минуты'));
    await w.check();
    const c = new Crawl(w);
    for (const url of ['/settings/sandbox', '/settings/sandbox/check', '/settings/sandbox/deploy']) await c.page(url, { depth: 2, cap: 6, until: Date.now() + 60_000 });
    await w.open('/settings/sandbox');
    await click(w, 'Открыть копию');
    await w.settle(1000);
    for (const url of ['/', '/tasks', '/settings', '/bases']) await w.open(url);
  });
}
