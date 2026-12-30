// Документы по шаблону: из чего собирается лист, какие значения в него можно вставить и что проверить перед сохранением.
// Одно и то же описание рисует конструктор, хранит сервер и правит ИИ-агент через документ настройки.
import { everything, isCovered, isGroup, isMasked, kindOf, SYSTEM_FIELDS, type FieldDef, type FieldType, type Filter } from './fields.ts';
import { habits } from './habits.ts';
import { lang, type Lang, LANGS, mark, quoted, tr, under as inLang } from './i18n.ts';
import { textRefs, type ProcessDef } from './process.ts';
import { hushed } from './sight.ts';
import { baseGrant, can, type Access } from './rights.ts';
import { allSteps, startBaseId } from './tree.ts';
import { OUR_NAME, type ValueInfo } from './values.ts';

// ——— Описание шаблона ———

export type Align = 'left' | 'center' | 'right';
export const PAGE_SIZES = { A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] } as const;
export interface PaperPage {
  size: keyof typeof PAGE_SIZES | 'label';
  /** Лист повёрнут набок. */
  wide: boolean;
  /** Только у этикетки, в миллиметрах. */
  width: number;
  height: number;
  /** Поля со всех сторон, в миллиметрах. */
  margin: number;
}
/** Откуда берутся значения: строка базы или заявка процесса. */
export type PaperSource = { kind: 'base'; baseId: string | null } | { kind: 'process'; processId: string | null };

/** Какие связанные строки попадут в таблицу. */
export interface RowsOf {
  id: string;
  /** С чем связаны строки: 'row' это строка документа, иначе ссылка на поле «Связь с базой», например data.order. */
  from: string;
  baseId: string | null;
  /** Поле базы baseId, которое указывает на from. null: строки выбраны в самом поле from. */
  via: string | null;
  filter: Filter;
  /** Поле базы для порядка. Пусто: в том порядке, в котором строки создали. */
  order: string;
  desc: boolean;
}
export interface PaperColumn {
  id: string;
  title: string;
  /** Текст ячейки, работают подстановки {{item.<поле>}} и все остальные значения документа. */
  text: string;
  align: Align;
  /** Доля ширины. 0: по содержимому. */
  width: number;
  /** Сложить столбец в строке «Итого». Нужна ровно одна подстановка числа или суммы. */
  sum?: boolean;
}
/** Реквизиты одной стороны. Пустые значения в документ не попадают. */
export interface PaperSide {
  title: string;
  fields: { ref: string; label?: string }[];
}
interface Common {
  id: string;
}
export type PaperBlock = Common &
  (
    | { kind: 'heading'; text: string; size: 'big' | 'middle'; align: Align }
    /** Работает форматирование: **жирный**, _курсив_, строки с «- » и «1. » списком. */
    | { kind: 'text'; text: string; align: Align | 'justify'; /** Размер букв в пунктах. 0: как во всём документе. */ size: number }
    | { kind: 'table'; rows: RowsOf; numbers: boolean; columns: PaperColumn[]; /** Подпись строки с суммами. */ total: string }
    | { kind: 'sides'; left: PaperSide; right: PaperSide | null }
    /** file: id загруженной картинки или 'logo'. ref: картинка из поля «Файл», важнее чем file. */
    | { kind: 'image'; file: string | null; ref: string | null; width: number; align: Align }
    | { kind: 'code'; type: CodeType; text: string; /** Ширина в миллиметрах. */ size: number; caption: string; align: Align }
    /** Подписи под линиями. */
    | { kind: 'sign'; left: string; right: string }
    | { kind: 'line' }
    | { kind: 'break' }
  );
export type BlockKind = PaperBlock['kind'];
export const CODE_TYPES = { qr: mark('QR-код'), code128: mark('Штрихкод Code 128'), ean13: mark('Штрихкод EAN-13') } as const;
export type CodeType = keyof typeof CODE_TYPES;

export interface PaperNumber {
  /** {year} год, {month} месяц, {no} сам номер. */
  mask: string;
  /** Сколько цифр в номере, недостающие дополняются нулями. */
  digits: number;
  /** Каждый год начинать с единицы. */
  yearly: boolean;
  /** Своя нумерация у каждой нашей компании. */
  byCompany: boolean;
}
/** Готовый файл Word с метками {{Название поля}}. tags: что стоит за каждой меткой. */
export interface PaperWord {
  /** null: файл ещё не загрузили. */
  file: string | null;
  name: string;
  tags: { name: string; ref: string }[];
  /** Повтор строк: {{#Название}} … {{/Название}}. Метки внутри ищутся сначала среди полей строки: item.<поле>. */
  loops: { name: string; rows: RowsOf; tags: { name: string; ref: string }[] }[];
}
export interface PaperDef {
  source: PaperSource;
  page: PaperPage;
  lang: Lang;
  /** Размер букв в пунктах. */
  size: number;
  header: { text: string; align: Align };
  footer: { text: string; align: Align };
  blocks: PaperBlock[];
  number: PaperNumber | null;
  /** Название документа и его файла, работают подстановки. */
  title: string;
  formats: ('pdf' | 'word')[];
  /** Поля со скрытой частью, которые попадут в документ целиком. Остальные выйдут с точками. */
  open: string[];
  /** Лист из готового файла Word. Тогда page, header, footer и blocks не нужны. */
  word: PaperWord | null;
}

