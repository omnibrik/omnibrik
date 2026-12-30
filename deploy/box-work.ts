// Помощник коробки: короткий процесс, который делает одну работу и уходит. Команды описаны в lib/box-work.ts.
import { work } from './lib/box-work.ts';

process.exit(await work(process.argv.slice(2)));
