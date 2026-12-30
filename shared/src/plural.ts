import { tr } from './i18n.ts';

export type Forms = [string, string, string];

/** plural(3, ['строка', 'строки', 'строк']) → 'строки' */
export const plural = (n: number, forms: Forms): string => tr(`{n|${forms.join('|')}}`, { n });

/** count(3, ['строка', 'строки', 'строк']) → '3 строки' */
export const count = (n: number, forms: Forms): string => tr(`{n} {n|${forms.join('|')}}`, { n });
