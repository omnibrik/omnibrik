// Готовые шаблоны документов. Подстраиваются под выбранную базу или процесс: сами находят клиента, позиции и сумму.
import { isMasked, kindOf, type FieldDef } from './fields.ts';
import { lang, mark, tr } from './i18n.ts';
import { emptyPaper, emptyRows, rowBase, tableChoices, type PaperBlock, type PaperDef, type PaperSide, type PaperSource, type PaperWorld } from './papers.ts';

export type SampleId = 'invoice' | 'act' | 'contract' | 'label';
export const PAPER_SAMPLES: { id: SampleId; name: string; about: string; icon: string }[] = [
  { id: 'invoice', name: mark('Счёт⟨документ⟩'), about: mark('Реквизиты сторон, позиции с итогом и сумма прописью'), icon: 'receipt' },
  { id: 'act', name: mark('Акт'), about: mark('Что сделано или передано, с подписями сторон'), icon: 'clipboard-check' },
  { id: 'contract', name: mark('Договор'), about: mark('Образец текста с разделами. Проверьте его с юристом'), icon: 'file-text' },
  { id: 'label', name: mark('Этикетка с QR'), about: mark('58 × 40 мм, код с названием строки'), icon: 'tag' },
];
const PLAIN = ['text', 'long', 'phone', 'email', 'url'];
/** То, что можно показать в документе без оговорок. */
const open = (f: FieldDef) => !f.personal && !isMasked(f) && f.type !== 'secret' && !f.pick;

function parts(source: PaperSource, world: PaperWorld) {
  const def = emptyPaper(source);
  const base = rowBase(source, world);
  const form = source.kind === 'process' && source.processId ? (world.process(source.processId)?.values ?? []).filter((v) => v.group === 'data' && v.ref.split('.').length === 2 && !v.inside) : [];
  const own: { ref: string; field: FieldDef }[] = form.length ? form.map((v) => ({ ref: v.ref, field: v.field })) : ((base && world.base(base)) || []).map((field) => ({ ref: `row.${field.id}`, field }));

  const choices = tableChoices(def, world).map((c) => ({ ...c, fields: (world.base(c.baseId!) ?? []).filter(open) }));
  const sums = (fields: FieldDef[]) => fields.filter((f) => kindOf(f) === 'money');
  const table = choices.find((c) => c.via && sums(c.fields).length) ?? choices.find((c) => c.via && c.fields.some((f) => kindOf(f) === 'number')) ?? choices.find((c) => c.via);
  const total = table && sums(table.fields).at(-1);
  const money = total ? `table.items.${total.id}` : own.find((x) => open(x.field) && kindOf(x.field) === 'money')?.ref;

  // Клиент это первая связь, кроме самих позиций. В заявке о заказе он указан не в форме, а в самом заказе.
  const topic = own.find((x) => x.ref === table?.from);
  const near = topic ? (world.base(topic.field.linkBaseId!) ?? []).map((field) => ({ ref: `${topic.ref}.${field.id}`, field })) : [];
  const link = [...own.filter((x) => x !== topic), ...near].find((x) => x.field.type === 'link' && x.field.linkBaseId && x.field.linkBaseId !== table?.baseId) ?? topic;
  // Длинный текст о клиенте чаще всего внутренняя заметка: в документ, который он увидит, она сама не попадает.
  const about = link ? (world.base(link.field.linkBaseId!) ?? []).filter((f) => open(f) && PLAIN.includes(f.type) && f.type !== 'long') : [];
  const title = link ? world.titleField?.(link.field.linkBaseId!) : null;
  const ours: PaperSide = { title: tr('Исполнитель⟨сторона договора⟩'), fields: [{ ref: 'our.name', label: '' }, ...(world.our ?? []).filter((f) => open(f) && f.id !== 'name' && PLAIN.includes(f.type)).slice(0, 7).map((f) => ({ ref: `our.${f.id}` }))] };
  const theirs: PaperSide = { title: tr('Заказчик'), fields: link ? [{ ref: link.ref, label: '' }, ...about.filter((f) => f.id !== title).slice(0, 6).map((f) => ({ ref: `${link.ref}.${f.id}` }))] : [] };

  const name = table?.fields.find((f) => f.type === 'text') ?? table?.fields.find((f) => ['link', 'long'].includes(f.type) && f.id !== table.via);
  const numbers = table ? [...table.fields.filter((f) => kindOf(f) === 'number').slice(0, 1), ...sums(table.fields).slice(-2)] : [];
  const items: PaperBlock[] = table && (name || numbers.length) ? [{
    id: 'items', kind: 'table', rows: { ...emptyRows('items'), from: table.from, baseId: table.baseId, via: table.via }, numbers: true, total: tr('Итого'),
    columns: [...(name ? [{ id: 'name', title: name.name, text: `{{item.${name.id}}}`, align: 'left' as const, width: 0 }] : []), ...numbers.map((f) => ({ id: f.id, title: f.name, text: `{{item.${f.id}}}`, align: 'right' as const, width: 0, ...(f === total ? { sum: true } : {}) }))],
  }] : [];
  return { def: { ...def, lang: lang() }, own, base, link, items, money, sides: { id: 'sides', kind: 'sides', left: ours, right: theirs } satisfies PaperBlock };
}
const heading = (id: string, text: string, size: 'big' | 'middle' = 'big'): PaperBlock => ({ id, kind: 'heading', text, size, align: 'left' });
const text = (id: string, value: string): PaperBlock => ({ id, kind: 'text', text: value, align: 'left', size: 0 });