export const emptyRows = (id: string): RowsOf => ({ id, from: 'row', baseId: null, via: null, filter: everything, order: '', desc: false });
export const emptyPaper = (source: PaperSource = { kind: 'base', baseId: null }): PaperDef => ({
  source, page: { size: habits().paper, wide: false, width: 58, height: 40, margin: 18 }, lang: lang(), size: 10, header: { text: '', align: 'left' }, footer: { text: '', align: 'center' }, blocks: [],
  number: { mask: '{year}-{no}', digits: 4, yearly: true, byCompany: false }, title: '', formats: ['pdf', 'word'], open: [], word: null,
});
export const BLOCKS: { kind: BlockKind; name: string; hint: string }[] = [
  { kind: 'heading', name: mark('Заголовок⟨в тексте⟩'), hint: mark('Название документа или раздела') },
  { kind: 'text', name: mark('Текст'), hint: mark('Абзацы и списки со значениями из строки и заявки') },
  { kind: 'table', name: mark('Таблица'), hint: mark('Связанные строки: позиции заказа, с итогом') },
  { kind: 'sides', name: mark('Реквизиты сторон'), hint: mark('Наша компания и клиент рядом') },
  { kind: 'image', name: mark('Картинка'), hint: mark('Логотип, печать или фотография из поля') },
  { kind: 'code', name: mark('QR и штрихкод'), hint: mark('Код из любого поля') },
  { kind: 'sign', name: mark('Место подписи'), hint: mark('Линии с подписями под ними') },
  { kind: 'line', name: mark('Линия'), hint: mark('Отделить одну часть от другой') },
  { kind: 'break', name: mark('Новая страница'), hint: mark('Дальше с чистого листа') },
];
export function makeBlock(kind: BlockKind, id: string): PaperBlock {
  switch (kind) {
    case 'heading': return { id, kind, text: '', size: 'big', align: 'left' };
    case 'text': return { id, kind, text: '', align: 'left', size: 0 };
    case 'table': return { id, kind, rows: emptyRows(id), numbers: true, columns: [], total: tr('Итого') };
    case 'sides': return { id, kind, left: { title: '', fields: [] }, right: { title: '', fields: [] } };
    case 'image': return { id, kind, file: 'logo', ref: null, width: 40, align: 'left' };
    case 'code': return { id, kind, type: 'qr', text: '', size: 30, caption: '', align: 'left' };
    case 'sign': return { id, kind, left: '', right: '' };
    case 'line': return { id, kind };
    case 'break': return { id, kind };
  }
}
/** Размер листа в миллиметрах. */
export function pageSize(p: PaperPage): [number, number] {
  const [w, h] = p.size === 'label' ? [p.width, p.height] : PAGE_SIZES[p.size];
  return p.wide && p.size !== 'label' ? [h, w] : [w, h];
}

/** Что о шаблоне знает проверка процесса. problems: что мешает автору процесса им пользоваться. */
export interface PaperInfo {
  name: string;
  def: PaperDef;
  problems?: string[];
}

// ——— Ответы сервера ———

export interface PaperItem {
  id: string;
  name: string;
  about: string;
  icon: string;
  version: number;
  archived: boolean;
  def: PaperDef;
  /** Создано документов. */
  made: number;
  /** Последний выданный номер. */
  last: string | null;
  /** Что сломалось с тех пор, как шаблон сохранили: например, удалили поле. Только в списке. */
  problems?: string[];
}
/** Шаблон, по которому можно сделать документ прямо сейчас. */
export interface PaperChoice {
  id: string;
  name: string;
  about: string;
  icon: string;
  formats: ('pdf' | 'word')[];
}
export type ConsentState = 'open' | 'agreed' | 'refused' | 'closed';
export interface ConsentView {
  id: string;
  state: ConsentState;
  /** Куда приходит код. Середина адреса закрыта точками. */
  contact: string;
  /** Личная ссылка. Только пока ответа нет и только тому, кто может её отправить. */
  link: string | null;
  createdAt: string;
  expiresAt: string;
  openedAt: string | null;
  answeredAt: string | null;
  /** Почему клиент не согласился. */
  note: string;
  ip: string | null;
  /** Лист с отметкой о согласии. */
  sheet: string | null;
}
/** Куда можно прислать ссылку и код. shown: адрес, у скрытого поля с точками. */
export interface ConsentContact {
  id: string;
  name: string;
  shown: string;
}
export interface PaperMade {
  id: string;
  title: string;
  number: string;
  paper: { id: string; name: string; version: number };
  /** Которая это версия документа с тем же номером. */
  edition: number;
  /** Есть более новая версия. */
  old: boolean;
  status: 'making' | 'ready' | 'failed';
  error: string | null;
  createdAt: string;
  by: string | null;
  requestId: string | null;
  /** Документ создал шаг процесса: пересобрать его может только сама заявка. */
  byStep?: boolean;
  rowId: string | null;
  pdf: string | null;
  word: string | null;
  /** SHA-256 файла, по которому проверяют, что его не подменили. */
  print: string | null;
  consents: ConsentView[];
}
/** GET /api/papers/for: документы строки или заявки и то, что с ними можно сделать. */
export interface PapersOf {
  papers: PaperChoice[];
  made: PaperMade[];
  /** Можно ли создавать и просить согласие. */
  can: boolean;
  /** Какой адрес можно вписать руками: код уходит письмом или по SMS. Нет ни ways, ни contacts: просить согласие не через что. */
  ways: ('email' | 'phone')[];
  contacts: ConsentContact[];
}
/** Страница клиента по личной ссылке. */
export interface ConsentPage {
  state: ConsentState;
  /** Срок ответа вышел. */
  late: boolean;
  company: string;
  title: string;
  /** Адрес файла. null: показывать уже нечего. */
  file: string | null;
  /** Отметка о согласии. */
  sheet: string | null;
  print: string;
  contact: string;
  answeredAt: string | null;
  lang: Lang;
}
/** Ответ на загрузку файла Word. */
export interface WordCheck {
  word: PaperWord;
  problems: PaperIssue[];
}

// ——— Значения ———

