// Страницы гайда: разбирает текст docs/guide/<язык>.md и собирает из него и снимков одну страницу для печати.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { Lang } from '@crm/shared/i18n';
import { LOGO, LOGO_INKS, logoShapes } from '@crm/shared/logo';
import { marked } from 'marked';
import { root, VERSION_NOW } from './stand.ts';

/** Размер листа: экран 16:9, чтобы гайд листали и на компьютере, и на показе. */
export const SHEET = { width: 1600, height: 900 };

/** С какой стороны рамки стоит номер: чтобы не закрывал подпись и не налез на соседний. */
export type Side = 'left' | 'right' | 'top' | 'bottom' | 'corner';
export interface Mark { n: number; side: Side; x: number; y: number; width: number; height: number }
/** Снимок и рамки на нём, всё в точках снимка. */
export interface Frame { file: string; width: number; height: number; marks: Mark[]; phone: boolean }

export interface GuidePage {
  id: string;
  chapter: string;
  title: string;
  /** Как сюда попасть: «**Настройки**, **Модули**». */
  where: string;
  lead: string;
  /** Шаги: у каждого, что отмечен на снимке, свой номер. */
  steps: string[];
  notes: string[];
  /** Подписи под снимками, когда их несколько. */
  captions: string[];
  /** Обычный текст страницы без снимка: таблицы, вопросы. */
  body: string;
}
export interface GuideText { title: string; about: string; chapters: { name: string; about: string }[]; pages: GuidePage[] }

/**
 * Устройство файла: «# название», «## глава» с одной строкой о ней, «### заголовок {#имя}» страницы, а под ним
 * дорога к странице «Где: », вступление, шаги «1.», подписи снимков «- » и врезка «> ». Страница без снимка пишется обычным текстом.
 */
