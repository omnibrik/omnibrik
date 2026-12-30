// Шаблоны документов в документе настройки. Файлы Word и картинки в него не входят: на новой системе их загружают заново.
import { z } from 'zod';
import { HIDDEN, same } from '@crm/shared/config/doc';
import type { FieldDef, Filter } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { emptyPaper, mapPaper, splitRef, tablesOf, type PaperDef, type PaperSide, type RowsOf } from '@crm/shared/papers';
import { emptyDef, type ProcessDef, type TotalStep } from '@crm/shared/process';
import { allSteps, requestFields, startBaseId } from '@crm/shared/tree';
import { companyFields } from '../../core/companies.ts';
import type { Db } from '../../db.ts';
import { collection } from '../config/describe.ts';
import { mapDef, type DefWorld } from '../config/def-map.ts';
import { defWorld } from '../config/parts/processes.ts';
import { registerConfigPart, type ApplyContext } from '../config/registry.ts';
import { rows, shape } from './schema.ts';

const tags = z.array(z.object({ name: z.string().max(400), ref: z.string().max(300) })).max(500);
const paper = z.object({
  name: z.string().trim().min(1).max(120).describe('Название'),
  about: z.string().trim().max(2000).default('').describe('Описание. Когда этим шаблоном пользоваться'),
  icon: z.string().max(40).default('file-text').describe('Значок. Имя из набора lucide'),
  ...shape, page: shape.page.default(() => emptyPaper().page),
  word: z.object({ name: z.string().max(300).describe('Имя файла'), tags: tags.describe('Метки файла'), loops: z.array(z.object({ name: z.string().max(300), rows, tags })).max(50).describe('Повторы строк') }).nullable().default(null)
    .describe('Свой файл Word. Сам файл в документ настройки не входит, его загружают на экране шаблона. Тогда blocks, header и footer не действуют'),
});
type Doc = Omit<z.infer<typeof paper>, keyof PaperDef> & Omit<PaperDef, 'word'> & { word: { name: string; tags: { name: string; ref: string }[]; loops: { name: string; rows: RowsOf; tags: { name: string; ref: string }[] }[] } | null };

/** Переводит ссылки шаблона в адреса и обратно. process: описание процесса на той же стороне, что и w. */
function turn(def: PaperDef, w: DefWorld, process: ProcessDef | undefined): PaperDef {
  const object = (part: string) => (v: string) => (v === HIDDEN ? v : (w.object(part, v) ?? HIDDEN));
  const fields = new Map((process ? requestFields(process) : []).map((f) => [f.id, f]));
  const steps = new Map((process ? allSteps(process.steps) : []).map((s) => [s.id, s]));
  /** Идёт по связям: у каждой следующей базы свои ключи полей. */
  const walk = (base: string | null | undefined, path: string[]): string[] => {
    const out: string[] = [];
    let at = base;
    for (const id of path) {
      const field: FieldDef | undefined = at ? w.base(at)?.find((f) => f.id === id) : undefined;
      out.push(at ? w.field(at, id) : id);
      at = field?.linkBaseId;
    }
    return out;
  };
  const tables = new Map(tablesOf(def).map((t) => [t.id, t]));
  const { source } = def;
  const ref = (r: string, item?: RowsOf): string => {
    const [root, ...rest] = r.split('.');
    if (root === 'item') return ['item', ...walk(item?.baseId, rest)].join('.');
    if (root === 'table') return ['table', rest[0], ...walk(tables.get(rest[0])?.baseId, rest.slice(1))].join('.');
    if (root === 'row') return ['row', ...walk(source.kind === 'base' ? source.baseId : process && startBaseId(process), rest)].join('.');
    if (root === 'data') return ['data', rest[0], ...walk(fields.get(rest[0])?.linkBaseId, rest.slice(1))].join('.');
    if (root === 'step') {
      const s = steps.get(rest[0]);
      return ['step', rest[0], ...walk(s && 'baseId' in s && rest[1] !== 'rowId' ? s.baseId : null, rest.slice(1))].join('.');
    }
    return r;
  };
  /** Условия переводит тот же код, что и у процессов: значения полей и суммы записываются одинаково. */
  const filter = (f: Filter, baseId: string): Filter => {
    const step: TotalStep = { id: 's', kind: 'total', baseId, filter: f, op: 'count', of: null, field: { id: 'f', name: '', type: 'number' } };
    return (mapDef({ ...emptyDef(), steps: [step] }, w).steps[0] as TotalStep).filter;
  };
  return mapPaper(def, { ref, base: object('bases'), process: object('processes'), field: (base, id) => w.field(base, id), filter, file: () => null });
}
const drafts = async (db: Db): Promise<Map<string, ProcessDef>> => new Map((await db<{ id: string; draft: ProcessDef }[]>`select id, draft from processes`).map((p) => [p.id, p.draft]));

