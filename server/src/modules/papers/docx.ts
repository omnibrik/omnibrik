// Готовый файл Word: проверка, поиск меток {{…}} и их заполнение. Файл прислал человек, поэтому внутри может быть что угодно.
import { LoopPlugin, MissingCloseDelimiterError, MissingStartDelimiterError, TagDisposition, TemplateHandler, TextPlugin, UnclosedTagError, UnopenedTagError, type Tag, type TemplateContent, type TemplateData } from 'easy-template-x';
import { tr } from '@crm/shared/i18n';
import { PaperError, type Tags, type WordData } from './sheet.ts';
import { unzip, zip, ZipError } from './zip.ts';

const MAX_XML = 15 * 1024 * 1024;
const own = <T>(o: Record<string, T> | undefined, key: string): T | undefined => (o && Object.hasOwn(o, key) ? o[key] : undefined);
const isXml = (name: string) => /\.(xml|rels)$/i.test(name);
const entities = (s: string) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, n: string) => String.fromCodePoint(Math.min(parseInt(n, hex ? 16 : 10) || 32, 0x10ffff))).replaceAll('&quot;', '"').replaceAll('&amp;', '&');

/** Оставляет только то, что не запустит код и не полезет в сеть или в файлы сервера. */
export function cleanDocx(file: Buffer): Buffer {
  let files: Map<string, Buffer>;
  try {
    files = unzip(file);
  } catch (e) {
    if (e instanceof ZipError) throw new PaperError(tr('Файл Word не открылся: {why}. Сохраните его заново в формате .docx', { why: tr(e.message) }));
    throw e;
  }
  if (!files.has('[Content_Types].xml') || !files.has('word/document.xml')) throw new PaperError(tr('Это не документ Word. Нужен файл .docx: в Word выберите «Сохранить как», «Документ Word»'));
  for (const [name, data] of files) {
    if (/vbaProject|vbaData|\/activeX\/|\/embeddings\/oleObject/i.test(name)) throw new PaperError(tr('В файле есть макросы или встроенные программы. Сохраните его как обычный документ .docx без них'));
    if (!isXml(name)) continue;
    if (data.length > MAX_XML) throw new PaperError(tr('Файл Word слишком большой'));
    // Все части документа Word пишет в UTF-8. Другая кодировка спрятала бы содержимое от проверок ниже.
    if (data.includes(0) || (data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0xff && data[1] === 0xfe)) throw new PaperError(tr('Файл Word записан необычно. Откройте его в Word и сохраните заново'));
    let xml = data.toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || /encoding\s*=\s*["'](?!utf-8)/i.test(xml.slice(0, 200))) throw new PaperError(tr('Файл Word записан необычно. Откройте его в Word и сохраните заново'));
    if (name.endsWith('.rels')) {
      const clean = xml.replace(/<Relationship\b[^>]*?(\/>|>\s*<\/Relationship>)/g, (rel) => {
        if (/Type\s*=\s*["'][^"']*\/(aFChunk|subDocument|oleObject|control)["']/i.test(rel)) throw new PaperError(tr('В файл Word вставлен другой документ. Скопируйте его текст в этот файл'));
        if (!/TargetMode\s*=\s*["']External/i.test(rel) || /Type\s*=\s*["'][^"']*\/hyperlink["']/i.test(rel)) return rel;
        // Адрес корпоративного шаблона Word пишет сам, для документа он не нужен.
        if (/Type\s*=\s*["'][^"']*\/attachedTemplate["']/i.test(rel)) return '';
        throw new PaperError(tr('Картинка или часть файла Word лежит в интернете или в чужой папке. Вставьте её в сам документ'));
      });
      if (clean !== xml) files.set(name, Buffer.from((xml = clean)));
    }
    if (name === 'word/settings.xml' && xml.includes('attachedTemplate')) files.set(name, Buffer.from(xml.replace(/<w:attachedTemplate\b[^>]*\/>/g, '')));
    // Поле Word умеет вставлять чужие файлы и запускать программы. Его команда бывает разбита на куски, поэтому собираем её целиком.
    const fields = entities([...xml.matchAll(/<w:(?:instrText|delInstrText)\b[^>]*>([^<]*)<|\bw:instr\s*=\s*"([^"]*)"|\bw:instr\s*=\s*'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? m[3]).join(''));
    if (/INCLUDE(TEXT|PICTURE)|DDE(AUTO)?|\bLINK\b|\bIMPORT\b|\bDATABASE\b|MACROBUTTON|\bRD\b|\bEMBED\b/i.test(fields)) throw new PaperError(tr('В файле Word есть поле, которое вставляет другие файлы или запускает программы. Удалите его'));
  }
  return zip(files);
}

function handler(data?: WordData): TemplateHandler {
  return new TemplateHandler({
    // Скобки вида [ ] у библиотеки значат настройку метки и ломали бы названия «Цена [USD]».
    delimiters: { tagStart: '{{', tagEnd: '}}', containerTagOpen: '#', containerTagClose: '/', tagOptionsStart: '⟦', tagOptionsEnd: '⟧' },
    plugins: [new TextPlugin(), new LoopPlugin()], maxXmlDepth: 100, preferParagraphLoops: true,
    // Своё чтение значений: обычное ходит по объекту через точку и достало бы {{constructor}}.
    scopeDataResolver: ({ path, strPath }): TemplateContent | TemplateData[] => {
      const last = path.at(-1);
      const name = strPath.at(-1)!.trim();
      if (typeof last === 'object' && last.disposition === TagDisposition.Open) return (own(data!.loops, name) ?? []) as TemplateData[];
      const row = strPath.length > 2 ? own(data!.loops, strPath[0].trim())?.[Number(strPath[1])] : undefined;
      return own(row, name) ?? own(data!.values, name) ?? '';
    },
  });
}
const short = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}…` : s);
/** Ошибка разметки метки словами. */
function explain(e: unknown): unknown {
  if (e instanceof PaperError) return e;
  if (e instanceof MissingCloseDelimiterError) return new PaperError(tr('Метка не закрыта скобками }}: «{text}»', { text: short(e.openDelimiterText) }));
  if (e instanceof MissingStartDelimiterError) return new PaperError(tr('Скобки }} стоят без открывающих {{: «{text}»', { text: short(e.closeDelimiterText) }));
  if (e instanceof UnclosedTagError) return new PaperError(tr('Повтор «{name}» не закрыт. Добавьте в конце {tag}', { name: e.tagName, tag: `{{/${e.tagName}}}` }));
  if (e instanceof UnopenedTagError) return new PaperError(tr('Повтор «{name}» закрыт, но не открыт', { name: e.tagName }));
  return e;
}

/** Библиотека молчит о метке, которую не закрыли до конца абзаца: в готовом документе так и остались бы скобки. */
function needClosed(file: Buffer): void {
  for (const [name, data] of unzip(file)) {
    if (!/^word\/(document|header\d*|footer\d*)\.xml$/.test(name)) continue;
    for (const p of data.toString('utf8').split('</w:p>')) {
      const text = entities([...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)</g)].map((m) => m[1]).join(''));
      const rest = text.replace(/\{\{[^{}]*\}\}/g, '');
      if (rest.includes('{{')) throw new PaperError(tr('Метка не закрыта скобками }}: «{text}»', { text: short(text) }));
      if (rest.includes('}}')) throw new PaperError(tr('Скобки }} стоят без открывающих {{: «{text}»', { text: short(text) }));
    }
  }
}

export async function findTags(file: Buffer): Promise<Tags> {
  const clean = cleanDocx(file);
  needClosed(clean);
  try {
    const tags = await handler().parseTags(clean);
    return { file: clean, tags: tags.slice(0, 2000).map((t: Tag) => ({ name: t.name.trim(), kind: t.disposition === TagDisposition.Open ? 'open' : t.disposition === TagDisposition.Close ? 'close' : 'value' })) };
  } catch (e) {
    throw explain(e);
  }
}
export async function fillDocx(file: Buffer, data: WordData): Promise<Buffer> {
  try {
    const out = await handler(data).process(cleanDocx(file), {});
    // Ещё раз: значение могло попасть в поле Word или в адрес картинки.
    return cleanDocx(out);
  } catch (e) {
    throw explain(e);
  }
}
