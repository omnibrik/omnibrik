// Браузер без окна для снимков, печати в PDF и проверок «нажать всё подряд». Берёт Edge или Chrome, который уже стоит на компьютере,
// и говорит с ним напрямую по протоколу DevTools: лишних библиотек не нужно. Профиль свой и временный, чужих вкладок и паролей он не видит.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const PLACES = [
  process.env.CRM_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
export const browserPath = (): string | undefined => PLACES.find((x): x is string => !!x && existsSync(x));

export interface Screen {
  width?: number;
  height?: number;
  /** Во сколько раз снимок чётче экрана. 0: как у самого браузера (openBrowser({ scale })). */
  scale?: number;
  phone?: boolean;
  dark?: boolean;
  lang?: string;
  timezone?: string;
}
export interface Box { x: number; y: number; width: number; height: number }
type Reply = Record<string, any>;

/** Одно соединение на весь браузер: у каждой вкладки свой sessionId. */
class Wire {
  private last = 0;
  private waiting = new Map<number, { done: (r: Reply) => void; fail: (e: Error) => void }>();
  private ears = new Map<string, (method: string, params: Reply) => void>();
  private socket: WebSocket;
  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: Reply; result?: Reply; error?: { message: string }; sessionId?: string };
      if (m.id === undefined) return this.ears.get(m.sessionId ?? '')?.(m.method!, m.params ?? {});
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.error) w?.fail(new Error(m.error.message));
      else w?.done(m.result ?? {});
    });
    socket.addEventListener('close', () => { for (const w of this.waiting.values()) w.fail(new Error('Браузер закрылся')); });
  }
  static open = (url: string) => new Promise<Wire>((done, fail) => {
    const s = new WebSocket(url);
    s.addEventListener('open', () => done(new Wire(s)));
    s.addEventListener('error', () => fail(new Error('Браузер не ответил')));
  });
  send(method: string, params: Reply = {}, sessionId?: string): Promise<Reply> {
    const id = ++this.last;
    return new Promise((done, fail) => {
      this.waiting.set(id, { done, fail });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  hear = (sessionId: string, fn: (method: string, params: Reply) => void) => void this.ears.set(sessionId, fn);
  close = () => this.socket.close();
}

/**
 * Что искать на странице: «css», «css|текст» (первый видимый элемент с этим текстом) или «|текст» (самый маленький элемент с этим текстом).
 * Текст в кавычках: «css|"Точно так"» значит совпадение целиком.
 */
const FIND = `(sel) => {
  const at = sel.indexOf('|');
  const css = at < 0 ? sel : sel.slice(0, at) || '*';
  const raw = at < 0 ? null : sel.slice(at + 1);
  const whole = raw !== null && /^".*"$/.test(raw);
  const text = raw === null ? null : (whole ? raw.slice(1, -1) : raw).toLowerCase();
  const seen = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const words = (e) => (e.innerText ?? e.textContent ?? '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const fits = (e) => text === null || (whole ? words(e) === text : words(e).includes(text)) || (e.getAttribute('aria-label') ?? '').toLowerCase() === text;
  const list = [...document.querySelectorAll(css)].filter((e) => fits(e) && seen(e));
  return css === '*' && list.length ? list.reduce((a, b) => (words(b).length <= words(a).length ? b : a)) : list[0] ?? null;
}`;

export class Page {
  /** Ошибки страницы: исключения, красное в консоли, ответы 500 и выше. */
  readonly errors: string[] = [];
  /** Кому ещё рассказывать о событиях страницы: запросы, загрузки файлов, новые окна. */
  readonly ears: ((method: string, params: Reply) => void)[] = [];
  /** Какие запросы к серверу ещё идут и какой открытой странице они принадлежат. */
  private busy = new Map<string, string>();
  private quietSince = Date.now();
  private wire: Wire;
  private id: string;
  private target: string;
  /** Чей это браузер: вкладки с одним входом делят куки. */
  readonly context: string;
  constructor(wire: Wire, id: string, target: string, context = '') {
    this.context = context;
    this.wire = wire;
    this.id = id;
    this.target = target;
    wire.hear(id, (method, p) => {
      for (const ear of this.ears) ear(method, p);
      if (method === 'Runtime.exceptionThrown') this.errors.push(`исключение: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`.slice(0, 600));
      else if (method === 'Runtime.consoleAPICalled' && p.type === 'error') this.errors.push(`консоль: ${p.args.map((a: Reply) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 600));
      else if (method === 'Network.responseReceived' && p.response.status >= 500) this.errors.push(`ответ ${p.response.status}: ${p.response.url}`);
      // Открывается новая страница: ответы на запросы прежней уже не придут.
      else if (method === 'Page.frameStartedNavigating' && p.navigationType !== 'sameDocument' && p.frameId === this.target) this.busy.clear();
      else if (method === 'Network.requestWillBeSent' && !/\/api\/stream/.test(p.request.url) && !p.request.url.startsWith('data:')) this.busy.set(p.requestId, p.loaderId);
      // Страница сменилась: запросы, начатые прежней перед самым уходом, уже никто не закончит.
      else if (method === 'Page.frameNavigated' && p.frame.id === this.target) { for (const [id, loader] of this.busy) if (loader !== p.frame.loaderId) this.busy.delete(id); }
      else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') this.busy.delete(p.requestId);
      else if (method === 'Page.javascriptDialogOpening') void this.send('Page.handleJavaScriptDialog', { accept: true });
      else return;
      this.quietSince = Date.now();
    });
  }
  send = (method: string, params: Reply = {}) => this.wire.send(method, params, this.id);

  /** Выполняет код на странице. Функция уходит туда текстом, поэтому снаружи видит только свои доводы. */
  async js<T = any>(code: string | ((...a: any[]) => T | Promise<T>), ...args: unknown[]): Promise<T> {
    const expression = typeof code === 'string' ? code : `(${code})(...${JSON.stringify(args)})`;
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`На странице: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }
  async go(url: string): Promise<void> {
    // Запросы прежней страницы обрываются без ответа, ждать их нечего.
    this.busy.clear();
    await this.send('Page.navigate', { url });
    await this.settle();
  }
  /** Ждёт, пока страница загрузится, а запросы закончатся. Живые обновления идут потоком и не считаются. */
  async settle(quiet = 250, limit = 15_000): Promise<void> {
    const end = Date.now() + limit;
    await sleep(60);
    while (Date.now() < end) {
      const ready = await this.js<string>('document.readyState').catch(() => '');
      if (ready === 'complete' && !this.busy.size && Date.now() - this.quietSince >= quiet) return;
      await sleep(40);
    }
  }
  has = (sel: string): Promise<boolean> => this.js<boolean>(`!!(${FIND})(${JSON.stringify(sel)})`);
  async wait(sel: string, limit = 10_000): Promise<void> {
    for (const end = Date.now() + limit; Date.now() < end; await sleep(60)) if (await this.has(sel).catch(() => false)) return;
    throw new Error(`Не дождались «${sel}» на ${await this.js('location.pathname').catch(() => '?')}`);
  }
  /** Где элемент на экране. scroll: сначала прокрутить к нему. */
  async box(sel: string, scroll = true, limit = 10_000): Promise<Box> {
    await this.wait(sel, limit);
    return this.js<Box>(`(() => { const e = (${FIND})(${JSON.stringify(sel)}); if (${scroll}) e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
  }
  async click(sel: string, o: { times?: number; right?: boolean } = {}): Promise<void> {
    const b = await this.box(sel);
    await this.tap(b.x + b.width / 2, b.y + b.height / 2, o);
    await this.settle();
  }
  /** Навести мышь: часть кнопок появляется только под ней. */
  async hover(sel: string): Promise<void> {
    const b = await this.box(sel);
    await this.send('Input.dispatchMouseEvent', { x: b.x + b.width / 2, y: b.y + b.height / 2, type: 'mouseMoved', button: 'none' });
    await this.settle(120);
  }
  async tap(x: number, y: number, o: { times?: number; right?: boolean } = {}): Promise<void> {
    const at = { x, y, button: o.right ? 'right' : 'left' };
    await this.send('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' });
    for (let i = 1; i <= (o.times ?? 1); i++) {
      await this.send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', clickCount: i });
      await this.send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', clickCount: i });
    }
  }
  /** Вписывает текст в поле вместо прежнего. */
  async fill(sel: string, text: string): Promise<void> {
    await this.wait(sel);
    await this.js(`(() => { const e = (${FIND})(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'nearest' }); e.focus(); e.select?.(); })()`);
    if (text) await this.send('Input.insertText', { text });
    else await this.key('Delete');
    await this.settle(120);
  }
  /** Выбирает файл с диска, как в окне «Открыть». */
  async upload(css: string, ...files: string[]): Promise<void> {
    const { result } = await this.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(css)})` });
    if (!result.objectId) throw new Error(`Нет поля для файла «${css}»`);
    await this.send('DOM.setFileInputFiles', { files, objectId: result.objectId });
    await this.settle();
  }
  async key(key: string, o: { ctrl?: boolean; shift?: boolean } = {}): Promise<void> {
    const code: Record<string, number> = { Enter: 13, Escape: 27, Tab: 9, Delete: 46, Backspace: 8, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, ' ': 32 };
    const p = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code[key] ?? key.toUpperCase().charCodeAt(0), modifiers: (o.ctrl ? 2 : 0) + (o.shift ? 8 : 0), ...(key === 'Enter' ? { text: '\r' } : {}) };
    await this.send('Input.dispatchKeyEvent', { ...p, type: 'keyDown' });
    await this.send('Input.dispatchKeyEvent', { ...p, type: 'keyUp' });
    await this.settle(120);
  }
  async screen(o: Screen): Promise<void> {
    const { width = 1440, height = 900, scale = 1, phone = false } = o;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: phone });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: phone });
    // Без плавных переходов снимок не попадает на середину движения.
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: o.dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (o.lang) {
      await this.send('Emulation.setLocaleOverride', { locale: o.lang });
      // Язык браузера страница узнаёт и из navigator.languages, а он меняется только вместе с именем браузера.
      await this.send('Emulation.setUserAgentOverride', { userAgent: await this.js(() => navigator.userAgent), acceptLanguage: o.lang });
    }
    if (o.timezone) await this.send('Emulation.setTimezoneOverride', { timezoneId: o.timezone });
  }
  async shot(o: { clip?: Box; format?: 'png' | 'jpeg' | 'webp'; quality?: number } = {}): Promise<Buffer> {
    const { data } = await this.send('Page.captureScreenshot', { format: o.format ?? 'png', ...(o.format && o.format !== 'png' ? { quality: o.quality ?? 88 } : {}), ...(o.clip ? { clip: { ...o.clip, scale: 1 } } : {}) });
    return Buffer.from(data, 'base64');
  }
  async pdf(o: Reply = {}): Promise<Buffer> {
    const { stream } = await this.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, transferMode: 'ReturnAsStream', generateDocumentOutline: true, generateTaggedPDF: true, ...o });
    const parts: Buffer[] = [];
    for (;;) {
      const r = await this.send('IO.read', { handle: stream, size: 4 << 20 });
      parts.push(Buffer.from(r.data, r.base64Encoded ? 'base64' : 'utf8'));
      if (r.eof) break;
    }
    await this.send('IO.close', { handle: stream });
    return Buffer.concat(parts);
  }
  close = () => this.wire.send('Target.closeTarget', { targetId: this.target });
  /** Закрывает вкладки, которые открыли ссылки этой страницы, и выводит её вперёд: спрятанную вкладку браузер почти не рисует. */
  async closeOpened(): Promise<void> {
    const { targetInfos } = await this.wire.send('Target.getTargets');
    for (const t of targetInfos as Reply[]) if (t.type === 'page' && t.browserContextId === this.context && t.targetId !== this.target && !t.attached) await this.wire.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
    await this.send('Page.bringToFront');
  }
}