export interface PaperWorld {
  base: (id: string) => FieldDef[] | undefined;
  baseName: (id: string) => string | undefined;
  /** Поле, которым называют строку: по нему видно, что откроет вставленная связь. */
  titleField?: (id: string) => string | null | undefined;
  /** Все базы: в них ищутся строки, которые ссылаются на строку документа. */
  bases: () => { id: string; name: string }[];
  process: (id: string) => { name: string; def: ProcessDef; values: ValueInfo[] } | undefined;
  our?: FieldDef[];
  /** Кто сохраняет шаблон. */
  access?: Access;
  /** Поля, которые автору не видны, хотя в его правах они не записаны: например, формула по скрытому полю. */
  closed?: (baseId: string) => string[];
}
export type PaperGroup = 'doc' | 'row' | 'data' | 'step' | 'req' | 'our' | 'item' | 'table' | 'page';
export const PAPER_GROUPS: Record<PaperGroup, string> = {
  item: mark('Строка таблицы'), row: mark('Строка'), data: mark('Поля заявки'), doc: mark('Документ'), our: mark('Наша компания'), table: mark('Итоги таблиц'), step: mark('Результаты шагов'), req: mark('Сама заявка'), page: mark('Страницы'),
};
export interface PaperValue {
  /** Ссылка вместе с видом: row.sum|words. */
  ref: string;
  group: PaperGroup;
  /** name: неповторимое название, им же пишут метку в Word. */
  field: FieldDef;
}
export const DOC_VALUES: FieldDef[] = [
  { id: 'doc.no', name: mark('Номер документа'), type: 'text' },
  { id: 'doc.date', name: mark('Дата документа'), type: 'date' },
  { id: 'doc.author', name: mark('Кто создал документ'), type: 'text' },
];
export const PAGE_VALUES: FieldDef[] = [
  { id: 'page.no', name: mark('Номер страницы'), type: 'number' },
  { id: 'page.count', name: mark('Всего страниц'), type: 'number' },
];
const ITEM_NO: FieldDef = { id: '@index', name: mark('Номер по порядку'), type: 'number' };
const COUNT: FieldDef = { id: '@count', name: mark('сколько строк'), type: 'number' };

/** Как показать значение. words: сумма или число прописью, long: дата словами, bare: сумма без знака валюты. */
export type Format = 'words' | 'long' | 'bare';
export const FORMATS: Record<Format, { name: string; types: FieldType[] }> = {
  words: { name: mark('прописью'), types: ['money', 'number'] },
  long: { name: mark('словами'), types: ['date', 'datetime'] },
  bare: { name: mark('без валюты'), types: ['money'] },
};
export const splitRef = (token: string): { ref: string; format: Format | null } => {
  const at = token.lastIndexOf('|');
  const format = at < 0 ? '' : token.slice(at + 1).trim();
  return format in FORMATS ? { ref: token.slice(0, at).trim(), format: format as Format } : { ref: token.trim(), format: null };
};

/** Значение и путь к нему через связанные базы: по пути проверяются права автора. */
export interface Found {
  field: FieldDef;
  path: { baseId: string; fieldId: string }[];
}
const inBase = (world: PaperWorld, baseId: string | null | undefined, id: string): FieldDef | undefined =>
  baseId ? [...(world.base(baseId) ?? []), ...(world.base(baseId) ? SYSTEM_FIELDS : [])].find((f) => f.id === id) : undefined;
function deep(world: PaperWorld, from: Found, rest: string[]): Found | null {
  let at = from;
  for (const id of rest) {
    const baseId = kindOf(at.field) === 'link' ? at.field.linkBaseId : undefined;
    const field = inBase(world, baseId, id);
    if (!field) return null;
    at = { field, path: [...at.path, { baseId: baseId!, fieldId: id }] };
  }
  return at;
}
/** База строки, о которой документ. У процесса это база строки запуска. */
export const rowBase = (source: PaperSource, world: PaperWorld): string | null => {
  if (source.kind === 'base') return source.baseId;
  const p = source.processId ? world.process(source.processId) : undefined;
  return p ? startBaseId(p.def) : null;
};
/** Все таблицы документа: блоки и повторы в файле Word. */
export const tablesOf = (def: PaperDef): RowsOf[] => (def.word ? def.word.loops.map((l) => l.rows) : def.blocks.flatMap((b) => (b.kind === 'table' ? [b.rows] : [])));

export function findValue(def: PaperDef, token: string, world: PaperWorld, item?: RowsOf): Found | null {
  const { ref } = splitRef(token);
  const [root, ...rest] = ref.split('.');
  if (root === 'doc' || root === 'page') {
    const field = [...DOC_VALUES, ...PAGE_VALUES].find((f) => f.id === ref);
    return field ? { field, path: [] } : null;
  }
  if (root === 'our') {
    const field = [OUR_NAME, ...(world.our ?? [])].find((f) => f.id === rest[0]);
    return field ? deep(world, { field, path: [] }, rest.slice(1)) : null;
  }
  if (root === 'item' || root === 'table') {
    const rows = root === 'item' ? item : tablesOf(def).find((t) => t.id === rest[0]);
    const [id, ...more] = root === 'item' ? rest : rest.slice(1);
    if (!rows || !id) return null;
    if (id === (root === 'item' ? ITEM_NO : COUNT).id) return { field: root === 'item' ? ITEM_NO : COUNT, path: [] };
    const field = inBase(world, rows.baseId, id);
    return field ? deep(world, { field, path: [{ baseId: rows.baseId!, fieldId: id }] }, more) : null;
  }
  if (def.source.kind === 'base') {
    const field = root === 'row' && inBase(world, def.source.baseId, rest[0]);
    return field ? deep(world, { field, path: [{ baseId: def.source.baseId!, fieldId: rest[0] }] }, rest.slice(1)) : null;
  }
  const process = def.source.processId ? world.process(def.source.processId) : undefined;
  const values = process?.values;
  const parts = ref.split('.');
  const stepBase = root === 'step' ? allSteps(process?.def.steps ?? []).flatMap((s) => (s.id === rest[0] && 'baseId' in s ? [s.baseId] : []))[0] : undefined;
  // Процесс сам знает поля связанной строки на одну связь вглубь, дальше идём по базам.
  for (let n = parts.length; n > 0; n--) {
    const v = values?.find((x) => x.ref === parts.slice(0, n).join('.'));
    if (!v) continue;
    const near = n > 1 ? values!.find((x) => x.ref === parts.slice(0, n - 1).join('.'))?.field : undefined;
    const startBase = root === 'row' && n === 2 ? rowBase(def.source, world) : stepBase;
    const baseId = near?.type === 'link' ? near.linkBaseId : startBase;
    // Поле самой формы ни в какой базе не лежит, но личным или скрытым быть может.
    return deep(world, { field: v.field, path: [{ baseId: baseId && inBase(world, baseId, parts[n - 1]) ? baseId : '', fieldId: parts[n - 1] }] }, parts.slice(n));
  }
  return null;
}

