// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Нынешнее начальное наполнение: тестирование сервисов и продажи. Берётся из тех же данных, что и seed().
import type { Executor } from '@crm/shared/process';
import { NO_BASE, NO_PROCESS } from '@crm/shared/rights';
import { SEED_BASES, SEED_CATEGORIES, SEED_KINDS, SEED_ROLES } from '../../../seed/index.ts';
import { SEED_GRANTS, SEED_PROCESSES } from '../../../seed/processes.ts';
import { companyViews, EVERYTHING } from '../../views/samples.ts';
import { slug } from '../names.ts';
import type { ProcessGroup } from '@crm/shared/config/catalog';
import { ACCOUNT, base, CORE, process, views, type Ask, type Builtin } from './kit.ts';
import { tr } from '@crm/shared/i18n';

const byName = new Map([...SEED_CATEGORIES, { key: null, name: 'Комиссия за сделки', kind: 'income' }].map((c) => [c.key ?? c.name, { ref: c.key ?? slug(c.name), name: c.name, kind: c.kind }]));

/** Место процессов наполнения в каталоге. Чего здесь нет, то в каталог не попадает: такое же, только проще, есть в библиотеке ../recipes. */
const SHELF: Record<string, { group: ProcessGroup; gain?: string; first?: string; self?: string; words?: string; asks?: Record<string, Ask> }> = {
  service_testing: { group: 'quality' }, service_tasks: { group: 'quality', gain: 'Задачи раздают только по проверенным сервисам, а результат каждой кто-то смотрит.' }, digital_sale: { group: 'sales' },
  payroll: { group: 'people', gain: 'Ведомость не нужно собирать руками: её проверяют руководители и утверждает один человек. Премии и штрафы вписывают в неё сами.', words: 'премия штраф бонус опоздание начисления удержание расчётный листок', asks: { day: { name: 'Какого числа собирать ведомость', at: 'start.day', min: 1, max: 28 }, time: { name: 'Во сколько', kind: 'time', at: 'start.time' } } }, advance: { group: 'people' },
  // «Изменение данных сотрудника» личный кабинет заводит себе сам, вторая такая заявка ему только помешает.
  dismissal: { group: 'people' }, promotion: { group: 'people', first: 'Заведите уровни и их условия в разделе «Мотивация»: без них повышать некого', self: 'Запускается само, когда сотрудник выполнил условия следующего уровня' },
};

export const company: Builtin = {
  id: 'testing-sales', icon: 'clipboard-check', name: 'Команды тестирования и продажи',
  about: 'Компания с командами: проверка сервисов, задачи для джунов, продажа цифровых товаров, P2P-сделки, платежи, зарплаты и кадры. Восемь ролей, шесть баз, готовые процессы.',
  group: 'service', narrow: true, words: 'тестировщики сервисы аккаунты цифровые товары пример большая', fits: ['Команда, которая проверяет сервисы', 'Продажа цифровых товаров', 'Посмотреть, как устроена большая система'],
  lacks: 'Записи клиентов и склада здесь нет. Система большая: если вас меньше десяти человек, начните с другого шаблона.', later: ['mail', 'telegram'],
  parts() {
    const defs = Object.fromEntries(SEED_BASES.map((b) => [b.key, b.fields]));
    const ids = {
      base: (k: string) => `bases.${k}`, roleId: (k: string) => `roles.${k}`, rateSet: (k: string) => `rateSets.${k}`, process: (k: string) => `processes.${k}`, account: ACCOUNT,
      category: (k: string) => `categories.${byName.get(k)!.ref}`,
      role: (k: string, team = 'any'): Executor => ({ kind: 'role', roleId: `roles.${k}`, team }),
      fieldOptions: (id: string) => SEED_BASES.flatMap((b) => b.fields).find((f) => f.id === id)?.options ?? [],
    };
    const screens = views(companyViews(ids));
    const full = <T extends object>(list: Record<string, Partial<T>> | undefined, none: T) => Object.fromEntries(Object.entries(list ?? {}).map(([k, g]) => [k, { ...none, ...g }]));
    return {
      accounts: { osnovnoy: { name: 'Основной' } },
      categories: Object.fromEntries([...byName.values()].map((c) => [c.ref, { name: c.name, kind: c.kind }])),
      teams: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`komanda_${i + 1}`, { name: tr('Команда {n}', { n: i + 1 }) }])),
      roles: Object.fromEntries(SEED_ROLES.filter((r) => !r.admin).map((r) => [r.key, { name: r.name, color: r.color, about: r.about, hireable: !!r.hireable }])),
      bases: Object.fromEntries(SEED_BASES.map((b) => [b.key, base(b.name, b.icon, '', b.fields)])),
      kinds: Object.fromEntries(SEED_KINDS.map(({ key, ...k }) => [key, k])),
      processes: Object.fromEntries(SEED_PROCESSES.map((p) => [p.key, process({ ...(SHELF[p.key] ?? { group: null }), name: p.name, about: p.about, icon: p.icon, kind: p.kind, def: p.def(ids) }, Object.fromEntries(Object.entries(defs)))])),
      reports: screens.reports, sections: screens.sections,
      rights: Object.fromEntries(SEED_ROLES.filter((r) => !r.admin).map((r) => {
        const own = (group: 'processes' | 'bases') => Object.fromEntries(SEED_GRANTS.filter((g) => g.role === r.key && g.group === group).map((g) => [g.key, g.rights]));
        return [r.key, { ...screens.rights(r.key, EVERYTHING.includes(r.key)), caps: r.caps ?? [], bases: { ...full(r.bases, NO_BASE), ...own('bases') }, kinds: full(r.kinds, NO_PROCESS), processes: own('processes') }];
      })),
    };
  },
};

/** Процессы, которые появились в наполнении позже: система, начатая раньше, получает их сравнением, а не сама. */
export const payouts: Builtin = {
  id: 'payouts', icon: 'wallet', name: 'Аванс и увольнение',
  about: 'Два процесса для денег сотрудников. Аванс человек просит сам, а ведомость потом вычитает выплаченное. При увольнении система закрывает вход, считает расчёт и записывает выплату. Кому можно просить аванс, отметьте потом в правах ролей.',
  group: 'addon', words: 'зарплата аванс увольнение расчёт сотрудники кадры выплата', fits: ['К любой компании с сотрудниками'],
  lacks: 'Налоги, взносы и сроки выплат по закону вашей страны вы вписываете сами.', later: ['mail'],
  parts() {
    type Named = Record<string, Record<string, unknown>>;
    const all = company.parts() as Record<string, Named>;
    const only = (list: unknown, keys: string[]) => Object.fromEntries(Object.entries((list ?? {}) as Named).filter(([k]) => keys.includes(k)));
    const [mine, team] = [['advance', 'dismissal'], ['lead', 'findir', 'finance', 'hr']];
    return {
      ...CORE, kinds: only(all.kinds, ['finance', 'hr']), roles: only(all.roles, team), processes: only(all.processes, mine),
      // Остальные права ролей у компании уже свои: добавляется только то, что нужно этим двум процессам.
      rights: Object.fromEntries(team.map((r) => [r, { processes: only(all.rights[r].processes, mine), kinds: only(all.rights[r].kinds, ['finance', 'hr']) }])),
    };
  },
};
