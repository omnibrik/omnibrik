// Глаза обхода: что на странице можно нажать, что на ней неправильно и изменилась ли она. Код уходит в страницу текстом и живёт в window.__eye.
export interface Item {
  /** Номер в последнем осмотре. */
  n: number;
  kind: 'field' | 'file' | 'check' | 'select' | 'button' | 'link' | 'option' | 'tab';
  label: string;
  /** Одинаковые кнопки одинаковых мест: по ней решаем, нажимали ли уже. */
  sig: string;
  /** Место без подписи: списки из ста похожих строк нажимаются выборочно. */
  place: string;
  href?: string;
  /** Уже включено, выбрано или открыто: повторное нажатие и не должно ничего менять. */
  on?: boolean;
  type?: string;
  submit?: boolean;
  /** Список, в котором ещё ничего не выбрали, или обязательная пустая галочка. */
  blank?: boolean;
  danger?: boolean;
  close?: boolean;
}
export interface Look {
  path: string;
  /** Названия открытых окон и меню, верхнее последним. */
  layers: string[];
  items: Item[];
  loading: boolean;
  gate: boolean;
  empty: boolean;
}
export interface Trouble { kind: string; text: string; at: string }

export const EYE = String.raw`(() => {
  if (window.__eye) return;
  const LAYERS = '[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-radix-popper-content-wrapper]';
  const PRESS = 'a[href],button,summary,select,input:not([type=hidden]),textarea,[role=button],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=checkbox],[role=radio],[role=link],[contenteditable=true],[contenteditable=""]';
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
  const flat = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const plain = (s) => flat(s).replace(/«[^»]*»/g, '«»').replace(/“[^”]*”/g, '“”').replace(/\d+/g, '#').slice(0, 60);
  const byId = (ids) => flat((ids ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
  const layers = () => {
    const all = [...document.querySelectorAll(LAYERS)].filter((e) => seen(e) && !e.closest('[aria-hidden=true]') && e.getAttribute('data-state') !== 'closed' && !e.closest('.tip') && !e.querySelector(':scope > .tip'));
    return all.filter((e) => !all.some((p) => p !== e && p.contains(e)));
  };
  const nameOf = (e) => {
    const inner = e.matches('[data-radix-popper-content-wrapper]') ? e.firstElementChild ?? e : e;
    const h = inner.querySelector('h1,h2,h3');
    return plain(byId(inner.getAttribute('aria-labelledby')) || inner.getAttribute('aria-label') || (h ? h.textContent : '') || inner.getAttribute('role') || 'окно');
  };
  const shape = (e, root) => {
    const out = [];
    for (let x = e, i = 0; x && x !== root && x !== document.body && i < 4; x = x.parentElement, i++) out.push(x.tagName.toLowerCase() + (typeof x.className === 'string' && x.className ? '.' + x.className.trim().split(/\s+/).slice(0, 2).join('.') : ''));
    return out.reverse().join('>');
  };
  const pattern = (href) => { const u = new URL(href, location.href); return (u.origin === location.origin ? '' : u.origin) + u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\/\d[\d-]*(?=\/|$)/g, '/:n') + ([...u.searchParams.keys()].length ? '?' + [...u.searchParams.keys()].join('&') : ''); };
  const labelOf = (e) => flat(e.getAttribute('aria-label') || byId(e.getAttribute('aria-labelledby')) || (e.matches('input,textarea,select') ? e.labels?.[0]?.innerText : '') || e.innerText || e.getAttribute('title') || e.getAttribute('placeholder') || e.getAttribute('name') || '');
  let list = [];
  const look = () => {
    const open = layers();
    const top = open.at(-1) ?? null;
    const root = top ?? document.body;
    // Меню на телефоне выезжает поверх страницы, хотя окном не называется: пока оно открыто, под ним ничего не нажать.
    const drawer = !top && document.querySelector('.shell[data-open]');
    const inner = [...root.querySelectorAll(PRESS)].filter((e) => !drawer || e.closest('nav.nav,.tabbar'));
    // Строка таблицы или карточка, которая слушает нажатие сама.
    for (const e of root.querySelectorAll('tr,li,div,span,article,section,td,label')) if (getComputedStyle(e).cursor === 'pointer' && getComputedStyle(e.parentElement).cursor !== 'pointer' && !e.closest(PRESS) && !(e.matches('label') && e.querySelector('input'))) inner.push(e);
    const items = [];
    list = [];
    const counts = new Map();
    for (const e of inner) {
      const type = e.getAttribute('type');
      const boxed = e.matches('input[type=checkbox],input[type=radio],input[type=file]');
      const face = boxed && !seen(e) ? e.closest('label') : e;
      if (!face || !seen(face) || e.matches(':disabled,[aria-disabled=true],[data-disabled]') || e.closest('[inert],[aria-hidden=true],fieldset:disabled,.toast-zone,vite-error-overlay')) continue;
      if (getComputedStyle(face).pointerEvents === 'none') continue;
      const role = e.getAttribute('role');
      const href = e.matches('a[href]') ? e.href : undefined;
      const kind = type === 'file' ? 'file' : boxed || role === 'switch' || role === 'checkbox' || role === 'radio' ? 'check' : e.matches('select') ? 'select' : e.matches('input,textarea,[contenteditable]') ? 'field' : href ? 'link' : role === 'option' || (role ?? '').startsWith('menuitem') ? 'option' : role === 'tab' ? 'tab' : 'button';
      const label = labelOf(e).slice(0, 80);
      const shell = e.closest('nav.nav,.tabbar,.topbar') ? 'меню' : e.closest('.st-nav,.subnav') ? 'вкладки' : '';
      const place = [shell || (top ? nameOf(top) : ''), kind, kind === 'link' ? '' : shape(e, root)].join('|');
      const sig = kind === 'link' ? ['a', shell && shell, pattern(href), e.hasAttribute('download') ? 'файл' : ''].join('|') : place + '|' + plain(label);
      const nth = counts.get(sig) ?? 0;
      counts.set(sig, nth + 1);
      if (nth > 0) continue;
      const on = e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-pressed') === 'true' || !!e.getAttribute('aria-current') || (type === 'radio' && e.checked) || (role === 'radio' && e.getAttribute('aria-checked') === 'true') || (e.closest('[role=group],[role=radiogroup]') && e.getAttribute('data-state') === 'on') || (!!href && href.split('#')[0] === location.href.split('#')[0]);
      items.push({
        n: list.length, kind, label, sig, place, href, on: !!on || undefined, type: type ?? (e.matches('textarea') ? 'long' : e.inputMode === 'decimal' || e.inputMode === 'numeric' ? 'number' : undefined),
        submit: (e.matches('button') && e.type === 'submit' && !!e.closest('form')) || (e.matches('button.primary') && !!top) || undefined, danger: e.matches('.danger') || undefined,
        blank: e.matches('.input.select[data-empty],input[type=checkbox]:required:not(:checked)') || undefined,
        close: (!!top && !!e.closest('.dialog-head') && e.matches('.icon-btn')) || undefined,
      });
      list.push(face);
    }
    return { path: location.pathname + location.search, layers: drawer ? ['меню'] : open.map(nameOf), items, loading: [...document.querySelectorAll('.loading,.spinner')].some(seen) || (!open.length && [...document.querySelectorAll('.shade')].some(seen)), gate: !!document.querySelector('main.gate'), empty: flat(document.body.innerText).length < 3 && !document.querySelector('iframe,img,canvas') };
  };
  /** Прокрутить и сказать, куда нажать и не закрыто ли это место чем-то другим. */
  const aim = (n) => {
    const e = list[n];
    if (!e?.isConnected || !seen(e)) return null;
    const place = (where) => {
    // Схему процесса двигают мышью: прокрути её, и она тут же вернётся на место, а нажатие попадёт в соседний шаг.
    if (!e.closest('.react-flow')) e.scrollIntoView({ block: where, inline: where, behavior: 'instant' });
    const r = [...e.getClientRects()].find((x) => x.width > 0 && x.height > 0) ?? e.getBoundingClientRect();
    const [x, y] = [r.x + Math.min(r.width / 2, 200), r.y + Math.min(r.height / 2, 60)];
    const hit = document.elementFromPoint(x, y);
    const mine = !!hit && (e.contains(hit) || hit === e.parentElement || hit.closest('label')?.contains(e) || e.closest('label')?.contains(hit));
    return { x, y, by: mine ? '' : hit ? shape(hit) + ' «' + flat(hit.textContent).slice(0, 40) + '»' : 'за краем экрана' };
    };
    const near = place('nearest');
    if (!near.by) return near;
    const mid = place('center');
    // Схему процесса двигают мышью, а не прокруткой: шаг за её краем сейчас не нажать.
    if (mid.by && e.closest('.react-flow')) return null;
    // Ссылка для клавиатуры ждёт за краем экрана, пока на неё не перейдут: мышью её не нажать.
    return mid.by === 'за краем экрана' ? null : mid;
  };
  const at = (e) => shape(e.nodeType === 3 ? e.parentElement : e);
  /** Отпечаток страницы: нажали, и он не изменился, значит, кнопка ничего не сделала. */
  const print = () => {
    const html = document.body.innerHTML.replace(/ data-state="(closed|delayed-open|instant-open)"/g, '').replace(/ (data-highlighted|data-focus-visible|aria-describedby|style)="[^"]*"/g, '');
    const values = [...document.querySelectorAll('input,textarea,select')].map((e) => (e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value)).join('|');
    const text = location.href + Math.round(scrollY) + '/' + Math.round(document.querySelector('main')?.scrollTop ?? 0) + document.title + document.documentElement.className + JSON.stringify(document.documentElement.dataset) + html + values;
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return h;
  };
  /** Отказ уже написан на экране: повторное нажатие ничего к нему не добавит. */
  const told = () => [...(layers().at(-1) ?? document).querySelectorAll('[role=alert]')].some((e) => e.textContent.trim() && seen(e));
  /** Где курсор. Сама нажатая кнопка не считается: фокус на ней ничего не говорит человеку. */
  const focus = (n) => { const e = document.activeElement; return !e || e === document.body || e === list[n] ? '' : (e.matches(':invalid') ? 'незаполнено ' : '') + shape(e) + labelOf(e).slice(0, 40); };
  const SKIP = 'script,style,pre,code,kbd,samp,textarea,[contenteditable=true],[data-code],.code,.code-area,option';
  const WRONG = [
    ['слово программы', /(^|[^\p{L}\w.\/-])(undefined|NaN|null|Infinity|Invalid Date|\[object \w+\])(?![\p{L}\w\/-])/u],
    ['подстановка', /\{\{|\}\}|(^|[^$\w])\{[a-z][a-zA-Z]{0,20}\}|⟨|⟩/],
    ['номер вместо имени', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/],
    ['код вместо слов', /(^|[\s(«"])(?!https?:)[a-z]{2,}_[a-z_]{2,}(?=$|[\s).,»":])/],
  ];
  // Цвет в числах: браузер сам разбирает любую запись, поэтому рисуем точку и читаем её.
  const brush = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const paints = new Map();
  const paint = (c) => {
    if (!paints.has(c)) {
      brush.clearRect(0, 0, 1, 1);
      brush.fillStyle = c;
      brush.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = brush.getImageData(0, 0, 1, 1).data;
      paints.set(c, [r, g, b, a / 255]);
    }
    return paints.get(c);
  };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  /** На чём лежит текст. null: под ним картинка или переход цвета, мерить нечем. */
  const ground = (e) => {
    const list = [];
    for (let x = e; x; x = x.parentElement) {
      const s = getComputedStyle(x);
      if (s.backgroundImage !== 'none') return null;
      const c = paint(s.backgroundColor);
      if (c[3] > 0) list.push(c);
      if (c[3] === 1) break;
    }
    return list.reverse().reduce((under, top) => over(top, under), paint(getComputedStyle(document.documentElement).backgroundColor)[3] ? paint(getComputedStyle(document.documentElement).backgroundColor) : [255, 255, 255, 1]);
  };
  const light = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  /** Текст, который не прочитать, и светлые пятна в тёмной теме. */
  const faint = (dark, add) => {
    const done = new Set();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const p = t.parentElement;
      if (!p || done.has(p) || !/[\p{L}\p{N}]/u.test(t.data) || p.closest('script,style,option,.sr,:disabled,[aria-disabled=true],[data-disabled],[aria-hidden=true]')) continue;
      done.add(p);
      if (!seen(p)) continue;
      const under = ground(p);
      if (!under) continue;
      let shown = 1;
      for (let x = p; x; x = x.parentElement) shown *= Number(getComputedStyle(x).opacity);
      const c = paint(getComputedStyle(p).color);
      const [a, b] = [light(over([c[0], c[1], c[2], c[3] * shown], under)), light(under)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 3) add('плохо видно', ratio.toFixed(1) + ' «' + flat(t.data).slice(0, 40) + '»', p);
    }
    if (dark) for (const e of document.body.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      if (r.width * r.height < 12000 || r.height < 60 || e.matches('img,canvas,video,iframe,svg *') || e.closest('[data-code],.paper-sheet')) continue;
      const c = paint(getComputedStyle(e).backgroundColor);
      if (c[3] > 0.5 && light(c) > 0.7 && seen(e)) add('светлое пятно', Math.round(r.width) + '×' + Math.round(r.height), e);
    }
  };
  /** Что на экране неправильно. */
  const troubles = (o) => {
    const out = [];
    const add = (kind, text, e) => { if (out.length < 40) out.push({ kind, text: flat(text).slice(0, 160), at: at(e) }); };
    const check = (text, e) => {
      for (const [kind, rule] of WRONG) if (rule.test(text)) add(kind, text, e);
      if (o.en && /[А-Яа-яЁё]{2,}/.test(text) && !e.closest?.('[lang=ru]') && !/^Русский$/.test(text.trim())) add('русское в английском', text, e);
    };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const p = t.parentElement;
      const s = t.data;
      if (!s.trim() || !p || p.closest(SKIP) || !(/[_{}⟨⟩\[]|undefined|NaN|null|Infinity|Invalid|[0-9a-f]{8}-/.test(s) || (o.en && /[А-Яа-яЁё]/.test(s))) || !seen(p)) continue;
      check(s, p);
    }
    for (const e of document.querySelectorAll('[aria-label],[title],[placeholder],img[alt]')) if (!e.closest('pre,code,.code') && seen(e)) for (const a of ['aria-label', 'title', 'placeholder', 'alt']) if (e.getAttribute(a)) check(e.getAttribute(a), e);
    const wide = document.documentElement.scrollWidth - o.width;
    if (wide > 1) {
      const worst = [...document.body.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > o.width + 1 && seen(e)).sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0] ?? document.body;
      add('шире экрана', 'на ' + wide + ' точек', worst);
    }
    if (o.colors) faint(o.dark, add);
    for (const e of layers()) {
      const r = e.getBoundingClientRect();
      if (r.left < -1 || r.right > o.width + 1 || r.top < -1 || (r.bottom > innerHeight + 1 && !e.matches('[data-radix-popper-content-wrapper]'))) add('окно за краем', nameOf(e) + ' ' + [r.left, r.top, r.right, r.bottom].map(Math.round).join(' ') + ' при ' + o.width + '×' + innerHeight, e);
    }
    return out;
  };
  const el = (n) => list[n];
  let touched = performance.now();
  new MutationObserver(() => { touched = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state', 'class', 'disabled', 'aria-expanded', 'hidden'] });
  /** Страница перестала перерисовываться. */
  const calm = (quiet) => new Promise((done) => {
    const from = performance.now();
    const step = () => {
      const now = performance.now();
      if (now - from > 2000 || (now - from > quiet && now - touched > quiet)) done(1);
      else setTimeout(step, 16);
    };
    setTimeout(step, 16);
  });
  window.__eye = { look, aim, print, told, focus, troubles, el, calm };
})()`;
