// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Готовые документы внутри любого шаблона: счёт, договор, акт и этикетка собираются под его базы. Те же образцы предлагает раздел «Шаблоны документов».
import type { FieldDef } from '@crm/shared/fields';
import { PAPER_SAMPLES, paperSample, type SampleId } from '@crm/shared/paper-samples';
import type { PaperBlock, PaperDef, PaperWorld } from '@crm/shared/papers';
import { all, field, when } from '../../../seed/processes.ts';

/** Реквизиты наших компаний, которые есть в новой системе. */
const our = [field('full_name', 'Полное название', 'text'), field('tax_id', 'Налоговый номер', 'text'), field('address', 'Адрес', 'long'), field('bank', 'Банковские реквизиты', 'long'), field('phone', 'Телефон', 'phone'), field('email', 'Почта', 'email')];

export interface Papers {
  /** Чьи это документы: база заказов, съёмок, праздников. */
  source: string;
  /** Базы шаблона по ключам: клиенты, сама база и позиции, из которых собирается таблица. */
  bases: Record<string, { name: string; fields: FieldDef[] }>;
  /** Поле базы с итогом, если он не равен сумме строк: например, вместе с доставкой. */
  total?: string;
  /** Какие строки таблицы попадают в документ. */
  rows?: { field: string; in: string[] };
}
/** { shop_invoice: … }: названия даёт шаблон, потому что у двух шаблонов рядом документы не должны называться одинаково. */
export function samplePapers(o: Papers, list: Record<string, { sample: SampleId; name: string; about: string }>): Record<string, unknown> {
  const at = (id: string) => o.bases[id.slice('bases.'.length)];
  const world: PaperWorld = {
    base: (id) => at(id)?.fields, baseName: (id) => at(id)?.name, titleField: (id) => at(id)?.fields[0].id, bases: () => Object.entries(o.bases).map(([key, b]) => ({ id: `bases.${key}`, name: b.name })), process: () => undefined, our,
  };
  return Object.fromEntries(Object.entries(list).map(([key, x]) => {
    const { word: _, ...def }: PaperDef = paperSample(x.sample, { kind: 'base', baseId: o.source }, world);
    const blocks = def.blocks.map((b): PaperBlock => {
      if (b.kind === 'table' && o.rows) return { ...b, rows: { ...b.rows, filter: all(when(o.rows.field, 'in', o.rows.in)) } };
      return b.kind === 'text' && o.total ? { ...b, text: b.text.replace(/\{\{table\.items\.\w+/g, `{{row.${o.total}`) } : b;
    });
    return [key, { name: x.name, about: x.about, icon: PAPER_SAMPLES.find((s) => s.id === x.sample)!.icon, ...def, blocks, word: null }];
  }));
}