export class Browser {
  private wire: Wire;
  private stop: () => Promise<void>;
  constructor(wire: Wire, stop: () => Promise<void>) {
    this.wire = wire;
    this.stop = stop;
  }
  /** Новая вкладка со своим входом: соседние вкладки её не видят. beside: рядом с этой, вход у них общий. */
  async page(o: Screen = {}, beside?: Page): Promise<Page> {
    const { browserContextId } = beside ? { browserContextId: beside.context } : await this.wire.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await this.wire.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.wire.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this.wire, sessionId, targetId, browserContextId);
    for (const x of ['Page', 'Runtime', 'Network']) await page.send(`${x}.enable`);
    await page.screen(o);
    return page;
  }
  close = () => this.stop();
}

/** lang: язык самого браузера, на нём подписаны его поля для дат. scale: чёткость всего браузера. Подменённая у страницы (Screen.scale) сбивает размер вложенного PDF. */
export async function openBrowser(o: { scale?: number; lang?: string } = {}): Promise<Browser> {
  const path = browserPath();
  if (!path) throw new Error('Не нашёлся ни Edge, ни Chrome. Укажите путь к браузеру: CRM_BROWSER');
  const dir = mkdtempSync(join(tmpdir(), 'crm-browser-'));
  const child = spawn(path, ['--headless=new', ...(o.scale ? [`--force-device-scale-factor=${o.scale}`] : []), ...(o.lang ? [`--lang=${o.lang}`] : []), '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb', '--font-render-hinting=none', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const gone = new Promise<void>((done) => child.on('exit', () => done()));
  const stop = async () => {
    child.kill();
    await Promise.race([gone, sleep(5000)]);
    // Windows отпускает файлы закрытой программы не сразу.
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }); } catch { /* временная папка, её уберёт система */ }
  };
  const file = join(dir, 'DevToolsActivePort');
  // Занятая машина запускает браузер и полминуты. Закрылся сам: ждать нечего.
  for (let i = 0; i < 1200 && child.exitCode === null; i++) {
    // Браузер ещё пишет этот файл, и Windows в этот миг его не отдаёт.
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { /* ещё нет */ }
    const [port, tail] = text.split('\n');
    if (tail) {
      const wire = await Wire.open(`ws://127.0.0.1:${port}${tail.trim()}`);
      return new Browser(wire, async () => { await wire.send('Browser.close').catch(() => {}); wire.close(); await stop(); });
    }
    await sleep(50);
  }
  await stop();
  throw new Error('Браузер не запустился');
}
