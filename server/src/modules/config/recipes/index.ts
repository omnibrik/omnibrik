// Библиотека общих процессов: по файлу на группу. Вместе с ними в каталог сами попадают процессы готовых шаблонов бизнеса.
import type { Book } from './book.ts';
import { people } from './clients.ts';
import { money } from './money.ts';
import { papers } from './papers.ts';
import { sales } from './sales.ts';
import { staff } from './staff.ts';
import { stock } from './stock.ts';
import { tasks } from './tasks.ts';

export const RECIPES: Book[] = [sales, people, money, stock, staff, papers, tasks];
