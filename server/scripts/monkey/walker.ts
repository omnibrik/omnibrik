// Один человек перед экраном: открывает, нажимает, вписывает и после каждого действия проверяет, что страница цела.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { addWords, LANGS, trIn, type Lang } from '@crm/shared/i18n';
import type { Browser, Page } from '../browser.ts';
import { PASSWORD, program } from '../guide/stand.ts';
import { EYE, type Item, type Look, type Trouble } from './eye.ts';
import type { Farm } from './farm.ts';

// Кнопки обход узнаёт по словам, поэтому ему нужны те же словари, что и странице.
for (const l of Object.keys(LANGS) as Lang[]) if (l !== 'ru') addWords(l, JSON.parse(readFileSync(resolve(program, `shared/src/lang/${l}.json`), 'utf8')));

/** zoom: во сколько раз увеличена страница. На экране 1440 при 200% остаётся 720 точек в ширину и 450 в высоту. */
export interface Place { who: string; width: number; dark?: boolean; zoom?: number }
export interface Fault { kind: string; text: string; at: string; page: string; place: string; trail: string[]; times: number; shot?: string }

/** Что считается ошибкой, а что подозрительным: подозрительное смотрит человек. */
const SOFT = new Set(['ничего не изменилось', 'отказ', 'закрыто другим']);

/** Собирает сломанное. Одно и то же место на разных экранах считается один раз. */
export class Report {
  readonly faults = new Map<string, Fault>();
  presses = 0;
  readonly pages = new Set<string>();
  readonly buttons = new Set<string>();
  readonly forms = new Set<string>();
  /** Текст, который и должен быть таким: сюда попадает разобранное руками. */
  private allowed: { kind: string; rule: RegExp; page?: RegExp }[];
  private dir: string;
  constructor(dir: string, allowed: { kind: string; rule: RegExp; page?: RegExp }[] = []) {
    this.dir = dir;
    this.allowed = allowed;
    mkdirSync(dir, { recursive: true });
  }
  async add(w: Walker, t: Trouble): Promise<void> {
    const page = pattern(w.at);
    if (this.allowed.some((x) => x.kind === t.kind && x.rule.test(`${t.text} ${t.at}`) && (x.page?.test(page) ?? true))) return;
    const text = t.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\d+/g, '#').slice(0, 140);
    const key = `${t.kind}|${text}|${t.at.split('>').at(-1)}|${SOFT.has(t.kind) ? page : ''}`;
    const had = this.faults.get(key);
    if (had) return void had.times++;
    const fault: Fault = { ...t, page, place: w.name, trail: [...w.trail], times: 1 };
    this.faults.set(key, fault);
    if (!SOFT.has(t.kind)) {
      fault.shot = resolve(this.dir, `${this.faults.size}.jpg`);
      writeFileSync(fault.shot, await w.page.shot({ format: 'jpeg', quality: 60 }).catch(() => Buffer.alloc(0)));
    }
    this.save();
  }
  save = () => writeFileSync(resolve(this.dir, 'faults.json'), JSON.stringify({ pages: [...this.pages], presses: this.presses, buttons: this.buttons.size, forms: [...this.forms], faults: [...this.faults.values()] }, null, 1));
  hard = () => [...this.faults.values()].filter((x) => !SOFT.has(x.kind));
  print(): void {
    const all = [...this.faults.values()].sort((a, b) => Number(SOFT.has(a.kind)) - Number(SOFT.has(b.kind)) || a.kind.localeCompare(b.kind));
    console.log(`\nСтраниц ${this.pages.size}, разных кнопок и полей ${this.buttons.size}, форм ${this.forms.size}, нажатий ${this.presses}. Сломано ${this.hard().length}, под вопросом ${all.length - this.hard().length}.`);
    for (const f of all) console.log(`\n[${f.kind}] ${f.text}${f.times > 1 ? `  (${f.times} раз)` : ''}\n   где: ${f.at}\n   страница: ${f.page}, ${f.place}\n   как: ${f.trail.slice(-8).join(' → ')}`);
  }
}
export const pattern = (path: string): string => path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\/(\d{4}-\d{2}|\d+)(?=\/|$|\?)/g, '/:n').replace(/=[^&]*/g, '=');

