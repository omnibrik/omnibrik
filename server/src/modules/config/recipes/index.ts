// Библиотека общих процессов: по файлу на группу. Вместе с ними в каталог сами попадают процессы готовых шаблонов бизнеса.
import { approvals } from './approvals.ts';
import type { Book } from './book.ts';
import { care } from './care.ts';
import { classes } from './classes.ts';
import { people } from './clients.ts';
import { events } from './events.ts';
import { helpdesk } from './helpdesk.ts';
import { money } from './money.ts';
import { papers } from './papers.ts';
import { projects } from './projects.ts';
import { quality } from './quality.ts';
import { sales } from './sales.ts';
import { staff } from './staff.ts';
import { spending } from './spending.ts';
import { stock } from './stock.ts';
import { supply } from './suppliers.ts';
import { support } from './support.ts';
import { tasks } from './tasks.ts';
import { team } from './team.ts';
import { visits } from './visits.ts';

export const RECIPES: Book[] = [sales, visits, classes, events, people, care, money, spending, stock, supply, staff, team, papers, approvals, quality, support, helpdesk, tasks, projects];
