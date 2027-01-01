// Страница справки «Готовые бизнесы и процессы»: npm run guide:ready
// Собирается из самих шаблонов, поэтому не расходится с каталогом. Поменяли шаблон? Запустите ещё раз: test/docs-ready.test.ts напомнит.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUSINESS_GROUPS, PROCESS_GROUPS } from '@crm/shared/config/catalog';
import { langFrom, tr, type Lang } from '@crm/shared/i18n';
import { listCatalog } from '../../src/modules/config/catalog.ts';
import { BUILTIN } from '../../src/modules/config/templates/index.ts';
import { toDoc } from '../../src/modules/config/templates/kit.ts';

const HEAD = {
  ru: `# Готовые бизнесы и процессы

Здесь всё, что есть в двух каталогах. Искать удобнее внутри CRM: там понимают обычные слова вроде «ногти» или «шиномонтаж».

- Бизнес целиком ставят в первый день или позже: **Настройки**, **Шаблоны**. Появятся роли, базы, процессы, отчёты и меню. Как это сделать, написано в [«Первом дне»](admin/first-day.md).
- Отдельный процесс берут, когда система уже работает: **Процессы**, **Создать процесс**, **Из каталога**. Как подогнать его под себя, написано в [«Процессах»](admin/processes.md).

После установки это обычные базы и процессы: меняйте в них что угодно. Шаблоны не привязаны к стране: валюту, язык, часы и налоги ставите вы.`,
  en: `# Ready-made businesses and processes

Everything in the two catalogs is listed here. Searching is easier inside the CRM: it understands everyday words such as “nails” or “tire shop”.

- A whole business is installed on the first day or later: **Settings**, **Templates**. You get roles, tables, processes, reports and the menu. [First day](admin/first-day.md) explains how.
- A single process is for a system that already works: **Processes**, **Create process**, **From the catalog**. [Processes](admin/processes.md) explains how to fit it to your company.

Once installed, these are ordinary tables and processes: change anything you like. Templates are not tied to a country: you set the currency, language, hours and taxes.`,
};
const WORDS = {
  ru: { fits: 'Подойдёт и таким', has: 'Процессы', lacks: 'Чего здесь нет', single: 'Процессы для любого дела', singleAbout: 'Их можно добавить к любому шаблону или к пустой системе. В каталоге рядом с ними лежат и все процессы из шаблонов выше.' },
  en: { fits: 'Also for', has: 'Processes', lacks: 'What is missing', single: 'Processes for any business', singleAbout: 'Add them to any template or to an empty system. The catalog also has every process from the templates above.' },
};

const end = (s: string): string => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
export function readyPage(lang: 'ru' | 'en'): string {
  langFrom(() => lang as Lang);
  const w = WORDS[lang];
  const out = [HEAD[lang]];
  const shown = BUILTIN.filter((b) => !b.hidden && b.group !== 'blank');
  for (const [group, g] of Object.entries(BUSINESS_GROUPS)) {
    const list = shown.filter((b) => b.group === group);
    if (!list.length) continue;
    out.push(`## ${tr(g.name)}`);
    for (const b of list) {
      const processes = Object.values((toDoc(b).parts.processes ?? {}) as Record<string, { name: string }>).map((p) => p.name);
      out.push(`### ${tr(b.name)}`, end(tr(b.about)));
      // Фраза целиком («Не нашли своё дело? Начните отсюда») в перечисление не идёт.
      const fits = (b.fits ?? []).map((x) => tr(x)).filter((x) => !/[.?!]/.test(x));
      const lines = [
        ...(fits.length ? [`- ${w.fits}: ${end(fits.join(', '))}`] : []),
        ...(processes.length ? [`- ${w.has}: ${end(processes.join(', '))}`] : []),
        `- ${w.lacks}: ${end(tr(b.lacks))}`,
      ];
      out.push(lines.join('\n'));
    }
  }
  out.push(`## ${w.single}`, w.singleAbout);
  const common = listCatalog().filter((x) => !x.from.length);
  for (const [group, g] of Object.entries(PROCESS_GROUPS)) {
    const list = common.filter((x) => x.group === group);
    if (list.length) out.push(`### ${tr(g.name)}`, list.map((x) => `- ${end(x.name)} ${end(x.about)}`).join('\n'));
  }
  return `${out.join('\n\n')}\n`;
}

export const readyFile = (lang: string): string => resolve(import.meta.dirname, `../../../docs/${lang}/ready.md`);
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  for (const lang of ['ru', 'en'] as const) {
    const text = readyPage(lang);
    writeFileSync(readyFile(lang), text);
    console.log(`docs/${lang}/ready.md: ${text.length} знаков`);
  }
}
