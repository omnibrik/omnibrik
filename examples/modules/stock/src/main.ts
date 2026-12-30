// Склад: события пересчитывают остаток, страница показывает, что заканчивается.
const { goods, moves } = crm.bases;
const G = goods.fields;
const M = moves.fields;

/** Вариант поля «Что» назван ключом из module.json: само слово в каждой компании своё, и его могут поменять. */
type Kind = 'in' | 'out';
const WORDS = {
  ru: {
    in: 'Приход', out: 'Расход', taken: (n: number) => `Списано. Осталось: ${n}`, saved: (n: number) => `Записано. Осталось: ${n}`, more: 'Впишите количество больше нуля', lack: (name: string, n: number) => `Столько нет: «${name}» осталось ${n}`,
    left: 'Осталось', moves: 'Движений', save: 'Записать', kind: 'Что', count: 'Сколько', note: 'Комментарий', at: 'Когда', empty: 'Движений ещё не было',
  },
  en: {
    in: 'Receipt', out: 'Issue', taken: (n: number) => `Issued. Left: ${n}`, saved: (n: number) => `Saved. Left: ${n}`, more: 'Enter a quantity above zero', lack: (name: string, n: number) => `Not enough: “${name}” has ${n} left`,
    left: 'Left', moves: 'Movements', save: 'Save', kind: 'Type', count: 'Quantity', note: 'Comment', at: 'When', empty: 'No movements yet',
  },
};
const words = (lang: string) => (lang === 'ru' ? WORDS.ru : WORDS.en);
/** Человеку отвечаем на его языке, а в базу пишем на языке компании. */
const t = words(crm.lang);
const own = words(crm.companyLang);

interface Row {
  id: string;
  title: string;
  createdAt: string;
  fields: Record<string, any>;
}
type Filter = CrmOperations['rows.find']['input']['filter'];
async function rows(base: string, filter?: Filter): Promise<Row[]> {
  const out: Row[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page: { items: Row[]; next: number | null } = await crm.call('rows.find', { base, filter, keys: 'id', limit: 200, offset });
    out.push(...page.items);
    offset = page.next;
  }
  return out;
}
const movesOf = (kind: Kind, good?: string) => rows(moves.id, [{ field: M.kind, op: 'eq', value: kind }, ...(good ? [{ field: M.good, op: 'has' as const, value: good }] : [])]);
const amount = (m: Row) => Number(m.fields[M.count] ?? 0);
const sum = (list: Row[]) => list.reduce((n, m) => n + amount(m), 0);
const goodOf = (m: Row): string | undefined => m.fields[M.good]?.[0]?.id;

async function count(good: string): Promise<number> {
  const [came, gone] = await Promise.all([movesOf('in', good), movesOf('out', good)]);
  return sum(came) - sum(gone);
}
async function save(good: string, left: number) {
  await crm.call('rows.update', { base: goods.id, items: [{ row: good, fields: { [G.left]: left } }] });
}
/** Движение добавили или поправили: пересчитать его товар. */
export async function recount({ id }: EventInput) {
  const move: Row = await crm.call('rows.get', { row: id, keys: 'id' });
  const good = goodOf(move);
  if (good) await save(good, await count(good));
}
/** Движение удалили, и чей это был товар, уже не узнать. Заодно раз в ночь: вдруг какое-то событие потерялось. */
export async function recountAll() {
  const left = new Map<string, number>();
  const add = (list: Row[], sign: 1 | -1) => {
    for (const m of list) left.set(goodOf(m) ?? '', (left.get(goodOf(m) ?? '') ?? 0) + sign * amount(m));
  };
  add(await movesOf('in'), 1);
  add(await movesOf('out'), -1);
  for (const g of await rows(goods.id)) if (Number(g.fields[G.left] ?? 0) !== (left.get(g.id) ?? 0)) await save(g.id, left.get(g.id) ?? 0);
}

async function write(good: string, kind: Kind, n: number, note = '') {
  if (!Number.isFinite(n) || n <= 0) throw new Error(t.more);
  const g: Row = await crm.call('rows.get', { row: good, keys: 'id' });
  const now = Number(g.fields[G.left] ?? 0);
  if (kind === 'out' && now < n) throw new Error(t.lack(g.title, now));
  await crm.call('rows.create', { base: moves.id, items: [{ fields: { [M.good]: good, [M.kind]: kind, [M.count]: n, [M.note]: note || `${own[kind]}: ${g.title}` } }] });
  // Свои правки модулю событием не приходят, поэтому остаток он меняет сам. По всем движениям, а не «минус один»: рядом могли записать ещё одно.
  const left = await count(good);
  await save(good, left);
  return left;
}
export const takeOne = async ({ id }: ButtonInput): Promise<PageAnswer> => ({ message: t.taken(await write(id!, 'out', 1)) });

// ——— Своя страница: pages/board.html ———

export async function list() {
  const few = Number(crm.settings.few);
  return (await rows(goods.id)).map((g) => {
    const left = Number(g.fields[G.left] ?? 0);
    return { id: g.id, name: g.title, sku: g.fields[G.sku] ?? '', place: g.fields[G.place] ?? '', left, low: left < Number(g.fields[G.min] ?? few) };
  }).sort((a, b) => Number(b.low) - Number(a.low) || a.name.localeCompare(b.name));
}
export async function move({ data }: PageInput) {
  return { left: await write(String(data.good), data.kind === 'in' ? 'in' : 'out', Number(data.count)) };
}

// ——— Панель в карточке товара готовыми блоками ———

export async function history({ id }: PageInput): Promise<PageAnswer> {
  const [good, came, gone] = await Promise.all([crm.call('rows.get', { row: id!, keys: 'id' }) as Promise<Row>, movesOf('in', id!), movesOf('out', id!)]);
  const left = Number(good.fields[G.left] ?? 0);
  const last = [...came.map((m) => ({ m, tone: 'good' as const })), ...gone.map((m) => ({ m, tone: undefined }))].sort((a, b) => b.m.createdAt.localeCompare(a.m.createdAt)).slice(0, 20);
  return {
    blocks: [
      { kind: 'numbers', items: [{ label: t.left, value: left, tone: left < Number(good.fields[G.min] ?? crm.settings.few) ? 'bad' : 'good' }, { label: t.moves, value: came.length + gone.length }] },
      { kind: 'form', button: t.save, run: 'add', values: { kind: 'in' }, fields: [
        { id: 'kind', name: t.kind, type: 'list', required: true, options: [{ id: 'in', label: t.in }, { id: 'out', label: t.out }] }, { id: 'count', name: t.count, type: 'number', required: true }, { id: 'note', name: t.note, type: 'text' },
      ] },
      { kind: 'table', columns: [{ id: 'at', name: t.at, type: 'date' }, { id: 'kind', name: t.kind }, { id: 'count', name: t.count, type: 'number' }, { id: 'note', name: t.note }], empty: t.empty,
        rows: last.map(({ m, tone }) => ({ cells: { at: m.createdAt, kind: m.fields[M.kind], count: amount(m), note: m.fields[M.note] ?? '' }, tone })) },
    ],
  };
}
export async function add({ id, data }: PageInput): Promise<PageAnswer> {
  const left = await write(id!, data.kind === 'in' ? 'in' : 'out', Number(data.count), data.note);
  return { ...(await history({ id } as PageInput)), message: t.saved(left) };
}
