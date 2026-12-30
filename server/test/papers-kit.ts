// Для тестов документов: заказ с позициями, шаблон счёта и чтение текста из готового PDF.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { emptyPaper, emptyRows, type PaperBlock, type PaperDef, type PaperMade } from '@crm/shared/papers';
import { makeBase, ok, type Client, type TestApp } from './bricks-kit.ts';
import { filesDir } from '../src/modules/bases/files.ts';
import { zip } from '../src/modules/papers/zip.ts';

export { drain, runTicks } from '../src/core/events.ts';
export { papersIdle } from '../src/modules/papers/queue.ts';
export * from './bricks-kit.ts';

/** Текст страниц готового PDF. Знаки читаются через таблицу ToUnicode, как это делает поиск и копирование в любой программе. */
export function pdfPages(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');
  const objects = new Map<string, { head: string; body: Buffer | null }>();
  for (const m of raw.matchAll(/(\d+) 0 obj\r?\n/g)) {
    const from = m.index + m[0].length;
    const stream = raw.indexOf('stream\n', from);
    const end = raw.indexOf('endobj', from);
    const length = /\/Length (\d+)/.exec(raw.slice(from, stream < 0 ? end : Math.min(stream, end)))?.[1];
    const has = stream >= 0 && stream < end && length;
    objects.set(m[1], { head: raw.slice(from, has ? stream : end), body: has ? pdf.subarray(stream + 7, stream + 7 + Number(length)) : null });
  }
  const at = (ref: string | undefined) => (ref ? objects.get(ref) : undefined);
  const text = (ref: string | undefined): string => {
    const o = at(ref);
    return o?.body ? (/FlateDecode/.test(o.head) ? inflateSync(o.body) : o.body).toString('latin1') : '';
  };
  const letters = (font: string | undefined): Map<string, string> => {
    const out = new Map<string, string>();
    const map = text(/\/ToUnicode (\d+) 0 R/.exec(at(font)?.head ?? '')?.[1]);
    for (const [, start, list] of map.matchAll(/<([0-9a-f]+)>\s*<[0-9a-f]+>\s*\[([^\]]*)\]/gi)) {
      [...list.matchAll(/<([0-9a-f ]+)>/gi)].forEach(([, hex], i) => out.set((parseInt(start, 16) + i).toString(16).padStart(4, '0'), Buffer.from(hex.replaceAll(' ', ''), 'hex').swap16().toString('utf16le')));
    }
    return out;
  };
  const fonts = new Map<string, Map<string, string>>();
  return [...objects.values()].filter((o) => /\/Type \/Page\b(?!s)/.test(o.head)).map((page) => {
    const resources = at(/\/Resources (\d+) 0 R/.exec(page.head)?.[1])?.head ?? page.head;
    const own = new Map([...(/\/Font <<([\s\S]*?)>>/.exec(resources)?.[1] ?? '').matchAll(/\/(\w+) (\d+) 0 R/g)].map((m) => [m[1], m[2]]));
    let font = new Map<string, string>();
    let out = '';
    for (const m of text(/\/Contents (\d+) 0 R/.exec(page.head)?.[1]).matchAll(/\/(\w+) [\d.]+ Tf|\[([^\]]*)\] TJ/g)) {
      if (m[1]) {
        const id = own.get(m[1])!;
        if (!fonts.has(id)) fonts.set(id, letters(id));
        font = fonts.get(id)!;
      } else out += `${[...m[2].matchAll(/<([0-9a-f]+)>/gi)].map(([, hex]) => (hex.toLowerCase().match(/.{4}/g) ?? []).map((c) => font.get(c) ?? '?').join('')).join('')} `;
    }
    return out.replace(/[\s\u00a0]+/g, ' ').trim();
  });
}
export const pdfText = (pdf: Buffer): string => pdfPages(pdf).join('\n');

