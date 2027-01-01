import { type Phrase, recall, tr } from '@crm/shared/i18n';

/** Ошибка, текст которой можно показать человеку. */
export class AppError extends Error {
  status: number;
  code: string;
  /** Ошибки по полям формы: { fieldId: текст }. */
  fields?: Record<string, string>;
  /** Та же ошибка до перевода: в истории заявки каждый прочитает её на своём языке. */
  phrase: Phrase;
  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
    const said = recall(message);
    this.phrase = typeof said === 'string' ? { text: said } : said;
  }
}
/** Сбой одной строкой для журнала: код и место. Самого сообщения здесь нет: база вписывает в него значения, а это телефоны, имена и слова людей. */
export const faultOf = (e: unknown): string => {
  const { code, name, stack, cause } = e as Error & { code?: unknown };
  const deep = (cause as { code?: unknown } | undefined)?.code;
  return [typeof code === 'string' ? code : name, typeof deep === 'string' && deep, /([\w-]+\.ts:\d+)/.exec(stack ?? '')?.[1]].filter(Boolean).join(', ');
};
export const bad = (message: string, fields?: Record<string, string>) => new AppError(400, 'bad', message, fields);
/** Отправить некуда или нечем. У процесса для такого случая бывает своя ветка, остальные ошибки его останавливают. Снаружи это обычная ошибка: код у неё прежний. */
export class Nowhere extends AppError {}
export const nowhere = (message: string) => new Nowhere(400, 'bad', message);
export const forbidden = (message = tr('На это нет прав')) => new AppError(403, 'forbidden', message);
export const missing = (message = tr('Не найдено')) => new AppError(404, 'missing', message);
export const conflict = (message: string) => new AppError(409, 'conflict', message);