/** Фигурные скобки и вид после черты в названии сломали бы подстановки. */
const clean = (name: string) => name.replace(/[{}|]/g, '').trim() || tr('Без названия');
/** Внутри названия поле связанной строки пишется через двоеточие: «Клиент: Почта». */
const under = (a: string, b: string) => `${a}: ${b}`;

/** Всё, что можно вставить в документ. table: вставляем внутрь этой таблицы. */
export function paperValues(def: PaperDef, world: PaperWorld, o: { item?: RowsOf; pages?: boolean } = {}): PaperValue[] {
  const out: PaperValue[] = [];
  const names = new Map<string, number>();
  const seen = new Set<string>();
  const add = (group: PaperGroup, ref: string, field: FieldDef, name: string) => {
    if (seen.has(ref) || field.type === 'secret') return;
    seen.add(ref);
    const base = clean(name);
    const n = (names.get(base) ?? 0) + 1;
    names.set(base, n);
    const own = n > 1 ? `${base} (${n})` : base;
    const type = kindOf(field);
    out.push({ ref, group, field: { ...field, id: ref, name: own } });
    if (field.pick || isMasked(field)) return;
    for (const [id, f] of Object.entries(FORMATS) as [Format, (typeof FORMATS)[Format]][]) {
      if (f.types.includes(type)) out.push({ ref: `${ref}|${id}`, group, field: { ...field, id: `${ref}|${id}`, name: `${own} (${tr(f.name)})` } });
    }
  };
  /** left: сколько связей ещё можно пройти вглубь. */
  const walk = (group: PaperGroup, ref: string, field: FieldDef, name: string, left: number) => {
    add(group, ref, field, name);
    if (left > 0 && field.type === 'link' && field.linkBaseId) for (const f of world.base(field.linkBaseId) ?? []) walk(group, `${ref}.${f.id}`, f, under(name, f.name), left - 1);
  };
  if (o.item?.baseId) {
    add('item', `item.${ITEM_NO.id}`, ITEM_NO, tr(ITEM_NO.name));
    for (const f of [...(world.base(o.item.baseId) ?? []), SYSTEM_FIELDS[0]]) walk('item', `item.${f.id}`, f, f.name, 1);
  }
  for (const f of DOC_VALUES) add('doc', f.id, f, tr(f.name));
  if (o.pages) for (const f of PAGE_VALUES) add('page', f.id, f, tr(f.name));
  const { source } = def;
  if (source.kind === 'base' && source.baseId) for (const f of [...(world.base(source.baseId) ?? []), ...SYSTEM_FIELDS]) walk('row', `row.${f.id}`, f, f.name, 2);
  if (source.kind === 'process' && source.processId) {
    for (const v of world.process(source.processId)?.values ?? []) {
      if (v.inside || v.group === 'our' || !['data', 'row', 'step', 'req'].includes(v.group)) continue;
      // Поля связанной строки в списке процесса уже есть, добавляем то, что стоит за ними.
      walk(v.group as PaperGroup, v.ref, v.field, v.field.name, v.group === 'data' || v.group === 'row' ? (v.ref.split('.').length > 2 ? 1 : 0) : 0);
    }
  }
  for (const f of [OUR_NAME, ...(world.our ?? [])]) add('our', `our.${f.id}`, f, under(tr('Наша компания'), f.name));
  for (const t of tablesOf(def)) {
    if (!t.baseId || !world.base(t.baseId)) continue;
    const name = tableName(t, world);
    add('table', `table.${t.id}.${COUNT.id}`, COUNT, under(name, tr(COUNT.name)));
    for (const f of world.base(t.baseId)!) if (['money', 'number'].includes(kindOf(f)) && !isCovered(f)) add('table', `table.${t.id}.${f.id}`, f, tr('{name}, итого', { name: under(name, f.name) }));
  }
  return out;
}

/** Из каких строк можно собрать таблицу. */
export function tableChoices(def: PaperDef, world: PaperWorld): (Pick<RowsOf, 'from' | 'baseId' | 'via'> & { name: string })[] {
  const out: (Pick<RowsOf, 'from' | 'baseId' | 'via'> & { name: string })[] = [];
  const pointing = (from: string, baseId: string | null | undefined, prefix: string) => {
    if (!baseId) return;
    for (const b of world.bases()) {
      const links = (world.base(b.id) ?? []).filter((f) => f.type === 'link' && f.linkBaseId === baseId);
      for (const f of links) out.push({ from, baseId: b.id, via: f.id, name: `${prefix}${b.name}${links.length > 1 ? ` (${f.name})` : ''}` });
    }
  };
  const chosen = (from: string, f: FieldDef, prefix: string) => f.type === 'link' && f.linkBaseId && out.push({ from, baseId: f.linkBaseId, via: null, name: `${prefix}${f.name}` });
  const start = rowBase(def.source, world);
  if (def.source.kind === 'process' && def.source.processId) {
    for (const v of world.process(def.source.processId)?.values ?? []) {
      if (v.inside || v.group !== 'data' || v.field.type !== 'link' || v.ref.split('.').length > 2) continue;
      pointing(v.ref, v.field.linkBaseId, `${v.field.name}: `);
      chosen(v.ref, v.field, '');
    }
  }
  pointing('row', start, '');
  for (const f of (start && world.base(start)) || []) chosen(`row.${f.id}`, f, '');
  // Одинаковые названия путали бы и человека, и метки в Word.
  const names = new Map<string, number>();
  return out.map((x) => {
    const n = (names.get(x.name) ?? 0) + 1;
    names.set(x.name, n);
    return { ...x, name: clean(n > 1 ? `${x.name} (${n})` : x.name) };
  });
}
export function tableName(t: RowsOf, world: PaperWorld): string {
  return (t.baseId && world.baseName(t.baseId)) || tr('Таблица');
}

