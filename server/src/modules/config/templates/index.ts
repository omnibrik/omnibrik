// Готовые шаблоны из поставки. К работающей системе сами не применяются: их ставит человек, увидев сравнение.
import { newsletter, stock, subscriptions } from './bricks.ts';
import { company, payouts } from './company.ts';
import { exchange, workshop } from './craft.ts';
import type { Builtin } from './kit.ts';
import { documents } from './papers.ts';
import { agency, empty, p2p, shop, solo } from './small.ts';

/** В этом порядке они стоят внутри своих групп. «С пустого листа» каталог показывает отдельно и всегда. */
export const BUILTIN: Builtin[] = [shop, workshop, agency, exchange, solo, stock, documents, subscriptions, newsletter, payouts, company, p2p, empty];