interface Call { method: string; url: string; body: string; from: number; /** Какая загрузка страницы спросила. */ loader: string; status?: number }
const FILES = resolve(import.meta.dirname, '../../../.verify');

export class Walker {
  readonly farm: Farm;
  readonly place: Place;
  readonly report: Report;
  page!: Page;
  /** Что сделали с последней загрузки страницы: по этому списку ошибку повторяют. */
  trail: string[] = [];
  at = '/';
  look!: Look;
  /** Запросы, которые что-то меняют, с последней отметки. */
  sent: Call[] = [];
  private calls = new Map<string, Call>();
  /** Загрузка файла, новое окно: на странице не видно, но кнопка сработала. */
  private side = 0;
  private refused: Call[] = [];
  /** Когда страница последний раз загружала новый кусок программы. */
  private chunk = 0;
  private chooser: number | null = null;
  /** Адреса, которые ссылки открыли в новой вкладке. */
  opened: string[] = [];
  constructor(farm: Farm, place: Place, report: Report) {
    this.farm = farm;
    this.place = place;
    this.report = report;
  }
  /** Мерить ли, видно ли текст: это дольше остального, поэтому только там, где смотрят страницу целиком. */
  colors = false;
  /** Где сейчас: номер прогулки и шаг. */
  note = '';
  /** Какой файл отдать странице, когда она попросит. */
  next: 'photo.png' | 'empty.pdf' | 'wrong.exe' = 'photo.png';
  get name() { return `${this.note ? `${this.note}: ` : ''}${this.place.who}, ${this.farm.lang}, ${this.place.width}${this.place.dark ? ', тёмная' : ''}${this.place.zoom ? `, ${this.place.zoom * 100}%` : ''}`; }
  get phone() { return this.place.width < 700; }
  tr = (text: string) => trIn(this.farm.lang as Lang, text);