/** Все подстановки шаблона и место, где каждая стоит. */
export function paperRefs(def: PaperDef): { at: string; token: string; item?: RowsOf }[] {
  const out: { at: string; token: string; item?: RowsOf }[] = [];
  const text = (at: string, t: string, item?: RowsOf) => textRefs(t).forEach((token) => out.push({ at, token, item }));
  text('title', def.title);
  if (def.word) {
    for (const t of def.word.tags) out.push({ at: 'word', token: t.ref });
    for (const l of def.word.loops) for (const t of l.tags) out.push({ at: 'word', token: t.ref, item: l.rows });
    return out;
  }
  text('header', def.header.text);
  text('footer', def.footer.text);
  for (const b of def.blocks) {
    if (b.kind === 'heading' || b.kind === 'text') text(b.id, b.text);
    if (b.kind === 'code') [b.text, b.caption].forEach((t) => text(b.id, t));
    if (b.kind === 'sign') [b.left, b.right].forEach((t) => text(b.id, t));
    if (b.kind === 'sides') for (const s of [b.left, b.right]) {
      text(b.id, s?.title ?? '');
      s?.fields.forEach((f) => out.push({ at: b.id, token: f.ref }));
    }
    if (b.kind === 'image' && b.ref) out.push({ at: b.id, token: b.ref });
    if (b.kind === 'table') b.columns.forEach((c) => text(b.id, c.text, b.rows));
  }
  return out;
}

// ——— Проверка ———

export interface PaperIssue {
  /** id блока, 'source', 'page', 'title', 'number', 'header', 'footer' или 'word'. */
  at: string;
  text: string;
  /** Сохранить можно, но автор должен знать. */
  warn?: true;
}
const inside = (n: number, from: number, to: number) => Number.isFinite(n) && n >= from && n <= to;
/** Базы, из которых шаблон берёт значения, и сами поля. По ним проверяются права автора шаблона и автора процесса. */
export function paperReads(def: PaperDef, world: PaperWorld): { bases: Set<string>; fields: Map<string, { baseId: string; field: FieldDef; at: string; ref: string }> } {
  const bases = new Set<string>();
  const fields = new Map<string, { baseId: string; field: FieldDef; at: string; ref: string }>();
  const own = def.source.kind === 'base' ? def.source.baseId : null;
  const touch = (baseId: string, fieldId: string, at: string, ref: string) => {
    if (baseId !== own) bases.add(baseId);
    const field = inBase(world, baseId, fieldId);
    if (field) fields.set(`${baseId}:${fieldId}`, { baseId, field, at, ref });
  };
  for (const r of paperRefs(def)) {
    const { ref } = splitRef(r.token);
    const found = findValue(def, r.token, world, r.item);
    for (const p of found?.path ?? []) if (p.baseId) touch(p.baseId, p.fieldId, r.at, ref);
    if (found?.path.length === 1 && !found.path[0].baseId) fields.set(`:${ref}`, { baseId: '', field: found.field, at: r.at, ref });
    const to = found && kindOf(found.field) === 'link' ? found.field.linkBaseId : undefined;
    const title = to && world.titleField?.(to);
    if (to && to !== own) bases.add(to);
    if (to && title) touch(to, title, r.at, title);
  }
  const scan = (t: RowsOf, f: Filter, at: string) => {
    for (const x of f.items) {
      if (isGroup(x)) scan(t, x, at);
      else if (t.baseId) touch(t.baseId, x.field, at, x.field);
    }
  };
  for (const t of tablesOf(def)) {
    if (!t.baseId) continue;
    const at = def.word ? 'word' : t.id;
    bases.add(t.baseId);
    for (const id of [t.via, t.order]) if (id) touch(t.baseId, id, at, id);
    scan(t, t.filter, at);
  }
  return { bases, fields };
}

