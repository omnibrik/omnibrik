// Создание документа: номер, значения и сборка файлов. Номер и значения берутся в одной транзакции, файлы собираются после неё.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Json } from '@crm/shared/fields';
import { tr, trIn } from '@crm/shared/i18n';
import { numberText, type PaperDef } from '@crm/shared/papers';
import { inLang } from '../../core/lang.ts';
import { bad, missing } from '../../core/errors.ts';
import { freshRows, loadRow } from '../../core/rows.ts';
import { companyOfRequest } from '../../core/companies.ts';
import type { Db, Sql } from '../../db.ts';
import { storeFile } from '../bases/files.ts';
import type { Run } from '../engine/run.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { buildContent } from './content.ts';
import { findOffice, wordToPdf } from './office.ts';
import { loadFile, loadPictures, MAX_WORD } from './pictures.ts';
import { RealReader, type Topic } from './reader.ts';
import { render } from './render.ts';
import type { Content } from './sheet.ts';

export type FileKind = 'pdf' | 'word';
export interface PaperRecord {
  id: string;
  name: string;
  version: number;
  archived: boolean;
  def: PaperDef;
}
export interface DocRecord {
  id: string;
  paper_id: string;
  version: number;
  first_id: string;
  edition: number;
  year: number;
  scope: string;
  no: number | null;
  number: string;
  title: string;
  lang: PaperDef['lang'];
  company_id: string | null;
  request_id: string | null;
  row_id: string | null;
  step_id: string | null;
  visit: number | null;
  item: number | null;
  status: 'making' | 'ready' | 'failed';
  error: string | null;
  content: Content | null;
  formats: FileKind[];
  tries: number;
  pdf_id: string | null;
  word_id: string | null;
  pdf_hash: Buffer | null;
  word_hash: Buffer | null;
  created_by: string | null;
  created_at: Date;
}

export async function loadPaper(db: Db, id: string): Promise<PaperRecord> {
  const [p] = await db<{ id: string; name: string; version: number; archived_at: Date | null; def: PaperDef }[]>`select p.id, p.name, p.version, p.archived_at, v.def from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.id = ${id}`;
  if (!p) throw missing('Такого шаблона документа нет');
  return { id: p.id, name: p.name, version: p.version, archived: !!p.archived_at, def: p.def };
}

/** Строка, о которой документ. Компания берётся из её первого поля «Наша компания». */
export async function rowTopic(db: Db, rowId: string): Promise<Topic> {
  const [row] = await freshRows(db, [await loadRow(db, rowId)]);
  const [f] = await db<{ id: string }[]>`select id from fields where base_id = ${row.baseId} and archived_at is null and config->>'pick' = 'company' order by position, created_at limit 1`;
  const company = f && row.data[f.id];
  return { row, values: null, companyId: typeof company === 'string' ? company : null };
}
export async function requestTopic(run: Run, def: PaperDef): Promise<Topic> {
  // Черта отделяет вид значения, а движок ждёт чистую ссылку.
  await run.values.prepare(JSON.stringify(def).replaceAll('|', ' '));
  return { row: null, values: run.values, companyId: companyOfRequest(run.def, run.data) };
}

export interface NewDocument {
  paper: PaperRecord;
  topic: Topic;
  requestId: string | null;
  rowId: string | null;
  step?: { id: string; visit: number; item: number | null };
  formats: FileKind[];
  userId: string | null;
  /** Новая версия этого документа: номер остаётся прежним. */
  before?: DocRecord;
  /** Собрать заново несостоявшийся документ: и номер, и версия те же. */
  again?: DocRecord;
}

/** Номер следующего документа. Замок на счётчике держится до конца транзакции: отменилась она, отменился и номер, поэтому пропусков нет. */
async function nextNumber(tx: Db, paperId: string, year: number, scope: string): Promise<number> {
  const [c] = await tx<{ last: number }[]>`insert into paper_counters (paper_id, year, scope, last) values (${paperId}, ${year}, ${scope}, 1)
    on conflict (paper_id, year, scope) do update set last = paper_counters.last + 1 returning last`;
  return c.last;
}

export async function filesFor(def: PaperDef, wanted: FileKind[]): Promise<FileKind[]> {
  const list = wanted.filter((f) => def.formats.includes(f));
  // Без LibreOffice из своего файла Word получается только Word.
  const real = def.word && !(await findOffice()) ? list.filter((f) => f !== 'pdf') : list;
  if (real.length) return real;
  throw bad(def.word && wanted.includes('pdf') ? 'На сервере нет LibreOffice, поэтому сделать PDF из своего файла Word нельзя' : 'Этот шаблон не даёт файл такого вида. Выберите другой вид в шаблоне или здесь');
}

