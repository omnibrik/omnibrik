// Вся справка одним файлом PDF: npm run guide:docs [ru|en]
// Порядок страниц берётся из оглавления docs/<язык>/README.md, ссылки между страницами работают внутри файла.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { isLang, type Lang } from '@crm/shared/i18n';
import { Marked } from 'marked';
import { openBrowser, type Page } from '../browser.ts';
import { fonts, MARK, titled, url } from './book.ts';
import { root, VERSION_NOW } from './stand.ts';

const TEXT = {
  ru: { title: 'Документация Omnibrik CRM', about: 'Как работать в системе, настроить её под себя, поставить на свой сервер и доработать', contents: 'Содержание', version: 'Версия', guide: 'Короткий путь с картинками лежит в отдельном файле: «Как пользоваться Omnibrik CRM».' },
  en: { title: 'Omnibrik CRM documentation', about: 'How to work in the system, set it up for your company, host it yourself and extend it', contents: 'Contents', version: 'Version', guide: 'The short illustrated way in is a separate file: “How to use Omnibrik CRM”.' },
} as const;

const STYLE = `
@page { size: A4; margin: 20mm 19mm 21mm; @bottom-right { content: counter(page); font: 400 9pt Onest, sans-serif; color: #676e69; } }
@page cover { margin: 0; @bottom-right { content: none; } }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; }
body { font: 400 10.4pt/1.55 Onest, sans-serif; color: #1a1d1b; }
a { color: #1f4fd8; text-decoration: none; }
.cover { page: cover; height: 297mm; padding: 26mm 22mm; background: #1a1d1b; color: #fff; display: flex; flex-direction: column; justify-content: flex-end; break-after: page; }
.cover h1 { font-size: 44pt; line-height: 1; letter-spacing: -.035em; font-weight: 750; }
.cover p { margin-top: 9mm; font-size: 13pt; line-height: 1.45; color: #c9cfc9; max-width: 130mm; }
.cover small { margin-top: 16mm; font-size: 10pt; color: #9aa39c; }
.cover svg { width: 22mm; margin-bottom: auto; }
.toc { break-after: page; }
.toc > h2 { font-size: 26pt; letter-spacing: -.02em; margin-bottom: 9mm; }
.toc section { margin-bottom: 5mm; }
.toc li { break-inside: avoid; }
.toc h3 { font-size: 12.5pt; margin-bottom: 1.2mm; break-after: avoid; }
.toc li { list-style: none; border-bottom: .25mm solid #dfe2dc; }
.toc li a { display: flex; justify-content: space-between; gap: 8mm; padding: 1.1mm 0; color: #1a1d1b; }
.toc li span { color: #676e69; font-feature-settings: 'tnum' 1; }
article { break-before: page; }
article .part { font-size: 9.5pt; color: #676e69; margin-bottom: 2.5mm; }
h1.title { font-size: 25pt; line-height: 1.12; letter-spacing: -.024em; font-weight: 700; margin-bottom: 6mm; text-wrap: balance; }
article h2 { font-size: 15pt; line-height: 1.25; letter-spacing: -.01em; margin: 8.5mm 0 2.8mm; break-after: avoid; }
article h3 { font-size: 11.6pt; margin: 6mm 0 2mm; break-after: avoid; }
p { margin-bottom: 3mm; orphans: 2; widows: 2; }
ul, ol { margin: 0 0 3.4mm 5.5mm; }
li { margin-bottom: 1.3mm; }
li > ul, li > ol { margin-top: 1.3mm; margin-bottom: 0; }
strong { font-weight: 650; }
code { font: 9.2pt/1.4 'Cascadia Mono', Consolas, 'DejaVu Sans Mono', monospace; background: #f1f2ef; border-radius: 1mm; padding: .3mm 1.1mm; }
pre { background: #f1f2ef; border-radius: 2mm; padding: 3.6mm 4.2mm; margin-bottom: 4mm; white-space: pre-wrap; overflow-wrap: anywhere; }
pre code { background: none; padding: 0; font-size: 8.6pt; }
table { width: 100%; border-collapse: collapse; margin-bottom: 4.5mm; font-size: 9.6pt; line-height: 1.45; }
th, td { text-align: left; vertical-align: top; padding: 1.9mm 4mm 1.9mm 0; border-bottom: .25mm solid #dfe2dc; overflow-wrap: break-word; }
th { font-weight: 550; color: #535a55; border-color: #c4c9c1; }
tr { break-inside: avoid; }
blockquote { border: .3mm solid #c4c9c1; border-radius: 2mm; padding: 3mm 4mm; margin-bottom: 4mm; }
blockquote p:last-child { margin-bottom: 0; }
img { max-width: 100%; border: .25mm solid #dfe2dc; border-radius: 2mm; margin: 1mm 0 3mm; }
`;