export function paperIssues(def: PaperDef, world: PaperWorld): PaperIssue[] {
  const out: PaperIssue[] = [];
  const add = (at: string, text: string, warn = false) => {
    if (!out.some((i) => i.at === at && i.text === text)) out.push({ at, text, ...(warn ? { warn: true } : {}) });
  };
  const { source, page } = def;
  if (source.kind === 'base' ? !source.baseId : !source.processId) add('source', tr('Выберите, о чём этот документ: о строке базы или о заявке процесса'));
  else if (source.kind === 'base' ? !world.base(source.baseId!) : !world.process(source.processId!)) add('source', source.kind === 'base' ? tr('Базы, о строке которой этот документ, больше нет или она вам не видна') : tr('Процесса, о заявке которого этот документ, больше нет или он вам не виден'));
  if (!def.title.trim()) add('title', tr('Напишите, как назвать документ. Например: Счёт № {{Номер документа}}'));
  if (!def.formats.length) add('title', tr('Выберите хотя бы один вид файла: PDF или Word'));
  if (def.number) {
    if (!def.number.mask.includes('{no}')) add('number', tr('В образце номера нет самого номера: добавьте {no}'));
    if (def.number.yearly && !def.number.mask.includes('{year}')) add('number', tr('Счёт начинается заново каждый год, поэтому без {year} номера будут повторяться'), true);
    if (!inside(def.number.digits, 1, 10)) add('number', tr('Цифр в номере может быть от 1 до 10'));
  }

  for (const r of paperRefs(def)) {
    const { ref, format } = splitRef(r.token);
    if (!ref) {
      add(r.at, tr('Не выбрано, какое значение вставить'));
      continue;
    }
    if (ref.startsWith('page.')) {
      if (r.at !== 'header' && r.at !== 'footer') add(r.at, tr('Номер страницы можно вставить только в верхний или нижний колонтитул'));
      continue;
    }
    const f = findValue(def, r.token, world, r.item)?.field;
    if (!f && !/^(row|data|step|req|our|doc|item|table)\./.test(ref)) {
      // Название набрали руками, и оно ни с чем не совпало.
      const like = closest(r.token, paperValues(def, world, { item: r.item }).map((v) => v.field.name));
      add(r.at, like ? tr('Нет поля «{name}», похоже на «{like}»', { name: r.token, like }) : tr('Нет поля «{name}»', { name: r.token }));
    } else if (!f) add(r.at, ref.startsWith('item.') && !r.item ? tr('Поля строки таблицы можно вставить только в саму таблицу') : tr('Используется поле, которого больше нет или которое вам не видно'));
    else if (f.type === 'secret') add(r.at, tr('Секрет «{name}» в документ вставить нельзя: файл хранится открытым и его можно переслать', { name: f.name }));
    else if (format && !FORMATS[format].types.includes(kindOf(f))) add(r.at, tr('Поле «{name}» нельзя показать как «{format}»', { name: f.name, format: tr(FORMATS[format].name) }));
    if (def.word && f?.type === 'file') add(r.at, tr('Метка «{name}» это файл: в документ попадёт только его название', { name: f.name }), true);
  }

  const rows = (at: string, t: RowsOf) => {
    const fields = t.baseId ? world.base(t.baseId) : undefined;
    if (!t.baseId) return add(at, tr('Не выбрано, какие строки попадут в таблицу'));
    if (!fields) return add(at, tr('Базы со строками таблицы больше нет или она вам не видна'));
    const target = t.from === 'row' ? rowBase(source, world) : (() => {
      const f = findValue(def, t.from, world)?.field;
      return f && kindOf(f) === 'link' ? f.linkBaseId : null;
    })();
    const via = t.via ? fields.find((f) => f.id === t.via) : null;
    if (!target || (t.via ? via?.type !== 'link' || via.linkBaseId !== target : target !== t.baseId || t.from === 'row')) add(at, tr('Строки таблицы больше не связаны с этим документом. Выберите их заново'));
    if (t.order && !inBase(world, t.baseId, t.order)) add(at, tr('Поля, по которому упорядочены строки таблицы, больше нет'));
    const check = (f: Filter) => {
      for (const x of f.items) {
        if (isGroup(x)) check(x);
        else if (!inBase(world, t.baseId, x.field)) add(at, tr('В условии таблицы указано поле, которого больше нет'));
      }
    };
    check(t.filter);
  };

  if (def.word) {
    if (!def.word.file) add('word', tr('Загрузите файл Word с метками'));
    for (const l of def.word.loops) rows('word', l.rows);
  } else {
    const [w, h] = pageSize(page);
    if (page.size === 'label' && (!inside(page.width, 10, 500) || !inside(page.height, 10, 500))) add('page', tr('Стороны этикетки могут быть от 10 до 500 мм'));
    if (!inside(page.margin, 0, 60) || page.margin * 2 > Math.min(w, h) - 5) add('page', tr('Поля слишком большие: на листе не остаётся места'));
    if (!inside(def.size, 5, 24)) add('page', tr('Размер букв может быть от 5 до 24'));
    if (!def.blocks.length) add('page', tr('В документе пока ничего нет. Добавьте первый блок'));
    for (const b of def.blocks) {
      if ((b.kind === 'heading' || b.kind === 'text') && !b.text.trim()) add(b.id, tr('Блок пустой: напишите текст'));
      if (b.kind === 'table') {
        rows(b.id, b.rows);
        if (!b.columns.length) add(b.id, tr('В таблице нет ни одного столбца'));
        for (const c of b.columns) {
          if (!c.sum) continue;
          const tokens = textRefs(c.text);
          const f = tokens.length === 1 && c.text.trim() === `{{${tokens[0]}}}` ? findValue(def, tokens[0], world, b.rows)?.field : undefined;
          if (!f || !['money', 'number'].includes(kindOf(f)) || isCovered(f) || splitRef(tokens[0]).format === 'words') add(b.id, tr('Столбец «{name}» нельзя сложить: в нём должно быть одно числовое поле и ничего больше', { name: c.title || '…' }));
        }
      }
      if (b.kind === 'sides' && !b.left.fields.length && !b.right?.fields.length) add(b.id, tr('Не выбрано ни одного реквизита'));
      if (b.kind === 'image') {
        const f = b.ref ? findValue(def, b.ref, world)?.field : undefined;
        if (f && f.type !== 'file') add(b.id, tr('Картинку можно взять только из поля «Файл»'));
        if (!b.ref && !b.file) add(b.id, tr('Выберите картинку'));
        if (!inside(b.width, 3, 400)) add(b.id, tr('Ширина картинки может быть от 3 до 400 мм'));
      }
      if (b.kind === 'code') {
        if (!b.text.trim()) add(b.id, tr('Не выбрано, что зашифровать в коде'));
        if (b.type === 'ean13' && !textRefs(b.text).length && !isEan(b.text)) add(b.id, tr('В штрихкоде EAN-13 должно быть 12 или 13 цифр, и последняя из 13 проверочная'));
        if (!inside(b.size, 5, 400)) add(b.id, tr('Ширина кода может быть от 5 до 400 мм'));
      }
    }
  }
  if (world.access) out.push(...authorIssues(def, world, world.access));
  return out;
}

