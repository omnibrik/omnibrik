// Свой файл Word: метки, повтор строк и то, чего в чужом файле быть не должно.
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { after, before, test } from 'node:test';
import { emptyPaper, type PaperDef, type PaperItem, type WordCheck } from '@crm/shared/papers';
import { findOffice } from '../src/modules/papers/office.ts';
import { unzip } from '../src/modules/papers/zip.ts';
import { all, makeKey } from './api-kit.ts';
import { docx, fileOf, makeDoc, ok, para, savePaper, shop, testApp, upload, wordRow, wordTable, type Shop, type TestApp } from './papers-kit.ts';

let t: TestApp;
let s: Shop;
before(async () => {
  t = await testApp();
  s = await shop(t);
  await ok(t.admin.patch(`/bases/${s.items.id}`, { name: 'Позиции' }));
  await s.item('Стол & <стул>', 2, 1_250_050);
  await s.item('</w:t></w:r></w:p><w:p><w:r><w:t>взлом', 1, 100);
  await s.item('{{constructor}} {{Номер}}', 1, 100);
});
after(() => t.close());

const def = (): PaperDef => ({ ...emptyPaper({ kind: 'base', baseId: s.orders.id }), title: 'Договор {{doc.no}}', formats: ['word'] });
const send = async (file: Buffer) => t.admin.post<WordCheck>('/papers/word', { file: await upload(t, t.admin, 'договор.docx', file), def: def() });
const xmlOf = (file: Buffer): string => unzip(file).get('word/document.xml')!.toString('utf8');
/** Видимый текст по абзацам: так его увидит человек в Word. */
const lines = (file: Buffer): string[] => [...xmlOf(file).matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((m) => [...m[1].matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((x) => x[1]).join('').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('\u00a0', ' '));

test('метки находятся, на опечатку система отвечает похожим полем, строки таблицы повторяются, а разметка в значении остаётся текстом', async () => {
  const wrong = await ok(send(docx(para('Счёт {{Номер документа}} для {{Клиент: Инн}} {{Клеент}} {{constructor}} {{#Позиция}}{{/Позиция}}'))));
  assert.deepEqual(wrong.word.tags.map((x) => x.name), ['Номер документа']);
  const text = wrong.problems.map((p) => p.text).join('\n');
  assert.match(text, /Нет поля «Клиент: Инн», похоже на «Клиент: ИНН»/);
  assert.match(text, /Нет поля «Клеент», похоже на «Клиент»/);
  assert.match(text, /Нет таблицы «Позиция», похоже на «Позиции»/);
  assert.match(text, /Нет поля «constructor»/);

  const body = para('Счёт {{Номер документа}} для {{ Клиент }}, ИНН {{Клиент: ИНН}}')
    + wordTable(wordRow('Товар', 'Кол-во', 'Сумма'), wordRow('{{#Позиции}}{{Номер по порядку}}. {{Товар}}', '{{Кол-во}}', '{{Сумма}}{{/Позиции}}'))
    + para('Всего {{Позиции: Сумма, итого}} ({{Позиции: Сумма, итого (прописью)}})');
  const found = await ok(send(docx(body)));
  assert.deepEqual(found.problems, []);
  const paperId = await savePaper(t, { ...def(), word: found.word }, 'Договор');
  const d = await makeDoc(t.admin, { paperId, rowId: s.order });
  assert.equal(d.status, 'ready', d.error ?? '');
  const file = await fileOf(t, d.word);
  const seen = lines(file);
  assert.deepEqual(seen, [
    `Счёт ${d.number} для ИП Әлібек Қасымов, ИНН 770012345678`, 'Товар', 'Кол-во', 'Сумма', '1. Стол & <стул>', '2', '12 500,50 ₸', '2. </w:t></w:r></w:p><w:p><w:r><w:t>взлом', '1', '1,00 ₸', '3. {{constructor}} {{Номер}}', '1', '1,00 ₸', 'Всего 12 502,50 ₸ (Двенадцать тысяч пятьсот два тенге 50 тиын)',
  ]);
});

test('шаблон с непонятной меткой не сохраняется, а переименованное поле остаётся на своём месте', async () => {
  const bad = await ok(send(docx(para('{{Клеент}}'))));
  const refused = await t.admin.post('/papers', { name: 'С ошибкой', def: { ...def(), word: bad.word } });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(refused.body), /похоже на «Клиент»/);

  const paperId = await savePaper(t, { ...def(), word: (await ok(send(docx(para('{{Номер}} {{Клиент: ИНН}}'))))).word }, 'Справка');
  const key = await makeKey(t, t.admin, { scopes: all('write', 'system', 'bases', 'processes', 'files') });
  const put = async (text: string) => key.ok('documents.word', { template: paperId, file: await upload(t, t.admin, 'справка.docx', docx(para(text))) });
  assert.deepEqual(await put('{{Клеент}}'), { saved: false, tags: [], problems: ['Нет поля «Клеент», похоже на «Клиент»'] });
  assert.deepEqual(await put('Справка {{Номер}} {{Клиент: ИНН}}'), { saved: true, tags: ['Номер', 'Клиент: ИНН'], problems: [] });

  await ok(t.admin.patch(`/fields/${s.clients.f.ИНН}`, { name: 'БИН' }));
  const saved = await ok<PaperItem>(t.admin.get(`/papers/${paperId}`));
  const again = await ok(t.admin.post<WordCheck>('/papers/word', { file: saved.def.word!.file, def: saved.def }));
  assert.deepEqual(again.problems, []);
  const d = await makeDoc(t.admin, { paperId, rowId: s.order });
  assert.ok(lines(await fileOf(t, d.word))[0].endsWith('770012345678'));
  await ok(t.admin.patch(`/fields/${s.clients.f.ИНН}`, { name: 'ИНН' }));
});

/** Архив, в котором один файл распаковывается в гигабайт нулей. Размер в заголовке занижен, как делают настоящие бомбы. */
function bomb(): Buffer {
  const packed = deflateRawSync(Buffer.alloc(200 * 1024 * 1024), { level: 9 });
  const clean = docx(para('x'), { more: { 'word/media/a.xml': 'x' } });
  const name = Buffer.from('word/media/a.xml');
  const local = clean.indexOf(name) - 30;
  const central = clean.lastIndexOf(name) - 46;
  const size = clean.readUInt32LE(central + 20);
  const out = Buffer.concat([clean.subarray(0, local + 30 + name.length), packed, clean.subarray(local + 30 + name.length + size)]);
  const grown = packed.length - size;
  const at = central + (central > local ? grown : 0);
  out.writeUInt32LE(packed.length, at + 20);
  const end = out.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  out.writeUInt32LE(out.readUInt32LE(end + 16) + grown, end + 16);
  // Файлы после бомбы сдвинулись.
  for (let p = out.readUInt32LE(end + 16), n = out.readUInt16LE(end + 10); n > 0; n--) {
    if (out.readUInt32LE(p + 42) > local) out.writeUInt32LE(out.readUInt32LE(p + 42) + grown, p + 42);
    p += 46 + out.readUInt16LE(p + 28) + out.readUInt16LE(p + 30) + out.readUInt16LE(p + 32);
  }
  return out;
}

test('опасный файл отклоняется с понятной причиной: бомба, макросы, ссылки наружу, поля с чужими файлами, сущности XML', async () => {
  const rel = (type: string, target: string) => `<Relationship Id="rX" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}" TargetMode="External"/>`;
  const field = (...parts: string[]) => `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>${parts.map((x) => `<w:r><w:instrText>${x}</w:instrText></w:r>`).join('')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  const cases: [string, Buffer, RegExp][] = [
    ['бомба', bomb(), /слишком большой после распаковки/], ['не архив', Buffer.from('просто текст'), /не открылся/], ['макросы', docx(para('x'), { more: { 'word/vbaProject.bin': 'x' } }), /макросы/],
    ['картинка из сети', docx(para('x'), { rels: rel('image', 'http://127.0.0.1:1/a.png') }), /лежит в интернете/], ['чужой файл сервера', docx(field('INCLU', 'DETEXT "/etc/passwd"')), /вставляет другие файлы/],
    ['поле в виде атрибута', docx('<w:p><w:fldSimple w:instr="DDE&#65;UTO cmd"/></w:p>'), /вставляет другие файлы/], ['сущности', docx('', { more: { 'word/styles.xml': '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>' } }), /записан необычно/],
    ['выход из папки', docx(para('x'), { more: { '../../evil.xml': 'x' } }), /не открылся/], ['метка без конца', docx(para('{{Номер')), /не закрыта/],
  ];
  for (const [name, file, why] of cases) {
    const r = await send(file);
    assert.equal(r.status, 400, name);
    assert.match((r.body as unknown as { error: { message: string } }).error.message, why, name);
  }
  // Ссылка на сайт и адрес корпоративного шаблона не опасны: первая остаётся, второй убирается.
  const fine = await ok(send(docx(para('{{Клиент}}'), { rels: rel('hyperlink', 'https://example.com') + rel('attachedTemplate', 'file:///X:/office.dotx') })));
  const kept = unzip(await fileOf(t, fine.word.file)).get('word/_rels/document.xml.rels')!.toString();
  assert.ok(kept.includes('example.com') && !kept.includes('office.dotx'));
  // Чужой загруженный файл по угаданному id в свой шаблон не взять.
  const other = await t.user({ roles: ['junior'] });
  const foreign = await upload(t, other, 'чужой.docx', docx(para('x')));
  assert.equal((await t.admin.post('/papers/word', { file: foreign, def: def() })).status, 400);
});

test('PDF из своего файла Word есть только вместе с LibreOffice, иначе об этом сказано прямо', async (c) => {
  const found = await ok(send(docx(para('Договор {{Номер документа}} и {{Клиент}}'))));
  const paper: PaperDef = { ...def(), formats: ['pdf', 'word'], word: found.word };
  const paperId = await savePaper(t, paper, 'С PDF');
  const { papers } = await ok(t.admin.get(`/papers/for?rowId=${s.order}`));
  const formats = papers.find((p: { id: string }) => p.id === paperId).formats;
  if (!(await findOffice())) {
    assert.deepEqual(formats, ['word']);
    assert.match((await t.admin.post('/papers', { name: 'Только PDF', def: { ...paper, formats: ['pdf'] } })).body.error.message, /LibreOffice/);
    return c.diagnostic('LibreOffice нет, проверен отказ');
  }
  assert.deepEqual(formats, ['pdf', 'word']);
  const d = await makeDoc(t.admin, { paperId, rowId: s.order });
  assert.equal(d.status, 'ready', d.error ?? '');
  assert.ok((await fileOf(t, d.pdf)).subarray(0, 5).equals(Buffer.from('%PDF-')));
});
