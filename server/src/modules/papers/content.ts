// Подставляет значения в шаблон: получается лист, в котором уже ничего не нужно искать.
import { kindOf } from '@crm/shared/fields';
import { tr, trIn } from '@crm/shared/i18n';
import { escapeMarks, marksTree } from '@crm/shared/mail';
import { currencyOf } from '@crm/shared/money';
import { pageSize, splitRef, tablesOf, type PaperBlock, type PaperDef, type PaperSide } from '@crm/shared/papers';
import { textRefs } from '@crm/shared/process';
import type { Typed } from '../engine/values.ts';
import { moneyText, type Item, type Reader } from './reader.ts';
import type { Cells, Content, Para, Sheet, SheetBlock, Span } from './sheet.ts';
import { moneyWords, numberWords } from './words.ts';

// Знаки из области для частного использования: в обычном тексте их не бывает, а из значений они убираются.
const [PAGE_NO, PAGE_COUNT, BREAK] = ['\ue000', '\ue001', '\ue002'];
const clean = (s: string) => s.replace(/[\ue000-\ue0ff\u0000-\u0008\u000b-\u001f\u007f]/g, '');

export async function buildContent(def: PaperDef, reader: Reader): Promise<Content> {
  const tables = new Map(tablesOf(def).map((t) => [t.id, t]));
  const open = (ref: string) => def.open.includes(ref);

  /** Итог по каждой валюте отдельно: евро с долларами не складываются. */
  const total = async (tableId: string, ref: string, format: string | null): Promise<string> => {
    const t = tables.get(tableId);
    const items = t ? await reader.rows(t) : [];
    if (ref === '@count') return format === 'words' ? numberWords(items.length, def.lang) : String(items.length);
    const sums = new Map<string | null, number>();
    let money = !!t && (await reader.isMoney(t, ref));
    for (const i of items) {
      const v = await reader.typed(`item.${ref}`, i);
      if (v.field && kindOf(v.field) === 'money') money = true;
      if (typeof v.value !== 'number') continue;
      const code = money ? currencyOf(v.field, v.data) : null;
      sums.set(code, (sums.get(code) ?? 0) + v.value);
    }
    if (!sums.size) sums.set(money ? currencyOf(undefined) : null, 0);
    return [...sums].map(([code, n]) => {
      if (money) return format === 'words' ? moneyWords(n, code, def.lang) : moneyText(n, code, def.lang, format === 'bare');
      // Складываются дроби, поэтому хвост вида 0,30000000000000004 отрезаем.
      const exact = Number(n.toPrecision(12));
      return format === 'words' ? numberWords(exact, def.lang) : reader.show({ value: exact, field: { id: '', name: '', type: 'number' } }, null, false);
    }).join(format === 'words' ? '; ' : ' + ');
  };
  const values = async (tokens: string[], item?: Item): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    const typed: { token: string; t: Typed }[] = [];
    for (const token of new Set(tokens)) {
      const { ref, format } = splitRef(token);
      if (ref === 'page.no' || ref === 'page.count') out.set(token, ref === 'page.no' ? PAGE_NO : PAGE_COUNT);
      else if (ref.startsWith('table.')) out.set(token, await total(ref.split('.')[1], ref.split('.').slice(2).join('.'), format));
      else typed.push({ token, t: await reader.typed(ref, item) });
    }
    await reader.nameAll(typed.map((x) => x.t));
    for (const { token, t } of typed) {
      const { ref, format } = splitRef(token);
      out.set(token, clean(reader.show(t, format, open(ref))));
    }
    return out;
  };
  const put = (text: string, list: Map<string, string>, wrap = (s: string) => s) => text.replace(/\{\{([^{}]+)\}\}/g, (_, x: string) => wrap(list.get(x.trim()) ?? ''));
  const fill = async (text: string, item?: Item): Promise<string> => put(text, await values(textRefs(text), item)).trim();

  const spans = (text: string, look: Omit<Span, 'text'> = {}): Span[] =>
    text.replaceAll(BREAK, '\n').split(/([\ue000\ue001])/).filter(Boolean).map((x) => (x === PAGE_NO ? { text: '', page: 'no', ...look } : x === PAGE_COUNT ? { text: '', page: 'count', ...look } : { text: x, ...look }));
  /** Текст с разметкой. Разметка есть только у автора шаблона: в значениях она остаётся обычными знаками. */
  const marked = async (text: string): Promise<{ paras: Para[]; head: boolean }[]> => {
    const list = await values(textRefs(text));
    const source = put(text, list, (s) => escapeMarks(s).replace(/\r?\n/g, BREAK));
    const out: { paras: Para[]; head: boolean }[] = [];
    for (const b of marksTree(source)) {
      const bullets = b.kind === 'ul' || b.kind === 'ol';
      const paras = b.lines.map((l, i): Para => ({ spans: l.flatMap(({ text: t, ...look }) => spans(t, look)), ...(bullets ? { mark: b.kind === 'ul' ? '•' : `${(b.from ?? 1) + i}.` } : {}) }));
      out.push({ paras: bullets || paras.length < 2 ? paras : [{ spans: paras.flatMap((p, i) => (i ? [{ text: '\n' }, ...p.spans] : p.spans)) }], head: b.kind === 'h' });
    }
    return out;
  };
  const side = async (s: PaperSide) => {
    const lines: { label: string; value: string }[] = [];
    for (const f of s.fields) {
      const { ref, format } = splitRef(f.ref);
      const t = await reader.typed(ref);
      await reader.nameAll([t]);
      const value = clean(reader.show(t, format, open(ref)));
      if (value) lines.push({ label: f.label ?? (ref === 'our.name' ? '' : (t.field?.name ?? '')), value });
    }
    return { title: await fill(s.title), lines };
  };

  const block = async (b: PaperBlock): Promise<SheetBlock[]> => {
    switch (b.kind) {
      case 'heading': return [{ kind: 'text', head: b.size === 'big' ? 1 : 2, align: b.align, size: def.size, paras: [{ spans: [{ text: await fill(b.text) }] }] }];
      case 'text': return (await marked(b.text)).map((x) => ({ kind: 'text', align: b.align, size: b.size || def.size, paras: x.paras, ...(x.head ? { head: 2 as const } : {}) }));
      case 'table': {
        const items = await reader.rows(b.rows);
        const refs = b.columns.map((c) => textRefs(c.text));
        await reader.ahead([...new Set(refs.flat().map((t) => splitRef(t).ref))], items);
        // Названия связанных строк и людей загружаются одним запросом на всю таблицу.
        const all: Typed[] = [];
        for (const i of items) for (const t of new Set(refs.flat())) if (t.startsWith('item.')) all.push(await reader.typed(splitRef(t).ref, i));
        await reader.nameAll(all);
        const rows: string[][] = [];
        for (const i of items) rows.push([...(b.numbers ? [String(i.no)] : []), ...(await Promise.all(b.columns.map((c) => fill(c.text, i))))]);
        const summed = b.columns.some((c) => c.sum);
        const totals: string[] = [];
        for (const c of b.columns) {
          const { ref, format } = splitRef(textRefs(c.text)[0] ?? '');
          totals.push(c.sum ? await total(b.id, ref.replace(/^item\./, ''), format) : '');
        }
        if (summed && b.numbers) totals.unshift('');
        // Подпись «Итого» встаёт в первый свободный столбец с текстом, а не под номер.
        const place = totals.findIndex((t, i) => !t && !(b.numbers && i === 0 && totals.length > 2 && !totals[1]));
        if (summed && place >= 0) totals[place] = b.total;
        return [{
          kind: 'table', rows, total: summed ? totals : null,
          columns: [...(b.numbers ? [{ title: tr('№'), align: 'left' as const, width: Math.min(8, 4 + String(items.length).length) }] : []), ...b.columns.map((c) => ({ title: c.title, align: c.align, width: c.width }))],
        }];
      }
      case 'sides': {
        const sides = [await side(b.left), ...(b.right ? [await side(b.right)] : [])];
        return sides.some((s) => s.title || s.lines.length) ? [{ kind: 'sides', sides }] : [];
      }
      case 'image': {
        if (!b.ref) return b.file ? [{ kind: 'image', file: b.file, width: b.width, align: b.align }] : [];
        const t = await reader.typed(splitRef(b.ref).ref);
        const [id] = Array.isArray(t.value) ? t.value : [];
        if (id && reader.sample) return [{ kind: 'text', align: b.align, size: def.size, paras: [{ spans: [{ text: `[${trIn(def.lang, 'Картинка')}: ${t.field?.name ?? ''}]`, italic: true }] }] }];
        return typeof id === 'string' ? [{ kind: 'image', file: id, width: b.width, align: b.align }] : [];
      }
      case 'code': {
        const text = await fill(b.text);
        return text ? [{ kind: 'code', type: b.type, text, size: b.size, caption: await fill(b.caption), align: b.align }] : [];
      }
      case 'sign': return [{ kind: 'sign', sides: [await fill(b.left), ...(b.right.trim() ? [await fill(b.right)] : [])] }];
      case 'line':
      case 'break': return [{ kind: b.kind }];
    }
  };

  const title = (await fill(def.title)).replace(/\s+/g, ' ').slice(0, 200) || trIn(def.lang, 'Документ');
  if (def.word) {
    const { word } = def;
    const data = async (tags: { name: string; ref: string }[], item?: Item): Promise<Cells> => {
      const list = await values(tags.map((t) => t.ref), item);
      return Object.fromEntries(tags.map((t) => [t.name, list.get(t.ref) ?? '']));
    };
    const loops: Record<string, Cells[]> = {};
    for (const l of word.loops) {
      const items = await reader.rows(l.rows);
      await reader.ahead([...new Set(l.tags.map((t) => splitRef(t.ref).ref))], items);
      const all: Typed[] = [];
      for (const i of items) for (const t of l.tags) if (t.ref.startsWith('item.')) all.push(await reader.typed(splitRef(t.ref).ref, i));
      await reader.nameAll(all);
      loops[l.name] = [];
      for (const i of items) loops[l.name].push(await data(l.tags, i));
    }
    return { word: { file: word.file ?? '', title, values: await data(word.tags), loops } };
  }
  const [width, height] = pageSize(def.page);
  const band = async (x: PaperDef['header']) => ({ paras: (await marked(x.text)).flatMap((p) => p.paras), align: x.align });
  const sheet: Sheet = { title, lang: def.lang, size: def.size, page: { width, height, margin: def.page.margin }, header: await band(def.header), footer: await band(def.footer), blocks: [] };
  for (const b of def.blocks) sheet.blocks.push(...(await block(b)));
  return { sheet };
}
