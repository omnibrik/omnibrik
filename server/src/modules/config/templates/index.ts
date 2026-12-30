// Готовые шаблоны из поставки. К работающей системе сами не применяются: их ставит человек, увидев сравнение.
import { newsletter, stock, subscriptions } from './bricks.ts';
import { company, payouts } from './company.ts';
import { exchange, workshop } from './craft.ts';
import type { Builtin } from './kit.ts';
import { documents } from './papers.ts';
import { agency, empty, p2p, shop, solo } from './small.ts';

export const BUILTIN: Builtin[] = [empty, company, p2p, shop, agency, solo, workshop, exchange, stock, subscriptions, newsletter, documents, payouts];