export function readGuide(lang: Lang, plain: (id: string) => boolean): GuideText {
  const lines = readFileSync(resolve(root, `docs/guide/${lang}.md`), 'utf8').replaceAll('\r\n', '\n').split('\n');
  const guide: GuideText = { title: '', about: '', chapters: [], pages: [] };
  let page: GuidePage | null = null;
  for (const [i, line] of lines.entries()) {
    const head = /^(#{1,3}) (.+?)(?: \{#([\w-]+)\})?$/.exec(line);
    if (head?.[1] === '#') guide.title = head[2];
    else if (head?.[1] === '##') {
      guide.chapters.push({ name: head[2], about: '' });
      page = null;
    } else if (head) {
      if (!head[3]) throw new Error(`docs/guide/${lang}.md:${i + 1}: у страницы нет имени {#имя}`);
      page = { id: head[3], chapter: guide.chapters.at(-1)?.name ?? '', title: head[2], where: '', lead: '', steps: [], notes: [], captions: [], body: '' };
      guide.pages.push(page);
    } else if (page && plain(page.id)) page.body += `${line}\n`;
    else if (!line.trim()) continue;
    else if (!page) {
      const last = guide.chapters.at(-1);
      if (last) last.about = `${last.about} ${line}`.trim();
      else guide.about = `${guide.about} ${line}`.trim();
    } else if (/^(Где|Where): /.test(line)) page.where = line.replace(/^\S+ /, '');
    else if (/^\d+\. /.test(line)) page.steps.push(line.replace(/^\d+\. /, ''));
    else if (line.startsWith('- ')) page.captions.push(line.slice(2));
    else if (line.startsWith('> ')) page.notes.push(line.slice(2));
    else if (page.steps.length) throw new Error(`docs/guide/${lang}.md:${i + 1}: после шагов обычный текст не пишут, для пояснения есть «> »`);
    else page.lead = `${page.lead} ${line}`.trim();
  }
  return guide;
}

const inline = (s: string): string => (marked.parseInline(s, { async: false }) as string).replaceAll('<code>', '<kbd>').replaceAll('</code>', '</kbd>');
/** Дорога к странице: запятые между пунктами меню становятся стрелками. */
const road = (s: string): string => inline(s).replaceAll('</strong>, <strong>', '</strong><i>›</i><strong>');
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const url = (file: string): string => `file:///${resolve(file).replaceAll('\\', '/').replace(/^\//, '')}`;

const need = createRequire(join(root, 'web/package.json'));
export function fonts(): string {
  const dir = resolve(need.resolve('@fontsource-variable/onest/package.json'), '../files');
  const part = (name: string, range: string) => `@font-face { font-family: Onest; font-weight: 100 900; src: url('${url(join(dir, `onest-${name}-wght-normal.woff2`))}') format('woff2-variations'); unicode-range: ${range}; }`;
  return [
    part('latin', 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2190-2193, U+2212, U+2215'), part('latin-ext', 'U+0100-02BA, U+1E00-1E9F, U+20A0-20AB, U+20AD-20C0'),
    part('cyrillic', 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'), part('cyrillic-ext', 'U+0460-052F, U+2DE0-2DFF, U+A640-A69F'),
  ].join('\n');
}

const STYLE = `
@page { size: ${SHEET.width}px ${SHEET.height}px; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
:root { --bg: #f1f2ef; --paper: #ffffff; --line: #dfe2dc; --line-2: #c4c9c1; --ink: #1a1d1b; --ink-2: #535a55; --ink-3: #676e69; --accent: #d9480f; }
html { -webkit-print-color-adjust: exact; }
body { font: 400 19px/1.5 Onest, sans-serif; color: var(--ink); background: var(--bg); font-feature-settings: 'tnum' 1; }
a { color: inherit; text-decoration: none; }
b, strong { font-weight: 650; }
kbd { font: 550 .84em/1 Onest, sans-serif; background: var(--paper); border: 1px solid var(--line-2); border-bottom-width: 2px; border-radius: 6px; padding: 3px 7px; white-space: nowrap; }
.sheet { position: relative; width: ${SHEET.width}px; height: ${SHEET.height}px; overflow: hidden; break-after: page; background: var(--bg); }
.sheet:last-child { break-after: auto; }

/* Закладки глав на правом краю листа, как у печатной инструкции: по ним и листают, и переходят. */
.tabs { position: absolute; right: 0; top: 0; bottom: 0; width: 34px; display: flex; flex-direction: column; border-left: 1px solid var(--line); }
.tabs a { flex: 1; display: grid; place-items: center; border-bottom: 1px solid var(--line); color: var(--ink-3); }
.tabs a:last-child { border-bottom: 0; }
.tabs span { writing-mode: vertical-rl; font-size: 13px; line-height: 1; font-weight: 550; }
.tabs a.on { background: var(--ink); color: #fff; }
.no { position: absolute; left: 56px; bottom: 34px; font-size: 15px; color: var(--ink-3); }

.step-page { display: grid; grid-template-columns: 404px 1fr; gap: 52px; padding: 56px 82px 56px 56px; height: 100%; }
.words { display: flex; flex-direction: column; min-height: 0; padding-bottom: 40px; }
h2 { font-size: 38px; line-height: 1.12; font-weight: 700; letter-spacing: -.022em; text-wrap: balance; }
.where { margin-top: 14px; font-size: 17px; line-height: 1.45; color: var(--ink-2); }
.where strong { font-weight: 600; color: var(--ink); }
.where i { font-style: normal; margin: 0 7px; color: var(--accent); font-weight: 700; }
.lead { margin-top: 16px; font-size: 21px; line-height: 1.42; color: var(--ink-2); }
ol.steps { list-style: none; margin-top: 26px; display: grid; gap: 15px; }
ol.steps li { display: grid; grid-template-columns: 30px 1fr; gap: 13px; align-items: start; font-size: 19.5px; line-height: 1.4; }
.n { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--accent); color: #fff; font-size: 15px; font-weight: 700; line-height: 1; }
.n.off { background: transparent; color: var(--ink-2); box-shadow: inset 0 0 0 1.5px var(--line-2); }
.note { margin-top: auto; padding-top: 18px; font-size: 17.5px; line-height: 1.45; color: var(--ink-2); }
.note + .note { margin-top: 0; padding-top: 10px; }
.note b { color: var(--ink); }

.view { display: grid; place-items: center; min-width: 0; }
figure { position: relative; }
.shot { position: relative; border-radius: 12px; background: var(--paper); box-shadow: 0 0 0 1px var(--line-2), 0 18px 44px rgb(20 26 22 / .13); }
.shot img { display: block; width: 100%; border-radius: 12px; }
.shot.phone { border-radius: 34px; box-shadow: 0 0 0 9px var(--ink), 0 20px 44px rgb(20 26 22 / .2); }
.shot.phone img { border-radius: 26px; }
.ring { position: absolute; border: 2.5px solid var(--accent); border-radius: 9px; }
.ring .n { position: absolute; font-style: normal; box-shadow: 0 0 0 2.5px #fff; }
.ring.left .n { left: -33px; top: -2.5px; }
.ring.right .n { right: -33px; top: -2.5px; }
.ring.top .n { top: -33px; left: calc(50% - 14px); }
.ring.bottom .n { bottom: -33px; left: calc(50% - 14px); }
.ring.low.left .n, .ring.low.right .n { top: calc(50% - 14px); }
/* Вкладки стоят тесно: номер садится на угол, а не рядом. */
.ring.corner .n { right: -15px; top: -17px; width: 26px; height: 26px; font-size: 14px; }
.many { display: flex; justify-content: center; align-items: flex-start; gap: 44px; }
.column { display: grid; gap: 34px; align-content: center; }
figcaption { margin-top: 18px; font-size: 17.5px; line-height: 1.4; color: var(--ink-2); text-align: left; }
.phone + figcaption { margin-top: 26px; }

.text-page { padding: 56px 100px 56px 56px; height: 100%; display: flex; flex-direction: column; }
.text-page h2 { font-size: 44px; }
.prose { margin-top: 34px; columns: 2; column-gap: 72px; font-size: 20px; line-height: 1.45; }
.prose.one { columns: 1; }
.prose h4 { font-size: 21px; line-height: 1.3; margin: 0 0 6px; break-after: avoid; }
.prose p { margin-bottom: 26px; color: var(--ink-2); break-inside: avoid; }
.prose table { width: 100%; border-collapse: collapse; font-size: 18px; }
.prose td, .prose th { text-align: left; vertical-align: top; padding: 11px 18px 11px 0; border-bottom: 1px solid var(--line-2); }
.prose th { font-size: 15px; font-weight: 550; color: var(--ink-3); }
.prose tr { break-inside: avoid; }
.prose a { color: var(--accent); }

.cover { background: var(--ink); color: #fff; }
.cover > svg { position: absolute; left: 72px; top: 74px; width: 92px; }
.cover .name { position: absolute; left: 72px; bottom: 74px; width: 560px; }
.cover h1 { font-size: 92px; line-height: .98; font-weight: 750; letter-spacing: -.04em; }
.cover p { margin-top: 26px; font-size: 23px; line-height: 1.4; color: #c9cfc9; }
.cover small { display: block; margin-top: 30px; font-size: 17px; color: #9aa39c; }
.cover .shot { position: absolute; left: 690px; top: 96px; width: 1180px; box-shadow: none; }

.contents { padding: 60px 90px 50px 56px; height: 100%; display: flex; flex-direction: column; gap: 40px; }
.contents h2 { font-size: 52px; }
.contents .list { columns: 3; column-gap: 56px; flex: 1; min-height: 0; column-fill: auto; }
.contents section { margin-bottom: 28px; }
.contents h3 { font-size: 21px; line-height: 1.25; margin-bottom: 7px; break-after: avoid; }
.contents li { list-style: none; break-inside: avoid; }
.contents li a { display: flex; justify-content: space-between; gap: 16px; padding: 4.5px 0; font-size: 17px; line-height: 1.3; border-bottom: 1px solid var(--line); }
.contents li span { color: var(--ink-3); }

.parts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0; margin-top: 46px; }
.parts .crop { height: 268px; margin-bottom: 26px; border-radius: 10px; overflow: hidden; background: var(--paper); box-shadow: 0 0 0 1px var(--line-2); }
.parts .crop img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: left top; }
.parts section { position: relative; padding: 0 30px 0 0; }
.parts section + section { padding-left: 30px; border-left: 1px solid var(--line-2); }
.parts h4 { font-size: 27px; line-height: 1.15; letter-spacing: -.01em; margin-bottom: 12px; }
.parts p { font-size: 18px; color: var(--ink-2); }
.parts em { display: block; font-style: normal; margin-top: 18px; padding-top: 16px; border-top: 1px dashed var(--line-2); color: var(--ink); font-size: 17px; }
`;

const ring = (f: Frame, m: Mark): string => {
  const pc = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  return `<i class="ring ${m.side}${m.height < 60 ? ' low' : ''}" style="left:${pc(m.x, f.width)};top:${pc(m.y, f.height)};width:${pc(m.width, f.width)};height:${pc(m.height, f.height)}"><span class="n">${m.n}</span></i>`;
};
const shot = (f: Frame, width: number): string => `<div class="shot${f.phone ? ' phone' : ''}" style="width:${width}px"><img src="${url(f.file)}" width="${width}" height="${Math.round((width * f.height) / f.width)}">${f.marks.map((m) => ring(f, m)).join('')}</div>`;

/** Снимки занимают всё место справа: один целиком, телефоны в ряд, два широких друг под другом. */
function view(p: GuidePage, frames: Frame[]): string {
  const room = { width: 1006, height: 780 };
  const caption = (i: number) => (p.captions[i] ? `<figcaption>${inline(p.captions[i])}</figcaption>` : '');
  if (frames.length === 1) {
    const f = frames[0];
    return `<figure>${shot(f, Math.min(room.width, (room.height * f.width) / f.height))}</figure>`;
  }
  if (frames.every((f) => f.phone)) {
    const gap = 44;
    const width = Math.min(310, (room.width - gap * (frames.length - 1) - 20) / frames.length, ...frames.map((f) => ((room.height - 120) * f.width) / f.height));
    return `<div class="many">${frames.map((f, i) => `<figure style="width:${width}px">${shot(f, width)}${caption(i)}</figure>`).join('')}</div>`;
  }
  if (frames.every((f) => f.width / f.height < 1.3)) {
    const width = (room.width - 44 * (frames.length - 1)) / frames.length;
    return `<div class="many">${frames.map((f, i) => `<figure style="width:${width}px">${shot(f, width)}${caption(i)}</figure>`).join('')}</div>`;
  }
  const gaps = 34 * (frames.length - 1) + p.captions.length * 44;
  const tall = frames.reduce((s, f) => s + f.height / f.width, 0);
  const width = Math.min(room.width, (room.height - gaps) / tall);
  return `<div class="column">${frames.map((f, i) => `<figure>${shot(f, width)}${caption(i)}</figure>`).join('')}</div>`;
}

export interface Words { contents: string; page: string; version: string }
/** Знак проекта для тёмной обложки. */
export const MARK = `<svg viewBox="0 0 ${LOGO.size} ${LOGO.size}" aria-hidden="true">${logoShapes(LOGO_INKS.dark)}</svg>`;
/** Название файла: по номеру в нём команда выпуска узнаёт, что гайд и справка от этой версии. */
export const titled = (title: string): string => `${title}, ${VERSION_NOW}`;
/** Собирает весь гайд одной страницей: дальше её печатает браузер. */
export function bookHtml(lang: Lang, g: GuideText, frames: Map<string, Frame[]>, words: Words): string {
  const first = 3;
  const at = (id: string) => first + g.pages.findIndex((p) => p.id === id);
  const tabs = (now: string) => `<nav class="tabs">${g.chapters.map((c) => `<a href="#${g.pages.find((p) => p.chapter === c.name)!.id}" class="${c.name === now ? 'on' : ''}"><span>${esc(c.name)}</span></a>`).join('')}</nav>`;
  const page = (p: GuidePage): string => {
    const foot = `<a class="no" href="#contents">${at(p.id)}</a>${tabs(p.chapter)}`;
    const own = frames.get(p.id);
    if (p.body || !own?.length) {
      const html = (marked.parse(p.body, { async: false }) as string).replaceAll('<code>', '<kbd>').replaceAll('</code>', '</kbd>');
      const parts = p.id === 'parts';
      const lead = parts ? `<p class="lead" style="max-width:900px">${html.split('<h4')[0].replace(/<\/?p>/g, '')}</p>` : '';
      const inside = parts ? `<div class="parts">${html.split('<h4').slice(1).map((x, i) => `<section>${own?.[i] ? `<div class="crop"><img src="${url(own[i].file)}"></div>` : ''}<h4${x}</section>`).join('')}</div>` : `<div class="prose${html.includes('<table') && !html.includes('<h4') ? ' one' : ''}">${html}</div>`;
      return `<section class="sheet" id="${p.id}"><div class="text-page"><h2>${inline(p.title)}</h2>${lead}${inside}</div>${foot}</section>`;
    }
    const numbered = new Set(own.flatMap((f) => f.marks.map((m) => m.n)));
    const steps = p.steps.map((s, i) => `<li><span class="n${numbered.has(i + 1) ? '' : ' off'}">${i + 1}</span><span>${inline(s)}</span></li>`).join('');
    return `<section class="sheet" id="${p.id}"><div class="step-page"><div class="words"><h2>${inline(p.title)}</h2>${p.where ? `<p class="where">${road(p.where)}</p>` : ''}${p.lead ? `<p class="lead">${inline(p.lead)}</p>` : ''}${steps ? `<ol class="steps">${steps}</ol>` : ''}${p.notes.map((n) => `<p class="note">${inline(n)}</p>`).join('')}</div><div class="view">${view(p, own)}</div></div>${foot}</section>`;
  };
  const cover = frames.get('cover')?.[0];
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(titled(g.title))}</title><style>${fonts()}${STYLE}</style></head><body>
<section class="sheet cover">${MARK}${cover ? shot({ ...cover, marks: [] }, 1180) : ''}<div class="name"><h1>${inline(g.title)}</h1><p>${inline(g.about)}</p><small>${esc(words.version)} ${VERSION_NOW}</small></div></section>
<section class="sheet" id="contents"><div class="contents"><h2>${esc(words.contents)}</h2><div class="list">${g.chapters.map((c) => `<section><h3>${esc(c.name)}</h3><ul>${g.pages.filter((p) => p.chapter === c.name).map((p) => `<li><a href="#${p.id}">${inline(p.title)}<span>${at(p.id)}</span></a></li>`).join('')}</ul></section>`).join('')}</div></div></section>
${g.pages.map(page).join('\n')}
</body></html>`;
}
