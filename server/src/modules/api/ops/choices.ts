// Операции «что можно выбрать»: у поля со связью подходят не все строки, и список зависит от уже заполненных полей.
import { z } from 'zod';
import type { FieldDef } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import type { TaskDetail } from '@crm/shared/runtime';
import { bad } from '../../../core/errors.ts';
import { registerOperation, type OperationContext } from '../../../core/operations.ts';
import type { Picked } from '../../bases/pick.ts';
import { findBase, findField, findProcess, refSchema, toStored, valuesInput } from '../names.ts';
import { baseInput, locateRow, rowRef } from './rows.ts';
import { needTask, processInput } from './work.ts';

const search = z.string().max(200).default('').describe('Поиск по названию строки');
const field = z.string().min(1).max(200).describe('Поле типа link: название или id');
const output = z.object({
  items: z.array(refSchema).describe('Подходящие строки, не больше 30. id или название запишите в поле'),
  why: z.string().nullable().describe('Почему список пуст: например, сначала нужно заполнить другое поле. null: строки есть или по поиску ничего не нашлось'),
});
const linkField = (fields: FieldDef[], wanted: string): FieldDef => {
  const f = findField(fields, wanted);
  if (f.type !== 'link') throw bad(tr('Поле «{name}» не ссылается на базу', { name: f.name }));
  return f;
};
const show = (r: Picked): z.output<typeof output> => ({ items: r.rows.map((x) => ({ id: x.id, name: x.title })), why: r.why ?? null });
const ask = async (ctx: OperationContext, url: string, fields: FieldDef[], q: { field: string; fields: Record<string, unknown>; search: string }, more: { rowId?: string } = {}) => {
  const f = linkField(fields, q.field);
  return show(await ctx.call<Picked>('POST', url, { field: f.id, q: q.search, data: await toStored(ctx, fields, q.fields), ...more }));
};

registerOperation({
  id: 'rows.choices', title: mark('Какие строки можно выбрать в поле базы'), about: mark('Для поля типа link, у которого в bases.get есть choice: подходят не все строки. Список зависит от значений других полей, поэтому пришлите их в fields.'), scope: 'bases', kind: 'read',
  words: mark('что можно выбрать доступные свободные подходящие строки варианты поле связь choices available records link'),
  input: z.object({ base: baseInput, field, row: rowRef.optional().describe('Строка, которую меняете: id или номер. Её остальные значения система возьмёт сама'), fields: valuesInput.default({}), search }),
  example: { base: 'Аренда', field: 'Велосипед', fields: { Клиент: 'Анна' } }, output,
  run: async (q, ctx) => {
    const s = await findBase(ctx, q.base);
    return ask(ctx, `/bases/${s.base.id}/pick`, s.fields, q, q.row === undefined ? {} : { rowId: (await locateRow(ctx, q.row, q.base)).id });
  },
});
registerOperation({
  id: 'processes.choices', title: mark('Какие строки можно выбрать в форме процесса'), about: mark('Для поля типа link, у которого в форме есть choice: подходят не все строки. Для формы запуска пришлите process, для формы задачи task. Список зависит от значений других полей, поэтому пришлите их в fields.'), scope: 'processes', kind: 'read',
  words: mark('что можно выбрать в форме доступные свободные подходящие строки запуск задача choices available records form'),
  input: z.object({
    process: processInput.optional().describe('Процесс, который запускаете: название или id'), task: z.guid().optional().describe('Задача, которую выполняете: id'),
    field, row: z.guid().optional().describe('id строки, с которой начинается процесс'), fields: valuesInput.default({}), search,
  }),
  example: { process: 'Выдача велосипеда', field: 'Велосипед', fields: {} }, output,
  run: async (q, ctx) => {
    if (!q.process === !q.task) throw bad(tr('Пришлите что-то одно: process для запуска или task для задачи'));
    if (q.task) {
      await needTask(ctx, q.task);
      return ask(ctx, `/tasks/${q.task}/pick`, (await ctx.call<TaskDetail>('GET', `/tasks/${q.task}`)).form, q);
    }
    const p = await findProcess(ctx, q.process!);
    return ask(ctx, `/processes/${p.id}/pick`, p.def.form, q, q.row ? { rowId: q.row } : {});
  },
});
