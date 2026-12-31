// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// База «Рассылки» и отчёт по ней: одни у прежнего шаблона «Рассылка по условию» и у нового «Рассылка клиентам».
import type { FieldDef } from '@crm/shared/fields';
import { calc, report } from '@crm/shared/report-samples';
import { choice, field, must } from '../../../seed/processes.ts';

export const MAILINGS = 'bases.mailings';
export const TOPICS = [choice('news', 'Новости', 'blue'), choice('sales', 'Скидки', 'orange'), choice('events', 'Встречи', 'violet')];
export const mailings: FieldDef[] = [
  field('ml_name', 'Тема⟨письма⟩', 'text', must), field('ml_topic', 'О чём', 'list', { options: TOPICS }), field('ml_text', 'Текст', 'long'), field('ml_total', 'Получателей', 'number'), field('ml_done', 'Дошло', 'number'), field('ml_failed', 'Не дошло', 'number'),
  field('ml_share', 'Доставлено, %', 'formula', { resultType: 'number', expr: 'если({ml_total}; округлить({ml_done} / {ml_total} * 100; 1); 0)' }),
];
export const DELIVERED = { name: 'Доставка рассылок', about: 'Сколько писем дошло по каждой теме', config: report('base', MAILINGS, { view: 'bars', groups: [{ field: 'ml_topic' }], measures: [calc('done', 'Дошло', 'sum', 'ml_done'), calc('failed', 'Не дошло', 'sum', 'ml_failed', undefined, 'down')] }) };