  async begin(browser: Browser, beside?: Page): Promise<this> {
    const { width, dark } = this.place;
    const zoom = this.place.zoom ?? 1;
    this.page = await browser.page({ width, height: Math.round((this.phone ? 844 : 900) / zoom), scale: zoom, phone: this.phone, dark, lang: this.farm.lang === 'en' ? 'en-US' : 'ru-RU' }, beside);
    // Зависшая страница не отвечает совсем: без предела обход ждал бы её до утра.
    const { page } = this;
    const send = page.send;
    page.send = (method, params) => {
      let timer: NodeJS.Timeout | undefined;
      // Касание, которое пришлось на смену страницы, браузер теряет и не отвечает на него никогда. Жива ли страница, покажет следующий вопрос к ней.
      if (method.startsWith('Input.dispatch')) return Promise.race([send(method, params), new Promise<{}>((done) => { timer = setTimeout(() => done({}), 1500); })]).finally(() => clearTimeout(timer));
      return Promise.race([send(method, params), new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`страница не отвечает 25 секунд (${method})`)), 25_000); })]).finally(() => clearTimeout(timer));
    };
    this.page.ears.push((method, p) => {
      if (method === 'Network.requestWillBeSent' && /\/assets\/.*\.js/.test(p.request.url)) this.chunk = Date.now();
      // Открылась новая страница: ответы на запросы прежней уже не придут.
      if (method === 'Page.frameNavigated' && !p.frame.parentId) { for (const [id, c] of this.calls) if (c.loader !== p.frame.loaderId) this.calls.delete(id); }
      else if (method === 'Network.requestWillBeSent' && /\/api\//.test(p.request.url) && !/\/api\/stream/.test(p.request.url)) {
        const c: Call = { method: p.request.method, url: p.request.url.replace(/^https?:\/\/[^/]+\/api/, ''), body: p.request.postData ?? '', from: Date.now(), loader: p.loaderId };
        this.calls.set(p.requestId, c);
        if (c.method !== 'GET') this.sent.push(c);
      } else if (method === 'Network.requestWillBeSent' && !p.request.url.startsWith('data:') && !/\/api\/stream/.test(p.request.url)) this.calls.set(p.requestId, { method: p.request.method, url: p.request.url, body: '', from: Date.now(), loader: p.loaderId });
      else if (method === 'Network.responseReceived') {
        const c = this.calls.get(p.requestId);
        if (c) c.status = p.response.status;
        if (c && (c.status === 403 || c.status === 404 || c.status === 401)) this.refused.push(c);
      } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') this.calls.delete(p.requestId);
      else if (method === 'Page.downloadWillBegin') this.side++;
      else if (method === 'Page.windowOpen') { this.side++; this.opened.push(p.url); }
      else if (method === 'Page.fileChooserOpened') { this.side++; this.chooser = p.backendNodeId; }
    });
    await this.page.send('Page.addScriptToEvaluateOnNewDocument', { source: EYE });
    await this.page.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await this.page.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true }).catch(() => {});
    if (!beside) await this.login();
    return this;
  }
  async login(): Promise<void> {
    if (this.place.who === 'никто') return;
    if (this.place.who === 'клиент') return void (await this.page.send('Network.setCookie', { name: 'crm_client', value: await this.farm.enterClient(), url: `${this.farm.url}/api/portal`, path: '/api/portal', httpOnly: true }));
    await this.page.send('Network.setCookie', { name: 'crm_session', value: await this.farm.enter(this.place.who), url: this.farm.url, httpOnly: true });
  }
  close = () => this.page.close();
  /** Страница зависла или обход споткнулся: записать и продолжить с новой вкладки. */
  async stumble(browser: Browser, e: unknown, at: string): Promise<void> {
    await this.report.add(this, { kind: 'обход остановился', text: String((e as Error).message).slice(0, 300), at });
    await this.close().catch(() => {});
    this.calls.clear();
    await this.begin(browser);
  }
  /** Сколько времени ушло на что: чтобы обход оставался быстрым. */
  readonly spent: Record<string, number> = {};
  private async timed<T>(what: string, run: Promise<T>): Promise<T> {
    const from = Date.now();
    try {
      return await run;
    } finally {
      this.spent[what] = (this.spent[what] ?? 0) + Date.now() - from;
    }
  }

  /** Ждёт, пока всё улеглось: страница перестала перерисовываться, запросы закончились. Дольше десяти секунд это уже ошибка. */
  async settle(quiet = 80): Promise<void> {
    const from = Date.now();
    const left = () => 14_000 - (Date.now() - from);
    while (left() > 0) {
      // Содержимое, для которого подгружали программу, React показывает с задержкой в 300 мс.
      const seen = this.chunk;
      const drawn = await this.timed('отрисовка', this.page.js(`__eye.calm(${this.chunk >= from - 100 ? 340 : quiet})`).then(() => true, () => false));
      // Страница как раз загружается заново: спросить её пока нельзя.
      if (!drawn) await this.timed('загрузка', this.page.settle(60, left()));
      else if (!this.calls.size && this.chunk === seen) break;
      const wait = Date.now();
      while (this.calls.size && left() > 0) await sleep(15);
      this.spent['запросы'] = (this.spent['запросы'] ?? 0) + Date.now() - wait;
    }
    if (Date.now() - from > 10_000) console.log(`  ! ${this.name}: долго на ${this.at}\n      ${await this.farm.state?.().catch(String)}`);
    if (Date.now() - from > 10_000) await this.report.add(this, { kind: 'дольше 10 секунд', text: [...this.calls.values()].map((c) => `${c.method} ${c.url}`).join(', ') || 'страница не успокоилась', at: '' });
    if (left() <= 0) this.calls.clear();
  }
  async see(): Promise<Look> {
    for (let i = 0; ; i++) {
      try {
        this.look = await this.timed('осмотр', this.page.js<Look>('__eye.look()'));
        this.at = this.look.path;
        return this.look;
      } catch (e) {
        // Страница как раз перезагружается.
        if (i > 20) throw e;
        await sleep(150);
      }
    }
  }
  /** Всё, что проверяется после любого действия. */
  async check(): Promise<Look> {
    let look = await this.see();
    for (let i = 0; look.loading && i < 40; i++) {
      await sleep(250);
      look = await this.see();
    }
    if (look.loading) await this.report.add(this, { kind: 'дольше 10 секунд', text: 'всё ещё «Загружаем…»', at: '' });
    if (look.empty) await this.report.add(this, { kind: 'пустая страница', text: look.path, at: '' });
    for (const text of this.page.errors.splice(0)) await this.report.add(this, { kind: 'ошибка страницы', text, at: '' });
    for (const t of await this.timed('проверка', this.page.js<Trouble[]>(`__eye.troubles(${JSON.stringify({ en: this.farm.lang === 'en', width: this.place.width, dark: !!this.place.dark, colors: this.colors })})`).catch(() => []))) await this.report.add(this, t);
    if (look.layers.at(-1) === this.tr('Подтвердите, что это вы')) return this.prove();
    return look;
  }
  /** Важное действие просит войти ещё раз: вписываем пароль, как это сделал бы человек. */
  private async prove(): Promise<Look> {
    this.trail.push('пароль ещё раз');
    // Отказ, из-за которого спросили пароль, ожидаем. Новый отказ после пароля уже нет.
    this.refused = this.refused.filter((c) => c.status !== 403);
    if (await this.page.has('[role=dialog] input[type=password]')) {
      await this.page.fill('[role=dialog] input[type=password]', PASSWORD);
      await this.page.key('Enter');
      await this.settle(200);
    }
    return this.see();
  }
  async open(url: string): Promise<Look> {
    this.trail = [`открыл ${url}`];
    await this.page.send('Page.navigate', { url: this.farm.url + url });
    await this.settle(120);
    const look = await this.check();
    this.report.pages.add(pattern(look.path));
    return look;
  }

  /** Нажимает и проверяет. calm: только нажать, без проверок, чтобы вернуться в прежнее место. */
  async press(item: Item, o: { calm?: boolean; times?: number; right?: boolean } = {}): Promise<Look> {
    const { page } = this;
    const where = () => page.js<{ x: number; y: number; by: string } | null>(`__eye.aim(${item.n})`);
    let aim = await where();
    // Короткое сообщение внизу закрывает кнопку на несколько секунд. Человек его скроет, и обход тоже.
    if (aim?.by.includes('.toast')) {
      await page.js(`document.querySelector('.toast .icon-btn')?.click()`);
      await this.settle();
      aim = await where();
    }
    if (!aim) return this.see();
    this.trail.push(`${o.times ? `${o.times} раза ` : ''}${o.right ? 'правой ' : ''}«${item.label || item.sig}»`);
    if (aim.by) {
      // Окно, которое открыли прошлым нажатием, могло появиться только сейчас: тогда дело в нём, а не в кнопке.
      const was = this.look.layers.length;
      await sleep(400);
      if ((await this.see()).layers.length !== was) return this.look;
      if (!o.calm) await this.report.add(this, { kind: 'закрыто другим', text: `«${item.label}» закрывает ${aim.by}`, at: item.place });
      return this.see();
    }
    if (!this.phone) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: aim.x, y: aim.y, button: 'none' });
    const [before, focus, side, sent] = [await this.timed('отпечаток', page.js<number>('__eye.print()')), await page.js<string>(`__eye.focus(${item.n})`), this.side, this.sent.length];
    this.refused = [];
    this.report.presses++;
    this.report.buttons.add(`${pattern(this.at).split('?')[0]}|${item.sig}`);
    if (this.phone && !o.right) {
      for (let i = 0; i < (o.times ?? 1); i++) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: aim.x, y: aim.y }] });
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
    } else await page.tap(aim.x, aim.y, o);
    await this.settle();
    if (this.chooser !== null) await this.choose(this.file(this.next));
    if (this.opened.length) {
      await sleep(200);
      await page.closeOpened();
    }
    if (o.calm) return this.see();
    // До нового осмотра номера ещё прежние.
    const now = await page.js<string>(`__eye.focus(${item.n})`).catch(() => 'другая страница');
    let look = await this.check();
    // Окно «Подтвердите, что это вы» загружается отдельно и на занятом компьютере приходит позже отказа.
    for (let i = 0; i < 6 && this.refused.some((c) => c.status === 403); i++) { await sleep(250); look = await this.check(); }
    // Файл браузер сохраняет молча, поэтому спрашиваем сами, отдаёт ли его сервер.
    const file = item.sig.endsWith('|файл') && item.href;
    if (file) {
      const status = await page.js<number>(`fetch(${JSON.stringify(item.href)}).then((r) => r.body?.cancel().then(() => r.status) ?? r.status, () => 0)`);
      if (status !== 200) await this.report.add(this, { kind: 'файл не отдаётся', text: `${status} «${item.label}»`, at: pattern(item.href!.replace(this.farm.url, '')) });
    }
    const quiet = file || item.on || item.kind === 'field' || item.kind === 'file' || o.right || (o.times ?? 1) > 1;
    if (!quiet && this.side === side && this.sent.length === sent && (await page.js<number>('__eye.print()')) === before && (now === '' || now === focus)) {
      await sleep(500);
      // «Заполните это поле» браузер показывает своим облачком: на странице его нет, но человек его видит.
      const bubble = item.submit && (await page.js<boolean>("!!document.activeElement?.matches('input:invalid,textarea:invalid,select:invalid')"));
      if (!bubble && (await page.js<number>('__eye.told() ? 0 : __eye.print()')) === before) await this.report.add(this, { kind: 'ничего не изменилось', text: `«${item.label}»`, at: item.place });
    }
    // Не вошёл или вышел: 401 это и есть страница входа.
    for (const c of this.refused.splice(0)) if (c.status !== 401 || !look.gate) await this.report.add(this, { kind: 'отказ', text: `${c.status} ${c.method} ${pattern(c.url)} после «${item.label}»`, at: item.place });
    return look;
  }
  private async choose(path: string): Promise<void> {
    const backendNodeId = this.chooser;
    this.chooser = null;
    await this.page.send('DOM.setFileInputFiles', { files: [path], backendNodeId }).catch(() => {});
    await this.settle();
  }
  /** Файл для поля: картинка, пустой файл, программа с чужим расширением. */
  file(name: 'photo.png' | 'empty.pdf' | 'wrong.exe'): string {
    const path = resolve(FILES, `monkey-${this.farm.port}`, name);
    writeFileSync(path, name === 'photo.png' ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') : name === 'empty.pdf' ? '' : 'MZ this is not a picture');
    return path;
  }
  /** Вписывает в поле. Даты и цвет человек выбирает, а не печатает, поэтому их ставим сразу. */
  async put(item: Item, text: string): Promise<void> {
    this.trail.push(`в «${item.label}» вписал ${JSON.stringify(text.length > 40 ? `${text.slice(0, 20)}… ${text.length} знаков` : text)}`);
    const picked = /^(date|time|datetime-local|month|week|color|range)$/.test(item.type ?? '');
    const ready = await this.page.js<boolean>(`((n, picked, text) => {
      const face = __eye.el(n);
      const e = face?.matches('input,textarea,[contenteditable]') ? face : face?.querySelector('input,textarea');
      if (!e) return false;
      e.scrollIntoView({ block: 'nearest' });
      e.focus();
      if (picked) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, text);
        for (const x of ['input', 'change']) e.dispatchEvent(new Event(x, { bubbles: true }));
      } else if (e.select) e.select();
      else getSelection().selectAllChildren(e);
      return true;
    })(${item.n}, ${picked}, ${JSON.stringify(text)})`);
    if (!ready) return;
    if (!picked) {
      if (text) await this.page.send('Input.insertText', { text });
      else await this.page.key('Delete');
    }
    this.report.presses++;
    await this.settle(60);
  }
  /** Обычное значение для поля, чтобы форма сохранилась. */
  usual(item: Item): string {
    const l = `${item.label} ${item.type}`.toLowerCase();
    if (item.type === 'date') return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    if (item.type === 'datetime-local') return `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T10:00`;
    if (item.type === 'time') return '10:30';
    if (item.type === 'month') return new Date().toISOString().slice(0, 7);
    if (item.type === 'color') return '#336699';
    if (/почт|mail/.test(l)) return `monkey${Date.now() % 1e6}@example.com`;
    if (/url|ссылк|адрес сервиса|link/.test(l)) return 'https://example.com/x';
    if (/телеф|phone|tel/.test(l)) return '+1 202 555 0199';
    if (/203\.0\.113/.test(l)) return '203.0.113.7';
    // Новый пароль не должен совпадать с нынешним.
    if (/(нов|ещё раз|new|again|repeat).*(парол|password)|(парол|password).*(ещё раз|again)/.test(l)) return `${PASSWORD}-2`;
    if (/парол|password/.test(l)) return PASSWORD;
    if (/search|найти|find|поиск/.test(l)) return 'a';
    if (item.type === 'number' || /сумм|sum|amount|ставк|rate|цена|price|процент|percent|сколько|how many|№|number/.test(l)) return '5';
    return `Monkey ${Date.now() % 1000}`;
  }
  async shutAll(): Promise<void> {
    for (let i = 0; this.look.layers.length && i < 5; i++) await this.shut();
  }
  /** Взять мышью и отпустить где придётся. */
  async drag(item: Item, x: number, y: number): Promise<void> {
    const aim = await this.page.js<{ x: number; y: number } | null>(`__eye.aim(${item.n})`);
    if (!aim) return;
    this.trail.push(`«${item.label}» перетащил в ${x}×${y}`);
    const send = (type: string, at: { x: number; y: number }) => this.page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await send('mousePressed', aim);
    for (const k of [0.1, 0.5, 1]) await send('mouseMoved', { x: aim.x + (x - aim.x) * k, y: aim.y + (y - aim.y) * k });
    await send('mouseReleased', { x, y });
    await this.settle();
  }
  /** Закрывает верхнее окно, как это сделал бы человек: Esc, крестик, «Закрыть без сохранения». */
  async shut(): Promise<Look> {
    const [was, top] = [this.look.layers.length, this.look.layers.at(-1)];
    /** Под закрытым окном может оказаться меню телефона: это уже другое. */
    const gone = () => look.layers.length < was || look.layers.at(-1) !== top;
    if (top === 'меню') {
      const button = this.look.items.find((i) => i.label === this.tr('Меню'));
      if (button) return this.press(button, { calm: true });
    }
    this.trail.push('Esc');
    await this.page.key('Escape');
    await this.settle();
    let look = await this.see();
    const asked = () => [this.tr('Закрыть без сохранения?'), this.tr('Уйти без сохранения?')].includes(look.layers.at(-1) ?? '');
    if (asked()) {
      const leave = look.items.find((i) => i.danger);
      if (leave) look = await this.press(leave, { calm: true });
    }
    if (gone()) return look;
    const cross = look.items.find((i) => i.close) ?? look.items.find((i) => i.label === this.tr('Отмена') || i.label === this.tr('Закрыть'));
    if (cross) look = await this.press(cross, { calm: true });
    if (asked()) {
      const leave = look.items.find((i) => i.danger);
      if (leave) look = await this.press(leave, { calm: true });
    }
    if (gone()) return look;
    await this.report.add(this, { kind: 'окно не закрывается', text: look.layers.join(' / '), at: look.path });
    return look;
  }
}