/** Шаблон не расширяет права автора: в нём только то, что автор видит сам. */
function authorIssues(def: PaperDef, world: PaperWorld, access: Access): PaperIssue[] {
  const out: PaperIssue[] = [];
  const { bases, fields } = paperReads(def, world);
  const name = (id: string) => world.baseName(id) ?? tr('без названия');
  for (const id of bases) if (baseGrant(access, id).view !== 'all') out.push({ at: 'source', text: tr('Нужно право видеть все строки базы «{base}»: документ берёт значения из неё', { base: name(id) }) });
  for (const { baseId, field: f, at, ref } of fields.values()) {
    if (!baseId) {
      if (f.personal && !can(access, 'personal')) out.push({ at, text: tr('Поле «{name}» с личными данными может вставить в документ тот, кому они открыты', { name: f.name }) });
      else if (f.personal) out.push({ at, warn: true, text: tr('Личные данные «{name}» увидит каждый, кому открыта заявка с этим документом', { name: f.name }) });
      if (hushed(f) && f.type !== 'secret' && !def.open.includes(ref)) out.push({ at, warn: true, text: tr('«{name}» выйдет точками: в заявке это поле видят не все', { name: f.name }) });
      else if (isMasked(f) || (hushed(f) && f.type !== 'secret')) out.push({ at, warn: true, text: def.open.includes(ref) ? tr('«{name}» будет в документе целиком: его увидит каждый, кому открыта заявка', { name: f.name }) : tr('«{name}» выйдет с точками вместо части знаков', { name: f.name }) });
      continue;
    }
    const g = baseGrant(access, baseId);
    const what = { name: f.name, base: name(baseId) };
    if (g.hidden.includes(f.id) || (f.personal && !can(access, 'personal')) || world.closed?.(baseId).includes(f.id)) {
      out.push({ at, text: tr('Вам не видно поле «{name}» базы «{base}», поэтому вставить его в документ нельзя', what) });
      continue;
    }
    if (f.personal) out.push({ at, warn: true, text: tr('Личные данные «{name}» увидит каждый, кому открыта строка или заявка с этим документом', what) });
    if (!isMasked(f)) continue;
    if (!def.open.includes(ref)) out.push({ at, warn: true, text: tr('«{name}» выйдет с точками вместо части знаков', what) });
    else if (g.reveal !== 'all') out.push({ at, text: tr('Показать «{name}» целиком может тот, кому открыто скрытое во всех строках базы «{base}»', what) });
    else out.push({ at, warn: true, text: tr('«{name}» будет в документе целиком: его увидит каждый, кому открыта строка или заявка', what) });
  }
  return out;
}

/** 12 цифр или 13 с верной проверочной. */
export function isEan(text: string): boolean {
  const s = text.replace(/[\s-]/g, '');
  if (!/^\d{12,13}$/.test(s)) return false;
  const sum = [...s.slice(0, 12)].reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0);
  return s.length === 12 || Number(s[12]) === (10 - (sum % 10)) % 10;
}

// ——— Номер ———

/** «{year}-{no}» и 12 → «2026-0012». */
export const numberText = (n: PaperNumber, no: number, date: string): string =>
  n.mask.replace(/\{(year|month|no)\}/g, (_, x: string) => (x === 'year' ? date.slice(0, 4) : x === 'month' ? date.slice(5, 7) : String(no).padStart(n.digits, '0')));

// ——— Метки в файле Word ———

const plain = (s: string) => s.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Самое похожее название: «почта» → «Почта», «Клеент» → «Клиент». */
export function closest(name: string, list: string[]): string | null {
  const want = plain(name);
  if (!want) return null;
  let best: { name: string; n: number } | null = null;
  for (const x of list) {
    const have = plain(x);
    const n = have === want ? 0 : distance(want, have);
    if (!best || n < best.n) best = { name: x, n };
  }
  return best && best.n <= Math.max(1, Math.floor(want.length / 3)) ? best.name : null;
}
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 20) return 99;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Метка из файла. open и close: начало и конец повтора. */
export interface WordTag {
  name: string;
  kind: 'open' | 'close' | 'value';
}
/**
 * Находит, что стоит за каждой меткой. Название должно совпасть точно: иначе в готовом документе молча окажется пустое место.
 * Уже найденное остаётся в силе: поле могли переименовать, а условия и порядок строк автор выбрал сам.
 */
