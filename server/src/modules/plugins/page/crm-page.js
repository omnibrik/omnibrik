// Связь страницы модуля с CRM. У страницы нет ни кук, ни содержимого CRM: только эти сообщения, а каждую просьбу проверяет сервер.
// В своей странице модуля (pages) этот файл уже подключён. Странице на сервере разработчика нужна строка:
//   <script src="https://адрес-crm/api/modules/crm-page.js"></script>
(() => {
  const waits = new Map();
  let n = 0;
  let ready;
  const hello = new Promise((done) => { ready = done; });
  // Своя страница лежит в двух рамках: внешняя держит запреты, поэтому CRM на уровень выше.
  const host = window.__crmDepth === 2 ? window.parent.parent : window.parent;
  const script = document.currentScript && document.currentScript.src;
  const origin = window.__crmOrigin || (script ? new URL(script).origin : '*');
  const send = (m) => host.postMessage({ crm: 1, ...m }, origin);
  const ask = (m) => new Promise((done, fail) => {
    const id = ++n;
    waits.set(id, { done, fail });
    send({ ...m, id });
  });
  const paint = (h) => {
    const root = document.documentElement;
    root.lang = h.lang;
    root.dataset.theme = h.theme;
    root.style.colorScheme = h.theme;
    // Когда тема страницы и рамки расходятся, браузер сам закрашивает фон белым или чёрным.
    root.style.background = h.colors['--surface'];
    for (const [k, v] of Object.entries(h.colors)) root.style.setProperty(k, v);
  };
  window.addEventListener('message', (e) => {
    if (e.source !== host || (origin !== '*' && e.origin !== origin) || !e.data || e.data.crm !== 1) return;
    const m = e.data;
    if (m.hello) {
      Object.assign(crm, m.hello);
      paint(m.hello);
      ready(crm);
      for (const fn of watchers) fn(crm);
    } else if (m.id && waits.has(m.id)) {
      const w = waits.get(m.id);
      waits.delete(m.id);
      if (m.error) w.fail(Object.assign(new Error(m.error.message), { code: m.error.code, fields: m.error.fields }));
      else w.done(m.value);
    }
  });
  const watchers = [];
  const crm = {
    /** Обещание: CRM ответила, известны язык, тема, кто смотрит и что открыто (crm.subject). */
    ready: hello,
    /** Операция CRM от имени того, кто смотрит: можно только то, что разрешено и ему, и модулю. */
    call: (operation, input = {}) => ask({ ask: 'call', op: operation, input }),
    /** Функция модуля из actions этой страницы: работает с правами модуля. */
    run: (fn, input = {}) => ask({ ask: 'run', fn, input }),
    /** Свежий билет для сервера разработчика: кто смотрит и что открыто. */
    ticket: () => ask({ ask: 'ticket' }),
    toast: (text) => send({ ask: 'toast', text: String(text) }),
    /** Открыть страницу внутри CRM: /bases/…?row=… */
    open: (path) => send({ ask: 'open', path: String(path) }),
    height: (px) => send({ ask: 'height', px: Math.ceil(px) }),
    /** Вызывается при смене темы или языка. */
    onChange: (fn) => { watchers.push(fn); },
  };
  window.crm = crm;
  const fit = () => crm.height(document.documentElement.getBoundingClientRect().height);
  addEventListener('DOMContentLoaded', () => {
    new ResizeObserver(fit).observe(document.documentElement);
    fit();
  });
  send({ ask: 'hello' });
})();
