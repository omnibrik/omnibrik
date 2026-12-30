// Формы: в каждое поле пустота, пробелы, 5000 знаков, эмодзи, разметка, минус, ноль, 1e30, дата 9999 года и негодный файл. Форма обязана ответить словами и не сломаться.
import type { Browser } from '../browser.ts';
import { Crawl, type Form } from './crawl.ts';
import type { Item } from './eye.ts';
import type { Farm } from './farm.ts';
import { Walker, type Report } from './walker.ts';

export const BAD: [name: string, text: string][] = [
  ['пустота', ''], ['пробелы', '     '], ['5000 знаков', 'W'.repeat(5000)], ['эмодзи', '😀👩‍👩‍👧🏳️‍🌈'], ['разметка', '<b>bold</b><img src=x onerror=alert(1)>'], ['минус', '-5'], ['ноль', '0'], ['огромное', '1e30'], ['дата 9999 года', '9999-12-31'],
];
const PICKED = /^(date|time|datetime-local|month|week)$/;
const fits = (i: Item, text: string): string | null => (!PICKED.test(i.type ?? '') ? (i.type === 'color' || i.type === 'range' ? null : text) : text === '' ? '' : text === '9999-12-31' ? (i.type === 'date' ? text : i.type === 'month' ? '9999-12' : i.type === 'datetime-local' ? `${text}T23:59` : null) : null);