interface Doc { path: string; id: string; name: string; part: string; html: string }
const idOf = (path: string): string => path.replace(/\.md$/, '').replaceAll('/', '-');
/** Как GitHub называет заголовки: по этим именам ссылаются внутри страницы. */
const slug = (s: string): string => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');

function read(lang: Lang): Doc[] {
  const dir = resolve(root, 'docs', lang);
  const index = readFileSync(join(dir, 'README.md'), 'utf8');
  const list: Doc[] = [];
  let part = '';
  for (const line of index.split(/\r?\n/)) {
    if (line.startsWith('## ')) part = line.slice(3).trim();
    const m = /^- \[([^\]]+)\]\(([^)]+\.md)\)/.exec(line);
    if (m) list.push({ path: m[2], id: idOf(m[2]), name: m[1], part, html: '' });
  }
  const own = new Set(list.map((d) => d.path));
  for (const d of list) {
    const md = new Marked({
      renderer: {
        heading({ tokens, depth, text }) {
          const inside = this.parser.parseInline(tokens);
          return depth === 1 ? `<h1 class="title">${inside}</h1>` : `<h${depth} id="${d.id}--${slug(text)}">${inside}</h${depth}>`;
        },
        link({ href, tokens }) {
          const inside = this.parser.parseInline(tokens);
          if (/^(https?:|mailto:)/.test(href)) return `<a href="${href}">${inside}</a>`;
          const [file, hash] = href.split('#');
          const target = file ? posix.normalize(posix.join(posix.dirname(d.path), file)) : d.path;
          // Ссылки на файлы проекта вне справки в PDF вести некуда, остаются слова.
          if (!own.has(target)) return inside;
          return `<a href="#${idOf(target)}${hash ? `--${slug(decodeURIComponent(hash).replaceAll('-', ' '))}` : ''}">${inside}</a>`;
        },
        image({ href, text }) { return `<img src="${url(join(dir, dirname(d.path), href))}" alt="${text.replaceAll('"', '&quot;')}">`; },
      },
    });
    // Длинный путь в узкой колонке переносится после косой черты, а не посреди слова.
    d.html = md.parse(readFileSync(join(dir, d.path), 'utf8'), { async: false }).replace(/(?<!<pre>)<code>([^<]*)<\/code>/g, (_, text: string) => `<code>${text.replaceAll('/', '/<wbr>')}</code>`);
  }
  return list;
}

const article = (d: Doc): string => `<article id="${d.id}"><p class="part">${d.part}</p>${d.html}</article>`;
const wrap = (lang: Lang, title: string, body: string): string => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>${fonts()}${STYLE}</style></head><body>${body}</body></html>`;
const pagesIn = (pdf: Buffer): number => pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0;

async function print(page: Page, file: string, html: string): Promise<Buffer> {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
  await page.go(url(file));
  await page.js('document.fonts.ready.then(() => 1)');
  return page.pdf();
}
const lang = (process.argv.slice(2).find(isLang) ?? 'ru') as Lang;
const t = TEXT[lang];
const docs = read(lang);
const temp = resolve(root, `node_modules/.cache/crm-docs-${lang}.html`);
const browser = await openBrowser();
try {
  const page = await browser.page({ width: 900, height: 1200 });
  // Номера страниц для содержания: каждый раздел печатается отдельно и считается.
  const counts: number[] = [];
  for (const d of docs) counts.push(pagesIn(await print(page, temp, wrap(lang, d.name, article(d)))));
  const toc = (first: number) => {
    let n = first;
    const at = new Map(docs.map((d, i) => { const here = n; n += counts[i]; return [d.id, here]; }));
    const parts = [...new Set(docs.map((d) => d.part))];
    return `<div class="toc"><h2>${t.contents}</h2>${parts.map((p) => `<section><h3>${p}</h3><ul>${docs.filter((d) => d.part === p).map((d) => `<li><a href="#${d.id}">${d.name}<span>${at.get(d.id)}</span></a></li>`).join('')}</ul></section>`).join('')}</div>`;
  };
  const tocPages = pagesIn(await print(page, temp, wrap(lang, t.contents, toc(1))));
  const cover = `<div class="cover">${MARK}<h1>${t.title}</h1><p>${t.about}</p><p>${t.guide}</p><small>${t.version} ${VERSION_NOW}</small></div>`;
  const pdf = await print(page, temp, wrap(lang, titled(t.title), cover + toc(2 + tocPages) + docs.map(article).join('')));
  const file = resolve(root, `docs-${lang}.pdf`);
  writeFileSync(file, pdf);
  const total = 1 + tocPages + counts.reduce((a, b) => a + b, 0);
  console.log(`готово: ${file}, разделов ${docs.length}, страниц ${pagesIn(pdf)}, ${(pdf.length / 1048576).toFixed(1)} МБ`);
  if (pagesIn(pdf) !== total) {
    console.log(`номера в содержании неверны: ожидалось страниц ${total}`);
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