export async function fileOf(t: TestApp, id: string | null): Promise<Buffer> {
  const [f] = await t.sql<{ path: string }[]>`select path from files where id = ${id}`;
  return readFile(resolve(filesDir(), f.path));
}
export const pathOf = async (t: TestApp, id: string | null): Promise<string> => resolve(filesDir(), (await t.sql<{ path: string }[]>`select path from files where id = ${id}`)[0].path);
/** Загружает файл обычным запросом, как с экрана. */
export async function upload(t: TestApp, u: Client, name: string, data: Buffer, mime = 'application/octet-stream'): Promise<string> {
  const mark = 'crm-test-part';
  const r = await t.app.inject({
    method: 'POST', url: '/api/files', headers: { cookie: u.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${mark}` },
    payload: Buffer.concat([Buffer.from(`--${mark}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: ${mime}\r\n\r\n`), data, Buffer.from(`\r\n--${mark}--\r\n`)]),
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
export const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
export const wordRow = (...cells: string[]) => `<w:tr>${cells.map((c) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${para(c)}</w:tc>`).join('')}</w:tr>`;
export const wordTable = (...rows: string[]) => `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
/** Самый маленький настоящий .docx. more: ещё файлы архива, rels: ещё связи документа. */
export function docx(body: string, o: { more?: Record<string, string>; rels?: string } = {}): Buffer {
  const files: Record<string, string> = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${o.rels ?? ''}</Relationships>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
    ...o.more,
  };
  return zip(new Map(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)])));
}

export type Shop = Awaited<ReturnType<typeof shop>>;
/** Клиент, заказ и его позиции: на них проверяются связи, таблицы и суммы. */
export async function shop(t: TestApp) {
  const clients = await makeBase(t, { Имя: { type: 'text' }, ИНН: { type: 'text' }, Почта: { type: 'email', mask: 2 }, Телефон: { type: 'phone' } });
  const orders = await makeBase(t, { Номер: { type: 'text' }, Клиент: { type: 'link', linkBaseId: clients.id }, Дата: { type: 'date' }, Файлы: { type: 'file' } });
  const items = await makeBase(t, { Товар: { type: 'text' }, Заказ: { type: 'link', linkBaseId: orders.id }, 'Кол-во': { type: 'number' }, Валюта: { type: 'currency' }, Сумма: { type: 'money', currencyField: 'Валюта' } });
  await ok(t.admin.patch(`/bases/${clients.id}`, { titleField: clients.f.Имя }));
  const client = await clients.add({ Имя: 'ИП Әлібек Қасымов', ИНН: '770012345678', Почта: 'client@example.com', Телефон: '+12015551234' });
  const order = await orders.add({ Номер: 'Заказ 1', Клиент: [client], Дата: '2026-03-05' });
  const rows = { ...emptyRows('t1'), baseId: items.id, via: items.f.Заказ };
  const invoice = (o: Partial<PaperDef> = {}, blocks?: PaperBlock[]): PaperDef => ({
    ...emptyPaper({ kind: 'base', baseId: orders.id }), title: 'Счёт № {{doc.no}}', formats: ['pdf'], footer: { text: 'Страница {{page.no}} из {{page.count}}', align: 'center' },
    blocks: blocks ?? [
      { id: 'h', kind: 'heading', text: 'Счёт № {{doc.no}} от {{doc.date|long}}', size: 'big', align: 'left' },
      { id: 's', kind: 'sides', left: { title: 'Поставщик', fields: [{ ref: 'our.name' }] }, right: { title: 'Покупатель', fields: [{ ref: `row.${orders.f.Клиент}`, label: '' }, { ref: `row.${orders.f.Клиент}.${clients.f.ИНН}` }] } },
      {
        id: 't1', kind: 'table', rows, numbers: true, total: 'Итого',
        columns: [{ id: 'a', title: 'Товар', text: `{{item.${items.f.Товар}}}`, align: 'left', width: 0 }, { id: 'b', title: 'Кол-во', text: `{{item.${items.f['Кол-во']}}}`, align: 'right', width: 0 }, { id: 'c', title: 'Стоимость', text: `{{item.${items.f.Сумма}}}`, align: 'right', width: 0, sum: true }],
      },
      { id: 'p', kind: 'text', text: `К оплате: **{{table.t1.${items.f.Сумма}|words}}**`, align: 'left', size: 0 },
    ],
    ...o,
  });
  return {
    clients, orders, items, client, order, rows, invoice,
    item: (name: string, n: number, sum: number, currency = 'KZT', orderId = order) => items.add({ Товар: name, Заказ: [orderId], 'Кол-во': n, Валюта: currency, Сумма: sum }),
  };
}
export const savePaper = async (t: TestApp, def: PaperDef, name = 'Счёт'): Promise<string> => (await ok(t.admin.post('/papers', { name, def }))).id;
export const makeDoc = (u: Client, body: object): Promise<PaperMade> => ok(u.post('/documents', body));