/** Файлы, которые уже стоят в этом шаблоне: документ их не знает, но и стирать не должен. */
function keepFiles(def: PaperDef, old: PaperDef | undefined): { def: PaperDef; lost: number } {
  let lost = 0;
  const blocks = def.blocks.map((b) => {
    if (b.kind !== 'image' || b.file === 'logo' || b.ref) return b;
    const was = old?.blocks.find((x) => x.id === b.id);
    const file = was?.kind === 'image' ? was.file : null;
    if (!file) lost++;
    return { ...b, file };
  });
  const file = def.word ? (old?.word?.file ?? null) : null;
  if (def.word && !file) lost++;
  return { def: { ...def, blocks, word: def.word && { ...def.word, file } }, lost };
}
const toDef = ({ name: _n, about: _a, icon: _i, ...def }: Doc): PaperDef => ({ ...def, word: def.word && { file: null, ...def.word } });
const face = (p: Doc) => ({ name: p.name, about: p.about, icon: p.icon });

/** Описание записывается вторым проходом: к этому времени уже есть и базы, и процессы, о заявках которых эти документы. */
async function finish(ctx: ApplyContext<Record<string, Doc>>): Promise<void> {
  const list = ctx.changed.filter((k) => ctx.after[k] && !same(ctx.before[k] && toDef(ctx.before[k]), toDef(ctx.after[k])));
  if (!list.length) return;
  // Описание процесса уже лежит в этой системе, поэтому базы в нём названы не адресами, а своими id.
  const world = await defWorld(ctx.tx, ctx.names, 'system', (ref) => (ref.includes('.') ? ctx.id(ref) : null));
  const processes = await drafts(ctx.tx);
  const our = new Set(['name', ...(await companyFields(ctx.tx)).map((f) => f.id)]);
  for (const key of list) {
    const doc = toDef(ctx.after[key]);
    // Реквизиты каждая компания ведёт свои. Чего здесь нет, то в документе всё равно было бы пустым.
    const missing = new Set<string>();
    const known = (s: PaperSide): PaperSide => ({ ...s, fields: s.fields.filter(({ ref }) => { const [root, id] = splitRef(ref).ref.split('.'); if (root !== 'our' || our.has(id)) return true; missing.add(id); return false; }) });
    doc.blocks = doc.blocks.map((b) => (b.kind === 'sides' ? { ...b, left: known(b.left), right: b.right && known(b.right) } : b));
    if (missing.size) ctx.warn('note', tr('Шаблон «{name}»: таких реквизитов у ваших компаний нет, поэтому в документ они не войдут: {list}', { name: ctx.after[key].name, list: [...missing].join(', ') }), `papers.${key}`);
    const id = ctx.id(`papers.${key}`);
    const [now] = await ctx.tx<{ def: PaperDef }[]>`select v.def from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.id = ${id}`;
    const process = doc.source.kind === 'process' && doc.source.processId ? processes.get(ctx.id(doc.source.processId)) : undefined;
    const { def, lost } = keepFiles(turn(doc, world, process), now?.def);
    if (lost) ctx.warn('note', tr('Шаблон «{name}»: загрузите в него файлы заново. Файл Word и картинки в документ настройки не входят', { name: ctx.after[key].name }), `papers.${key}`);
    await ctx.call('PATCH', `/papers/${id}`, { def });
  }
}

registerConfigPart({
  ...collection<Doc>({
    tables: ['papers', 'paper_versions'], key: 'papers', title: mark('Шаблоны документов'), one: mark('Шаблон'), cap: 'processes', needs: ['bases', 'companyFields'], watch: ['/papers'], whole: ['blocks', 'number', 'page', 'word'], keyTable: 'papers',
    about: mark('Счета, акты, договоры и этикетки. Шаблон сделан о строке базы или о заявке процесса, документ создают кнопкой в карточке или шагом процесса paper. Блоки идут сверху вниз: heading, text, table, sides, image, code, sign, line, break.'),
    item: paper,
    objects: async (db) => (await db`select id, key, name, archived_at from papers order by position, created_at`).map((p) => ({ id: p.id, key: p.key, name: p.name, archived: !!p.archived_at })),
    async read({ db, names }) {
      const list = await db<{ id: string; name: string; about: string; icon: string; def: PaperDef }[]>`select p.id, p.name, p.about, p.icon, v.def from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.archived_at is null`;
      if (!list.length) return new Map();
      const world = await defWorld(db, names, 'doc', () => null);
      const processes = await drafts(db);
      return new Map(list.map((p): [string, Doc] => {
        const { word, ...def } = turn(p.def, world, p.def.source.kind === 'process' && p.def.source.processId ? processes.get(p.def.source.processId) : undefined);
        const blocks = def.blocks.map((b) => (b.kind === 'image' && !b.file && !b.ref ? { ...b, file: HIDDEN } : b));
        return [p.id, { name: p.name, about: p.about, icon: p.icon, ...def, blocks, word: word && { name: word.name, tags: word.tags, loops: word.loops } }];
      }));
    },
    create: async (ctx, p) => (await ctx.call('POST', '/papers', { ...face(p), def: { ...emptyPaper(), blocks: [] }, stub: true })).id,
    update: async (ctx, id, p) => {
      await ctx.call('PATCH', `/papers/${id}`, face(p));
    },
    archive: (ctx, id) => ctx.call('POST', `/papers/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/papers/${id}/restore`);
    },
    order: async (ctx, ids) => {
      await ctx.call('PUT', '/papers/order', { ids });
    },
  }),
  finish,
});