export function paperSample(id: SampleId, source: PaperSource, world: PaperWorld): PaperDef {
  const p = parts(source, world);
  const client = p.link ? `{{${p.link.ref}}}` : tr('Заказчик');
  const sum = p.money ? `**{{${p.money}}}** ({{${p.money}|words}})` : '';
  const sign: PaperBlock = { id: 'sign', kind: 'sign', left: tr('Исполнитель⟨сторона договора⟩'), right: tr('Заказчик') };
  const pages = { text: tr('Страница {no} из {count}', { no: '{{page.no}}', count: '{{page.count}}' }), align: 'center' as const };
  const no = '{{doc.no}}';
  const date = '{{doc.date|long}}';
  switch (id) {
    case 'invoice':
      return {
        ...p.def, title: tr('Счёт № {no}', { no }), footer: pages,
        blocks: [heading('title', tr('Счёт № {no} от {date}', { no, date })), p.sides, { id: 'line', kind: 'line' }, ...p.items, ...(sum ? [text('sum', tr('К оплате: {sum}', { sum }))] : []), { ...sign, right: '' }],
      };
    case 'act':
      return {
        ...p.def, title: tr('Акт № {no}', { no }), footer: pages,
        blocks: [heading('title', tr('Акт № {no} от {date}', { no, date })), p.sides, text('about', tr('Исполнитель передал, а Заказчик принял:')), ...p.items, text('sum', sum ? tr('Всего на сумму {sum}. Заказчик не имеет претензий к объёму, качеству и срокам.', { sum }) : tr('Заказчик не имеет претензий к объёму, качеству и срокам.')), sign],
      };
    case 'contract':
      return {
        ...p.def, title: tr('Договор № {no}', { no }), footer: pages,
        blocks: [
          heading('title', tr('Договор № {no}', { no })), { ...text('date', date), align: 'right' } as PaperBlock,
          text('sides_text', tr('{our}, далее «Исполнитель», и {client}, далее «Заказчик», договорились о следующем.', { our: '{{our.name}}', client })),
          heading('h1', tr('1. Предмет договора'), 'middle'), text('t1', tr('Исполнитель передаёт товары или оказывает услуги, а Заказчик принимает их и оплачивает.')), ...p.items,
          heading('h2', tr('2. Цена и оплата'), 'middle'), text('t2', sum ? tr('Стоимость по договору: {sum}. Заказчик оплачивает её в течение пяти рабочих дней после подписания.', { sum }) : tr('Заказчик оплачивает работу в течение пяти рабочих дней после подписания.')),
          heading('h3', tr('3. Сроки и приёмка'), 'middle'), text('t3', tr('Стороны подписывают акт в течение трёх рабочих дней после выполнения. Если Заказчик не согласен с результатом, он пишет об этом в тот же срок.')),
          heading('h4', tr('4. Споры'), 'middle'), text('t4', tr('Споры стороны решают переговорами, а если не договорились, то в суде по месту нахождения Исполнителя.')),
          heading('h5', tr('5. Реквизиты и подписи'), 'middle'), p.sides, sign,
        ],
      };
    case 'label': {
      const titleId = p.base ? world.titleField?.(p.base) : null;
      const title = (titleId && p.own.find((x) => x.field.id === titleId && open(x.field))?.ref) || p.own.find((x) => open(x.field) && x.field.type === 'text')?.ref;
      const more = p.own.filter((x) => x.ref !== title && open(x.field) && ['text', 'number', 'money', 'list', 'date'].includes(kindOf(x.field))).slice(0, 2);
      const code = title ? `{{${title}}}` : source.kind === 'process' ? '{{req.no}}' : '{{row.@no}}';
      return {
        ...p.def, page: { ...p.def.page, size: 'label', width: 58, height: 40, margin: 3 }, size: 8, number: null, formats: ['pdf'], title: `${tr('Этикетка')} ${code}`,
        blocks: [{ id: 'title', kind: 'heading', text: code, size: 'middle', align: 'left' }, { id: 'code', kind: 'code', type: 'qr', text: code, size: 18, caption: '', align: 'left' }, ...(more.length ? [text('more', more.map((x) => `{{${x.ref}}}`).join(' '))] : [])],
      };
    }
  }
}