/** Записывает документ в очередь на сборку. Файлы появятся после транзакции. */
export async function createDocument(tx: Db, o: NewDocument): Promise<DocRecord> {
  const { def } = o.paper;
  if (o.paper.archived) throw bad('Шаблон документа в архиве. Верните его оттуда или выберите другой');
  if (def.word && !def.word.file) throw bad(tr('В шаблон «{name}» не загружен файл Word. Откройте шаблон и загрузите его', { name: o.paper.name }));
  const old = o.again ?? o.before;
  const { timezone } = await loadWorkdays(tx);
  const date = zoned(new Date(), timezone).date;
  const formats = await filesFor(def, o.formats);
  const companyId = o.topic.companyId ?? (await tx<{ id: string }[]>`select id from companies where main`)[0]?.id ?? null;
  const year = old ? old.year : def.number?.yearly ? Number(date.slice(0, 4)) : 0;
  const scope = old ? old.scope : def.number?.byCompany ? (companyId ?? '') : '';
  const no = old ? old.no : def.number ? await nextNumber(tx, o.paper.id, year, scope) : null;
  const number = old ? old.number : def.number && no ? numberText(def.number, no, date) : '';
  const [author] = o.userId ? await tx<{ name: string }[]>`select name from users where id = ${o.userId}` : [];
  const doc: Record<string, Json> = { 'doc.no': number, 'doc.date': date, 'doc.author': author?.name ?? '' };
  const content = await inLang(def.lang, () => buildContent(def, new RealReader(tx, def, o.topic, doc, timezone)));
  const title = 'sheet' in content ? content.sheet.title : content.word.title;
  if (o.again) {
    const [d] = await tx<DocRecord[]>`update documents set version = ${o.paper.version}, title = ${title}, lang = ${def.lang}, company_id = ${companyId}, status = 'making', error = null, content = ${tx.json(content as never)}, formats = ${formats}, tries = 0, run_at = now()
      where id = ${o.again.id} and status = 'failed' returning *`;
    if (!d) throw bad('Этот документ уже собирается');
    return d;
  }
  const [{ id }] = await tx<{ id: string }[]>`select uuidv7() as id`;
  if (o.before) await tx`select 1 from documents where id = ${o.before.first_id} for update`;
  const [{ edition }] = await tx<{ edition: number }[]>`select coalesce(max(edition), 0) + 1 as edition from documents where first_id = ${o.before?.first_id ?? id}`;
  const [d] = await tx<DocRecord[]>`insert into documents ${tx({
    id, paper_id: o.paper.id, version: o.paper.version, first_id: o.before?.first_id ?? id, edition, year, scope, no, number, title, lang: def.lang, company_id: companyId, request_id: o.requestId, row_id: o.rowId,
    step_id: o.step?.id ?? null, visit: o.step?.visit ?? null, item: o.step?.item ?? null, content: tx.json(content as never), formats, created_by: o.userId,
  })} returning *`;
  // Согласие относится к прежнему файлу. С новой версией его просят заново.
  if (o.before) await tx`update document_consents set state = 'closed', answered_at = now() where state = 'open' and document_id in (select id from documents where first_id = ${o.before.first_id})`;
  return d;
}

export interface Produced {
  pdf?: { id: string; hash: Buffer };
  word?: { id: string; hash: Buffer };
  note: string | null;
}
const MIME = { pdf: 'application/pdf', word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as const;
const EXT = { pdf: 'pdf', word: 'docx' } as const;
export const fileName = (title: string, kind: FileKind): string => `${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 150) || 'document'}.${EXT[kind]}`;

export async function buildFiles(sql: Db, content: Content, formats: FileKind[]): Promise<{ pdf?: Uint8Array; word?: Uint8Array; pages?: number; lost?: string }> {
  if ('sheet' in content) return render({ kind: 'sheet', sheet: content.sheet, pictures: await loadPictures(sql, content.sheet), pdf: formats.includes('pdf'), word: formats.includes('word') });
  const { word } = await render({ kind: 'fill', file: (await loadFile(sql, content.word.file, MAX_WORD)).data, data: content.word });
  return { ...(formats.includes('word') ? { word } : {}), ...(formats.includes('pdf') ? { pdf: await wordToPdf(Buffer.from(word!)) } : {}) };
}
export async function store(sql: Db, data: Uint8Array, name: string, kind: FileKind, userId: string | null): Promise<{ id: string; hash: Buffer }> {
  const file = await storeFile(sql, { name, mime: MIME[kind], body: Readable.from([Buffer.from(data)]) }, userId);
  return { id: file.id, hash: createHash('sha256').update(data).digest() };
}
/** Собирает и сохраняет файлы. created_by у файла пустой: видят его те, кто видит заявку или строку. */
export async function produce(sql: Sql, d: DocRecord): Promise<Produced> {
  if (!d.content) throw new Error('У документа нет содержимого');
  const made = await buildFiles(sql, d.content, d.formats);
  return {
    ...(made.pdf ? { pdf: await store(sql, made.pdf, fileName(d.title, 'pdf'), 'pdf', null) } : {}),
    ...(made.word ? { word: await store(sql, made.word, fileName(d.title, 'word'), 'word', null) } : {}),
    note: made.lost ? trIn(d.lang, 'В PDF не напечатались знаки, которых нет в шрифте: {list}', { list: made.lost }) : null,
  };
}
