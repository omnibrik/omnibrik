// Вредное в статье, объявлении и сообщении остаётся текстом. Рисуем теми же компонентами, что и на экране, и разбираем готовую вёрстку.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { pageLink } from '@crm/shared/knowledge';

const OWN = 'http://company.localhost:4100';
let vite: ViteDevServer;
let draw: (component: ComponentType<any>, props: object) => string;
let PageText: ComponentType<any>;
let MessageText: ComponentType<any>;
before(async () => {
  // Браузера здесь нет, а часть модулей при загрузке к нему обращается.
  Object.assign(globalThis, { window: globalThis, document: { cookie: '' }, addEventListener: () => undefined, localStorage: { getItem: () => null, setItem: () => undefined }, location: { origin: OWN, pathname: '/', search: '', hash: '' } });
  const root = resolve(import.meta.dirname, '../../web');
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, cacheDir: resolve(import.meta.dirname, '../../node_modules/.vite-markup') });
  ({ PageText } = await vite.ssrLoadModule('/src/pages/knowledge/Text.tsx') as { PageText: ComponentType<any> });
  ({ MessageText } = await vite.ssrLoadModule('/src/pages/talk/parts.tsx') as { MessageText: ComponentType<any> });
  draw = (component, props) => renderToStaticMarkup(createElement(component, props));
});
after(() => vite?.close());

const ID = '0b7e7a52-6f0e-4c55-9d5c-0e6a4d1f2a3b';
const TAGS = /^(div|p|span|a|img|video|b|strong|em|del|code|pre|br|hr|ul|ol|li|h4|blockquote|table|thead|tbody|tr|th|td|small|label|input|button|svg|path|polygon|polyline|line|rect|circle)$/;
/** Каждый тег и каждый адрес готовой вёрстки. */
const TAG = /<([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/gi;
function check(html: string, from: string): void {
  // React пишет каждое значение в кавычках. Всё, что так не разбирается, попало в вёрстку мимо него.
  assert.ok(!html.replace(TAG, '').replace(/<\/[a-z][\w-]*>/gi, '').includes('<'), `${from} → ${html}`);
  for (const [, tag, rest] of html.matchAll(TAG)) {
    assert.match(tag, TAGS, `${from} → <${tag}>`);
    for (const [, name, value = ''] of rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
      assert.ok(!/^(on|srcdoc|formaction|action)/i.test(name), `${from} → ${name}`);
      const url = value.replaceAll('&amp;', '&');
      if (name === 'href') assert.ok(/^(https?:\/\/|mailto:|tel:)/.test(url) || pageLink(url) || url === `/api/files/${ID}`, `${from} → href ${url}`);
      if (name === 'src' || name === 'poster') assert.equal(url, `/api/files/${ID}`, `${from} → src ${url}`);
    }
  }
}
const BAD = [
  '<script>alert(1)</script>', 'Текст <script src="https://evil.example/x.js"></script> дальше', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '<iframe src="javascript:alert(1)"></iframe>', '<a href="javascript:alert(1)">сюда</a>', '<style>*{display:none}</style>',
  '[сюда](javascript:alert(1))', '[сюда](JaVaScRiPt:alert(1))', '[сюда](java&#115;cript:alert(1))', '[сюда](<java\tscript:alert(1)>)', '[сюда]( javascript:alert(1) )', '[сюда](data:text/html;base64,PHNjcmlwdD4=)', '[сюда](vbscript:msgbox)', '[сюда](file:///etc/passwd)', '[сюда](blob:https://x/1)',
  '<javascript:alert(1)>', '[сюда]: javascript:alert(1)\n\n[сюда]', '[сюда](//evil.example)', '[сюда](/api/logout)', '[сюда](/\\evil.example)', `[сюда](/requests/../../api/users)`, '[сюда](/knowledge"onclick="alert(1))', 'https://ok.example/"onmouseover="alert(1)',
  '![x](javascript:alert(1))', '![x](https://evil.example/track.png)', '![x](data:image/svg+xml;base64,PHN2Zz4=)', '![x" onerror="alert(1)](https://evil.example/a.png)', '[![x](javascript:alert(1))](javascript:alert(2))',
  '| <script>1</script> | [a](javascript:1) |\n| --- | --- |\n| <img src=x onerror=1> | ![b](javascript:2) |', '- [ ] <img src=x onerror=1>\n- [x] [a](javascript:1)', '# <img src=x onerror=1>\n\n> <script>1</script>', '```html\n<script>alert(1)</script>\n```', '`<script>1</script>`',
];

test('вредная разметка в статье и сообщении остаётся текстом', () => {
  // Сама проверка замечает то, что ищет.
  for (const html of [BAD[0], BAD[2], '<a href="javascript:alert(1)">x</a>', '<a href="//evil.example">x</a>', '<img src="https://evil.example/a.png"/>', '<p onclick="x">x</p>']) assert.throws(() => check(html, 'образец'), html);
  for (const text of BAD) {
    check(draw(PageText, { text }), text);
    check(draw(MessageText, { text, mentions: [{ kind: 'user', id: ID, name: '<img src=x onerror=1>' }] }), text);
  }
  assert.match(draw(PageText, { text: BAD[0] }), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'написанное видно как есть');
});

test('обычное при этом работает', () => {
  const html = draw(PageText, { text: `## Правила\n\n![Схема](/api/files/${ID})\n\n[Заявка](/requests/${ID}) и [сайт](https://example.com/a?b=1&c=2)\n\n[Документ](/api/files/${ID})\n\n| А | Б |\n| --- | --- |\n| 1 | 2 |\n\n- [ ] Проверить` });
  check(html, 'обычная статья');
  for (const part of [`<img src="/api/files/${ID}" alt="Схема"`, `<a href="/requests/${ID}">Заявка</a>`, 'href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow"', '<td>1</td>', 'type="checkbox"', 'data-level="2">Правила']) assert.ok(html.includes(part), `${part}\n${html}`);
  assert.match(draw(MessageText, { text: `Смотрите ${OWN}/requests/${ID}.` }), new RegExp(`<a href="/requests/${ID}">`), 'свой адрес открывается внутри');
  // Видео показывается кнопкой: до нажатия чужой сайт ничего о читателе не узнаёт.
  const video = draw(PageText, { text: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  assert.ok(video.includes('guide-video') && !/iframe|youtube\.com/.test(video), video);
});

test('ссылка на закрытую статью никуда не ведёт', () => {
  const text = `[закрытая статья](/knowledge/a/${ID})`;
  assert.ok(!draw(PageText, { text, links: {} }).includes('href'));
  assert.ok(draw(PageText, { text, links: { [ID]: 'Название' } }).includes(`href="/knowledge/a/${ID}"`));
});

test('внутренним считается только адрес страницы этой системы', () => {
  for (const good of ['/knowledge/a/1', '/requests?process=1', '/company/chats/x?m=1', '/s/1']) assert.equal(pageLink(good), good);
  for (const bad of ['//evil.example', '/api/logout', '/\\evil', '/knowledge/../api', 'javascript:1', '/requests/%2e%2e/x', '/unknown', '/tasks\n//evil']) assert.equal(pageLink(bad), null, bad);
});