export function matchTags(def: PaperDef, found: WordTag[], world: PaperWorld): { tags: PaperWord['tags']; loops: PaperWord['loops']; problems: PaperIssue[] } {
  const tags: PaperWord['tags'] = [];
  const loops: PaperWord['loops'] = [];
  const problems: PaperIssue[] = [];
  const whole = { ...def, word: { file: null, name: '', tags: [], loops } };
  const add = (text: string) => !problems.some((p) => p.text === text) && problems.push({ at: 'word', text });
  const missing = (name: string, list: string[]) => {
    const like = closest(name, list);
    add(like ? tr('Нет поля «{name}», похоже на «{like}»', { name, like }) : tr('Нет поля «{name}»', { name }));
  };
  const choices = tableChoices(def, world);
  const old = def.word;
  const kept = (list: PaperWord['tags'] | undefined, name: string, item?: RowsOf) => list?.find((t) => t.name === name && findValue(whole, t.ref, world, item));
  // Итоги таблицы можно написать и вне её, поэтому сначала собираются все повторы.
  let open: string | null = null;
  for (const t of found) {
    if (t.kind === 'close') {
      if (open === null) add(tr('Повтор «{name}» закрыт, но не открыт', { name: t.name }));
      open = null;
    }
    if (t.kind !== 'open') continue;
    if (open !== null) add(tr('Повтор «{name}» стоит внутри повтора «{outer}»: так пока нельзя', { name: t.name, outer: open }));
    open = t.name;
    if (loops.some((l) => l.name === t.name)) continue;
    const c = choices.find((x) => x.name === t.name);
    const was = old?.loops.find((l) => l.name === t.name && (c ? l.rows.from === c.from && l.rows.baseId === c.baseId && l.rows.via === c.via : choices.some((x) => x.from === l.rows.from && x.baseId === l.rows.baseId && x.via === l.rows.via)));
    let id = loops.length + 1;
    while ([...loops, ...(old?.loops ?? [])].some((l) => l.rows.id === `t${id}`)) id++;
    if (was) loops.push({ name: t.name, rows: was.rows, tags: [] });
    else if (c) loops.push({ name: t.name, rows: { ...emptyRows(`t${id}`), from: c.from, baseId: c.baseId, via: c.via }, tags: [] });
    else {
      const like = closest(t.name, choices.map((x) => x.name));
      add(like ? tr('Нет таблицы «{name}», похоже на «{like}»', { name: t.name, like }) : tr('Нет таблицы «{name}». Повторять можно: {list}', { name: t.name, list: choices.map((x) => quoted(x.name)).join(', ') || tr('пока нечего') }));
    }
  }
  if (open !== null) add(tr('Повтор «{name}» не закрыт. Добавьте в конце {tag}', { name: open, tag: `{{/${open}}}` }));
  const outer = paperValues(whole, world);
  const outerNames = outer.map((v) => v.field.name);
  let loop: PaperWord['loops'][number] | null = null;
  let skip = false;
  for (const t of found) {
    if (t.kind === 'open') {
      loop = loops.find((l) => l.name === t.name) ?? null;
      // О самой таблице уже сказано, жаловаться ещё и на каждую её метку незачем.
      skip = !loop;
    } else if (t.kind === 'close') [loop, skip] = [null, false];
    else if (!skip) {
      const item = loop?.rows;
      const values = () => (item ? paperValues(whole, world, { item }) : paperValues(whole, world));
      const own = loop ? values() : outer;
      // Файл могли готовить на другом языке: {{Номер документа}} и {{Document number}} это одна метка.
      const v = own.find((x) => x.field.name === t.name) ?? (Object.keys(LANGS) as Lang[]).filter((l) => l !== lang()).map((l) => inLang(l, values).find((x) => x.field.name === t.name)).find(Boolean) ?? kept(loop ? old?.loops.find((l) => l.rows.id === loop!.rows.id)?.tags : old?.tags, t.name, loop?.rows);
      const list = loop ? loop.tags : tags;
      if (!v) missing(t.name, own === outer ? outerNames : own.map((x) => x.field.name));
      else if (!list.some((x) => x.name === t.name)) list.push({ name: t.name, ref: v.ref });
    }
  }
  return { tags, loops, problems };
}

/** Меняет ссылки во всём шаблоне: для переноса в другую систему, где у полей другие id. item: таблица, строка которой имеется в виду. */
export function mapPaper(def: PaperDef, w: { ref: (ref: string, item?: RowsOf) => string; base: (id: string) => string; process: (id: string) => string; field: (baseId: string, id: string) => string; filter: (f: Filter, baseId: string) => Filter; file: (id: string) => string | null }): PaperDef {
  const token = (t: string, item?: RowsOf) => {
    const { ref, format } = splitRef(t);
    return `${ref && w.ref(ref, item)}${format ? `|${format}` : ''}`;
  };
  const text = (t: string, item?: RowsOf) => t.replace(/\{\{([^{}]+)\}\}/g, (_, x: string) => `{{${token(x.trim(), item)}}}`);
  const rows = (t: RowsOf): RowsOf => ({
    ...t, from: t.from === 'row' ? t.from : w.ref(t.from), baseId: t.baseId && w.base(t.baseId), via: t.via && t.baseId && w.field(t.baseId, t.via), order: t.order && t.baseId ? w.field(t.baseId, t.order) : t.order,
    filter: t.baseId ? w.filter(t.filter, t.baseId) : t.filter,
  });
  const side = <T extends PaperSide | null>(s: T): T => s && { ...s, title: text(s.title), fields: s.fields.map((f) => ({ ...f, ref: token(f.ref) })) };
  const block = (b: PaperBlock): PaperBlock => {
    switch (b.kind) {
      case 'heading':
      case 'text': return { ...b, text: text(b.text) };
      case 'table': return { ...b, rows: rows(b.rows), columns: b.columns.map((c) => ({ ...c, text: text(c.text, b.rows) })) };
      case 'sides': return { ...b, left: side(b.left), right: side(b.right) };
      case 'image': return { ...b, file: b.file && b.file !== 'logo' ? w.file(b.file) : b.file, ref: b.ref && token(b.ref) };
      case 'code': return { ...b, text: text(b.text), caption: text(b.caption) };
      case 'sign': return { ...b, left: text(b.left), right: text(b.right) };
      default: return b;
    }
  };
  const { source } = def;
  return {
    ...def, title: text(def.title), header: { ...def.header, text: text(def.header.text) }, footer: { ...def.footer, text: text(def.footer.text) }, blocks: def.blocks.map(block), open: def.open.map((r) => w.ref(r)),
    source: source.kind === 'base' ? { ...source, baseId: source.baseId && w.base(source.baseId) } : { ...source, processId: source.processId && w.process(source.processId) },
    word: def.word && {
      ...def.word, file: def.word.file && w.file(def.word.file), tags: def.word.tags.map((t) => ({ ...t, ref: token(t.ref) })),
      loops: def.word.loops.map((l) => ({ ...l, rows: rows(l.rows), tags: l.tags.map((t) => ({ ...t, ref: token(t.ref, l.rows) })) })),
    },
  };
}