export async function testForms(farm: Farm, browser: Browser, report: Report, forms: Form[], o: { width: number; until: number; brief: boolean; /** Сколько секунд портить поля одной формы по одному. */ each: number; said: (x: string) => void }): Promise<void> {
  let w!: Walker;
  let c!: Crawl;
  for (const form of [...forms].sort((a, b) => a.who.localeCompare(b.who))) {
    if (Date.now() > o.until) {
      o.said('формы: вышло время');
      break;
    }
    if (w?.place.who !== form.who) {
      await w?.close();
      w = await new Walker(farm, { who: form.who, width: o.width }, report).begin(browser);
      c = new Crawl(w);
    }
    const from = Date.now();
    let accepted = 0;
    let tries = 0;
    /** Чем форма ответила на последнюю неудачную отправку. */
    let why = '';
    const inputs = () => w.look.items.filter((i) => i.kind === 'field' && i.type !== 'search');
    const find = (sig: string) => w.look.items.find((i) => i.sig === sig);
    const reach = async (): Promise<boolean> => {
      if (await c.reach(form.url, form.submit, form.path)) return true;
      // «Сохранить» часто появляется, только когда что-то изменили или выбрали всё нужное.
      if (w.look.layers.length) await pick();
      if (find(form.submit)) return true;
      const last = form.path.at(-1);
      for (const { sig } of inputs().sort((a, b) => Number(b.sig === last) - Number(a.sig === last)).slice(0, 6)) {
        const i = find(sig);
        if (!i) continue;
        await w.put(i, w.usual(i));
        await w.settle();
        await w.see();
        if (find(form.submit)) return true;
      }
      // Полей для текста нет: меняем первый же список, где есть из чего выбрать.
      for (const { sig } of w.look.items.filter((i) => i.sig.includes('button.input.select|')).slice(0, 4)) {
        const list = find(sig);
        if (!list) continue;
        const before = w.look.layers.join();
        await w.press(list, { calm: true });
        const other = w.look.items.find((i) => i.kind === 'option' && !i.on);
        if (other) await w.press(other, { calm: true });
        for (let k = 0; k < 4 && w.look.layers.join() !== before; k++) { if (k === 2) await w.page.key('Escape'); await w.settle(150); await w.see(); }
        if (find(form.submit)) return true;
      }
      return false;
    };
    /** Нажать главную кнопку формы. Приняла: окно закрылось или открылось другое. */
    const send = async (times = 1): Promise<boolean> => {
      const button = find(form.submit);
      if (!button) return true;
      const sent = w.sent.length;
      await w.press(button, { times });
      tries++;
      // Отказ «подтвердите, что это вы» и повтор после пароля это не второе нажатие.
      const same = Map.groupBy(w.sent.slice(sent).filter((x) => x.status !== 403), (x) => `${x.method} ${x.url} ${x.body}`);
      // Пересчёт, проверка и выбор из списка ничего не записывают: повторить их не вредно.
      const LOOKS = /\/(convert|preview|check|pick|try|count|query|totals)\b/;
      for (const [key, list] of same) if (list.length > 1 && !LOOKS.test(key.split(' ')[1])) await report.add(w, { kind: 'двойное нажатие', text: `${list.length} одинаковых запроса: ${key.slice(0, 90)}`, at: form.name });
      const done = !find(form.submit);
      // Карточка после «Сохранить» остаётся на месте: тогда о приёме говорит ответ сервера.
      if (done || w.sent.slice(sent).some((x) => x.status! < 300 && !LOOKS.test(x.url))) accepted++;
      else why = await w.page.js<string>(`[...document.querySelectorAll('.form-error,[role=alert]')].map((e) => e.textContent.trim()).filter(Boolean).at(-1) ?? document.querySelector(':invalid:not(form,fieldset)')?.validationMessage ?? ''`).catch(() => '');
      return done;
    };
    /** Выбрать первое подходящее в каждом пустом списке: без этого форма ни разу не примет данные. */
    const pick = async () => {
      const tried = new Set<string>();
      for (let n = 0; n < 12; n++) {
        const list = w.look.items.find((i) => i.blank && !tried.has(i.sig));
        if (!list) return;
        tried.add(list.sig);
        // Под открытым списком окно формы перестаёт считаться окном, поэтому сравнивать надо не число окон, а какие они.
        const layers = w.look.layers.join();
        const open = () => w.look.layers.join() !== layers;
        await w.press(list, { calm: true });
        if (list.kind === 'check' || !open()) continue;
        // Список людей или строк приходит с сервера.
        for (let k = 0; k < 8 && !w.look.items.some((i) => i.kind === 'option'); k++) { await w.settle(200); await w.see(); }
        const option = w.look.items.find((i) => i.kind === 'option' && !i.on);
        if (option) await w.press(option, { calm: true });
        // Где выбирают несколько, список остаётся открытым. Обычный ещё закрывается: Esc, нажатый в этот миг, закрыл бы саму форму.
        for (let k = 0; k < 4 && open(); k++) { await w.settle(150); await w.see(); }
        if (open()) { await w.page.key('Escape'); await w.settle(); await w.see(); }
      }
    };
    const fill = async (value: (i: Item) => string | null) => {
      await pick();
      for (const { sig } of inputs()) {
        const i = find(sig);
        const text = i && value(i);
        if (i && text !== null && text !== undefined) { await w.put(i, text); await w.see(); }
      }
    };
    try {
      await w.open(form.url);
      if (!(await reach())) {
        o.said(`форма ${form.name}: не открылась. Окна: ${w.look.layers.join(' / ') || 'нет'}, кнопки: ${w.look.items.filter((i) => i.submit).map((i) => i.label).join(', ') || 'нет'}`);
        continue;
      }
      report.forms.add(form.name);
      // Одно и то же негодное сразу во всех полях.
      for (const [name, text] of o.brief ? BAD.slice(0, 5) : BAD) {
        if (!(await reach())) break;
        w.trail.push(`— ${name} во всех полях`);
        await fill((i) => fits(i, text));
        if (await send()) await w.shutAll();
      }
      // Остальное заполнено как надо, негодное по одному.
      if (!o.brief && (await reach())) {
        await fill((i) => w.usual(i));
        for (const { sig } of inputs()) for (const [name, text] of BAD.filter(([n]) => !['эмодзи', 'разметка'].includes(n))) {
          let i = find(sig);
          if (!i || fits(i, text) === null || Date.now() > from + o.each * 1000) continue;
          w.trail.push(`— ${name} в «${i.label}»`);
          await w.put(i, fits(i, text)!);
          await w.see();
          if (await send()) {
            await w.shutAll();
            if (!(await reach())) break;
            await fill((x) => w.usual(x));
          } else if ((i = find(sig))) { await w.put(i, w.usual(i)); await w.see(); }
        }
      }
      const files = w.look.items.filter((i) => i.kind === 'file');
      for (const i of files) for (const name of ['wrong.exe', 'empty.pdf'] as const) { w.next = name; const now = find(i.sig); if (now) await w.press(now); }
      w.next = 'photo.png';
      // Тройной щелчок по «Сохранить» с годными данными: запрос должен уйти один.
      if (await reach()) {
        await fill((i) => w.usual(i));
        await send(3);
        await w.shutAll();
      }
      // Enter вместо кнопки.
      if (await reach()) {
        await fill((i) => w.usual(i));
        const first = inputs().find((i) => i.type !== 'long');
        if (first) {
          await w.page.js(`__eye.el(${first.n}).focus()`);
          w.trail.push('Enter');
          await w.page.key('Enter');
          await w.settle();
          await w.check();
          await w.shutAll();
        }
      }
    } catch (e) {
      await w.stumble(browser, e, form.name);
    }
    await farm.restore();
    await w.login();
    o.said(`форма ${form.name}: отправок ${tries}, принято ${accepted}${accepted ? '' : ` (${why.slice(0, 120)})`}, ${((Date.now() - from) / 1000).toFixed(0)} с`);
  }
  await w?.close();
}
