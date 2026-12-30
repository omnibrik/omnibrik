// Операции с похожими строками: найти, объединить. Вернуть объединение: обычная rows.restore.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { MATCH_TYPES } from '@crm/shared/match';
import { bad } from '../../../core/errors.ts';
import { registerOperation } from '../../../core/operations.ts';
import { findBase, findField, keysInput, limitOutput, named, nextOf, pageOutput, paging } from '../names.ts';
import { baseInput, locateRow, readRow, rowOutput, rowRef, showRows, type RawRow } from './rows.ts';

registerOperation({
  id: 'rows.doubles', title: mark('Найти похожие строки'), about: mark('Группы строк, у которых совпадает телефон, почта, имя или другое поле. Телефон и почта сравниваются без учёта записи, текст без регистра и лишних пробелов. Вызовите перед rows.merge.'), scope: 'bases', kind: 'read',
  input: z.object({
    base: baseInput, by: z.array(z.string().min(1).max(200)).min(1).max(5).describe('По каким полям искать: названия или id. Подойдёт текст, телефон, почта, ссылка, число, дата, список, сотрудник'),
    match: z.enum(['any', 'all']).default('any').describe('any: хватает одного совпавшего поля, all: должны совпасть все'),
    exact: z.boolean().default(false).describe('true: только группы, которые можно объединить без потерь: ни в одном поле значения не расходятся'), keys: keysInput, ...paging(50, 20),
  }),
  example: { base: 'Клиенты', by: ['Телефон'] },
  output: z.object({
    items: z.array(z.object({ rows: z.array(rowOutput).describe('Строки группы, первой стоит самая старая'), exact: z.boolean().describe('Можно объединить без потерь'), more: z.number().describe('Сколько ещё строк в группе не показано') })).describe('Группы похожих строк'), ...pageOutput, limit: limitOutput,
  }),
  run: async (q, ctx) => {
    const s = await findBase(ctx, q.base);
    const by = q.by.map((x) => findField(s.fields, x));
    for (const f of by) if (!MATCH_TYPES.includes(f.type)) throw bad(tr('По полю «{name}» похожие строки не ищутся', { name: f.name }));
    const r = await ctx.call<{ groups: { rows: RawRow[]; exact: boolean; more: number }[]; total: number; labels: Record<string, string>; limit?: { text: string } }>('POST', `/data/bases/${s.base.id}/doubles`, { fields: by.map((f) => f.id), match: q.match, exact: q.exact, limit: q.limit, offset: q.offset });
    const items = [];
    for (const g of r.groups) items.push({ rows: await showRows(ctx, s, g.rows, r.labels, q.keys === 'id'), exact: g.exact, more: g.more });
    return { items, total: r.total, next: nextOf(q.offset, r.groups.length, r.total), limit: r.limit?.text ?? null };
  },
});

registerOperation({
  id: 'rows.merge', title: mark('Объединить две строки'), about: mark('Вторая строка уходит в корзину, а её связи, заявки, выдача, обсуждение, файлы и история переходят к главной. Пустые поля главной дополняются, списки, связи и файлы складываются, при расхождении остаётся значение главной. Вернуть можно, пока строка в корзине (обычно 30 дней, настройка server.keep.trash), операцией rows.restore с id второй строки.'),
  scope: 'bases', kind: 'remove',
  input: z.object({
    row: rowRef.describe('Главная строка: id или номер, тогда нужна база'), other: rowRef.describe('Вторая строка, она уйдёт в корзину'), base: baseInput.optional(),
    take: z.record(z.string().max(200), z.enum(['main', 'other', 'both'])).default({}).describe('У каких полей взять не то, что по умолчанию: { "Телефон": "other" }. main: из главной, other: из второй, both: сложить оба, только для списков, связей и файлов'), keys: keysInput,
  }),
  example: { base: 'Клиенты', row: 12, other: 15, take: { Название: 'other' } }, output: rowOutput, trace: (out) => ({ base: out.base.id, rows: [out.id] }),
  run: async (q, ctx) => {
    const [main, other] = [await locateRow(ctx, q.row, q.base), await locateRow(ctx, q.other, q.base)];
    const s = await findBase(ctx, main.baseId, 'remove');
    await named(s.fields, () => ctx.call('POST', `/rows/${main.id}/merge`, { other: other.id, take: Object.fromEntries(Object.entries(q.take).map(([k, v]) => [findField(s.fields, k).id, v])) }));
    return readRow(ctx, main.id, q.keys === 'id');
  },
});
