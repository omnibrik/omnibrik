// Описание шаблона документа: его проверяют маршруты, а документ настройки берёт отсюда пояснения для ИИ-агента.
import { z } from 'zod';
import { habits } from '@crm/shared/habits';
import { later, tr } from '@crm/shared/i18n';
import { CODE_TYPES, FORMATS, type CodeType, type PaperDef } from '@crm/shared/papers';
import { filterSchema } from '../bases/common.ts';

const VALUES = later(() => tr('Подстановки: {{row.<поле>}} строка документа, {{data.<поле>}} поле заявки, {{our.<реквизит>}} наша компания, {{doc.no}} номер, {{doc.date}} дата, {{doc.author}} кто создал, {{table.<id таблицы>.<поле>}} сумма по таблице, {{table.<id>.@count}} сколько в ней строк. Через связь идут точкой: {{row.client.tax_id}}. Вид значения после черты: |{list}: сумма прописью, дата словами, сумма без валюты', { list: Object.keys(FORMATS).join(', |') }));
const id = z.string().regex(/^[\w-]{1,60}$/);
const ref = z.string().max(300);
const text = z.string().max(20_000);
const align = z.enum(['left', 'center', 'right']).describe('Где стоит. left слева, center по центру, right справа');
const side = z.object({
  title: z.string().max(500).describe('Заголовок. Например «Поставщик»'),
  fields: z.array(z.object({ ref: ref.describe('Значение без фигурных скобок. our.name, row.client.tax_id'), label: z.string().max(200).optional().describe('Подпись. Не задана: название поля; пустая: без подписи') })).max(40).describe('Реквизиты. Пустые значения в документ не попадают'),
});
export const rows = z.object({
  id: id.describe('id этой таблицы. По нему к итогам обращаются из текста: {{table.<id>.<поле>}}. У блока table совпадает с id блока'),
  from: ref.describe('С чем связаны строки. row: со строкой документа; иначе ссылка на поле «Связь с базой», например data.order'),
  baseId: z.string().max(200).nullable().describe('База со строками'),
  via: z.string().max(60).nullable().describe('Поле связи. Поле этой базы, которое указывает на from. null: строки выбраны в самом поле from'),
  filter: filterSchema.describe('Какие строки взять'),
  order: z.string().max(60).default('').describe('Порядок. Поле базы; пусто: в том порядке, в котором строки создали'),
  desc: z.boolean().default(false).describe('Наоборот. Сначала большие и новые'),
});
const block = z.discriminatedUnion('kind', [
  z.object({ id, kind: z.literal('heading'), text: text.describe(later(() => tr('Текст. {list}', { list: tr(VALUES) }))), size: z.enum(['big', 'middle']).describe('Размер. big название документа, middle название раздела'), align }),
  z.object({ id, kind: z.literal('text'), text: text.describe(later(() => tr('Текст. Форматирование: **жирный**, _курсив_, # заголовок, строки с «- » и «1. » списком. {list}', { list: tr(VALUES) }))), align: z.enum(['left', 'center', 'right', 'justify']).describe('Где стоит'), size: z.number().min(0).max(40).default(0).describe('Размер букв в пунктах. 0: как во всём документе') }),
  z.object({
    id, kind: z.literal('table'), rows, numbers: z.boolean().default(true).describe('Нумеровать строки'),
    columns: z.array(z.object({
      id, title: z.string().max(200).describe('Заголовок столбца'), text: z.string().max(2000).describe('Что в ячейке. {{item.<поле>}} это поле строки таблицы, {{item.@index}} номер по порядку, остальные подстановки тоже работают'), align,
      width: z.number().min(0).max(100).default(0).describe('Доля ширины в процентах. 0: по содержимому'), sum: z.boolean().optional().describe('Сложить в строке итога. В ячейке должно быть одно числовое поле'),
    })).max(20), total: z.string().max(200).default('').describe('Подпись строки итога'),
  }),
  z.object({ id, kind: z.literal('sides'), left: side.describe('Левая сторона'), right: side.nullable().default(null).describe('Правая сторона') }),
  z.object({ id, kind: z.literal('image'), file: z.string().max(60).nullable().default(null).describe('Картинка. logo: логотип компании; иначе её загружают на экране шаблона'), ref: ref.nullable().default(null).describe('Поле с картинкой. Поле «Файл», важнее чем file'), width: z.number().min(1).max(500).describe('Ширина в миллиметрах'), align }),
  z.object({ id, kind: z.literal('code'), type: z.enum(Object.keys(CODE_TYPES) as [CodeType, ...CodeType[]]).describe('Вид кода. qr, code128 или ean13'), text: z.string().max(3000).describe('Что зашифровать'), size: z.number().min(1).max(500).describe('Ширина в миллиметрах'), caption: z.string().max(500).default('').describe('Подпись под кодом'), align }),
  z.object({ id, kind: z.literal('sign'), left: z.string().max(500).describe('Подпись слева'), right: z.string().max(500).default('').describe('Подпись справа. Пусто: одна подпись') }),
  z.object({ id, kind: z.literal('line') }),
  z.object({ id, kind: z.literal('break') }),
]);
const band = z.object({ text: z.string().max(2000).describe('Текст. Кроме обычных подстановок работают {{page.no}} и {{page.count}}'), align });
const tags = z.array(z.object({ name: z.string().max(400), ref })).max(500);
export const shape = {
  source: z.discriminatedUnion('kind', [z.object({ kind: z.literal('base'), baseId: z.string().max(200).nullable() }), z.object({ kind: z.literal('process'), processId: z.string().max(200).nullable() })]).describe('О чём документ. { kind: base, baseId } о строке базы или { kind: process, processId } о заявке процесса'),
  page: z.object({
    size: z.enum(['A4', 'A5', 'Letter', 'Legal', 'label']).default(() => habits().paper).describe('Лист. Letter и Legal: бумага США и Канады, label: этикетка своего размера'), wide: z.boolean().default(false).describe('Лист набок'), width: z.number().max(1000).default(58).describe('Ширина этикетки в миллиметрах'), height: z.number().max(1000).default(40).describe('Высота этикетки в миллиметрах'),
    margin: z.number().min(0).max(100).default(18).describe('Поля в миллиметрах'),
  }).describe('Страница'),
  lang: z.enum(['ru', 'en']).default('ru').describe('Язык дат, чисел и сумм прописью'),
  size: z.number().min(1).max(40).default(10).describe('Размер букв в пунктах'),
  header: band.default({ text: '', align: 'left' }).describe('Верхний колонтитул'),
  footer: band.default({ text: '', align: 'center' }).describe('Нижний колонтитул'),
  blocks: z.array(block).max(200).default([]).describe('Блоки сверху вниз. Список заменяется целиком'),
  number: z.object({
    mask: z.string().max(100).describe('Образец номера. {year} год, {month} месяц, {no} номер'), digits: z.number().int().min(1).max(10).describe('Цифр в номере. Недостающие дополняются нулями'),
    yearly: z.boolean().describe('Каждый год с единицы'), byCompany: z.boolean().default(false).describe('Своя нумерация у каждой нашей компании'),
  }).nullable().describe('Номер. null: документ без номера'),
  title: z.string().max(500).describe('Название документа и файла. Работают те же подстановки'),
  formats: z.array(z.enum(['pdf', 'word'])).max(2).describe('Какие файлы нужны. pdf и word'),
  open: z.array(ref).max(100).default([]).describe('Показать целиком. Ссылки на поля со скрытой частью: остальные выйдут с точками'),
};
export const defSchema = z.object({
  ...shape, page: shape.page.default({ size: 'A4', wide: false, width: 58, height: 40, margin: 18 }),
  word: z.object({ file: z.guid().nullable(), name: z.string().max(300), tags, loops: z.array(z.object({ name: z.string().max(300), rows, tags })).max(50) }).nullable().default(null),
}) as unknown as z.ZodType<PaperDef>;
