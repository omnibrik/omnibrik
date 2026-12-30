// Чат и форма CRM на сайте компании. Чужих библиотек нет, кук скрипт не ставит, в страницу добавляет только кнопку и рамку.
//   <script async src="https://crm.example.com/widget.js" data-chat></script>
//   <script async src="https://crm.example.com/widget.js" data-form="код формы"></script>
// Ещё понимает data-side="left" (кнопка слева) и data-theme="dark" или "auto".
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || !script.src) return;
  var home = new URL(script.src).origin;
  var data = script.dataset;
  var russian = /^(ru|kk|be|uk|ky)/i.test(document.documentElement.lang || navigator.language || '');
  var words = russian ? { open: 'Открыть чат', close: 'Закрыть чат', chat: 'Чат', form: 'Форма заявки', unread: 'новых сообщений: ' } : { open: 'Open chat', close: 'Close chat', chat: 'Chat', form: 'Request form', unread: 'new messages: ' };

  function frame(path, title) {
    var el = document.createElement('iframe');
    el.src = home + path + '?widget=1&site=' + encodeURIComponent(location.origin) + '&theme=' + encodeURIComponent(data.theme || 'light');
    el.title = title;
    el.referrerPolicy = 'origin';
    return el;
  }
  // Слушаем только свою рамку и только адрес CRM.
  function listen(el, on) {
    addEventListener('message', function (e) {
      if (e.source === el.contentWindow && e.origin === home && e.data && e.data.crm === 1) on(e.data);
    });
  }

  if (data.form) {
    var form = frame('/embed/form/' + encodeURIComponent(data.form), words.form);
    form.style.cssText = 'display:block;width:100%;height:420px;border:0;background:transparent';
    listen(form, function (m) {
      if (m.type === 'height' && m.height > 0) form.style.height = Math.min(m.height, 6000) + 'px';
    });
    script.after(form);
    return;
  }
  if (!('chat' in data) || window.__crmChat) return;
  window.__crmChat = true;

  // Метка посетителя: по ней он видит свою переписку в этом браузере.
  var KEY = 'crm-chat';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { /* хранилище закрыто: переписка живёт, пока открыта страница */ }
  function keep(part) {
    Object.assign(saved, part);
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* то же самое */ }
  }

  function start() {
    var left = data.side === 'left';
    var host = document.createElement('div');
    var root = host.attachShadow({ mode: 'open' });
    // Таблица стилей, собранная скриптом, работает и там, где сайт запрещает стили внутри страницы.
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(
      ':host{all:initial}' +
      '.box{position:fixed;z-index:2147483000;bottom:92px;' + (left ? 'left' : 'right') + ':20px;width:min(380px,calc(100vw - 40px));height:min(600px,calc(100vh - 120px));overflow:hidden;border-radius:16px;background:#fff;box-shadow:0 10px 40px rgb(0 0 0/.24)}' +
      '.box[data-dark]{background:#1b1e1c}' +
      '.box[hidden]{display:none}' +
      '.box iframe{display:block;width:100%;height:100%;border:0}' +
      'button{position:fixed;z-index:2147483000;bottom:20px;' + (left ? 'left' : 'right') + ':20px;display:grid;place-items:center;width:58px;height:58px;padding:0;border:0;border-radius:50%;background:#1a1d1b;color:#fff;box-shadow:0 4px 16px rgb(0 0 0/.28);cursor:pointer}' +
      'button:hover{background:#2f3431}' +
      'button:focus-visible{outline:3px solid #7f9dff;outline-offset:3px}' +
      'button b{position:absolute;top:-3px;right:-3px;min-width:22px;padding:0 6px;box-sizing:border-box;border-radius:99px;background:#c02f38;font:600 13px/22px system-ui,sans-serif}' +
      'button b:empty{display:none}' +
      '@media (max-width:520px){.box{inset:0;width:100%;height:100dvh;border-radius:0}.box:not([hidden])+button{display:none}}'
    );
    root.adoptedStyleSheets = [sheet];
    var box = document.createElement('div');
    box.className = 'box';
    box.hidden = true;
    if (data.theme === 'dark' || (data.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches)) box.dataset.dark = '';
    var button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg><b></b>';
    var badge = button.querySelector('b');
    var chat = null;
    var unread = 0;

    function say(message) {
      message.crm = 1;
      if (chat && chat.contentWindow) chat.contentWindow.postMessage(message, home);
    }
    function label() {
      button.setAttribute('aria-label', (box.hidden ? words.open : words.close) + (unread ? ', ' + words.unread + unread : ''));
      button.setAttribute('aria-expanded', String(!box.hidden));
      badge.textContent = unread ? String(unread) : '';
    }
    function load() {
      if (chat) return;
      chat = frame('/embed/chat', words.chat);
      listen(chat, function (m) {
        if (m.type === 'ready') {
          say({ type: 'start', visitor: saved.visitor || '', seen: saved.seen || '', contact: !!saved.contact });
          say({ type: 'open', on: !box.hidden });
        }
        if (m.type === 'visitor') keep({ visitor: String(m.visitor) });
        if (m.type === 'seen') keep({ seen: String(m.id) });
        if (m.type === 'contact') keep({ contact: true });
        if (m.type === 'unread') { unread = Number(m.n) || 0; label(); }
        if (m.type === 'close') toggle(false);
      });
      box.append(chat);
    }
    function toggle(on) {
      load();
      box.hidden = !on;
      say({ type: 'open', on: on });
      if (on) { unread = 0; chat.focus(); } else button.focus();
      label();
    }
    button.addEventListener('click', function () { toggle(box.hidden); });
    root.append(box, button);
    label();
    document.body.append(host);
    // Кто уже писал, увидит число новых ответов, не открывая чат. Остальным рамка до нажатия не загружается.
    if (saved.visitor) load();
  }
  if (document.body) start();
  else addEventListener('DOMContentLoaded', start);
})();
