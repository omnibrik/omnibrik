// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Небольшие шаблоны для других дел. Каждый ставится на пустую систему и сразу работает.
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type Executor, type ProcessDef } from '@crm/shared/process';
import {
  all, branch, choice, condition, field, hours, money, must, record, ref, SEED_PROCESSES, starter, task, val, when, workdays,
} from '../../../seed/processes.ts';
import { by, count, is, only, overviewBlocks, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { own as show, ready, type SampleSection } from '../../views/samples.ts';
import { ROLES } from './common.ts';
import { ACCOUNT, base, CORE, keep, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const def = (d: Partial<ProcessDef>): ProcessDef => ({ ...emptyDef(), ...d });
const onCreate = (key: string): ProcessDef['start'] => ({ kind: 'row', baseId: `bases.${key}`, on: 'create', filter: all() });
/** Блоки готовых разделов. */
const rows = (id: string, width: Block['width'], title: string, baseId: string, view: 'table' | 'board' | 'calendar', field: string | null, columns: string[] = []): Block => ({ id, kind: 'base', width, title, baseId, view, field, columns, filter: only() });
const buttons = (id: string, width: Block['width'], title: string, ...processIds: string[]): Block => ({ id, kind: 'start', width, title, processIds });
const tasks = (width: Block['width']): Block => ({ id: 'tasks', kind: 'tasks', width, title: '' });
const requests = (id: string, width: Block['width'], title: string, processId: string): Block => ({ id, kind: 'requests', width, title, processId, show: 'open', mine: false });
const overview: SampleSection = { name: 'Обзор', icon: 'layout-dashboard', roles: [], blocks: overviewBlocks() };
const FINANCE = ['finance_view', 'finance_operate', 'payroll_prepare'];

export const empty: Builtin = {
  id: 'empty', icon: 'file-text', name: 'Пустая система',
  about: 'Только то, без чего не работают кадры и финансы: база «Сотрудники», один счёт и три статьи. Остальное соберёте сами.',
  group: 'blank', words: 'другое своё с нуля пусто ничего не подошло', lacks: 'Готовых ролей и процессов нет. Возьмите нужные по одному: «Процессы», «Создать процесс», «Из каталога».',
  parts() {
    const { reports, sections } = views({ reports: [ready('people', [])], sections: [overview] });
    return { ...CORE, reports, sections };
  },
};

// ——— P2P и обмен валют ———

const p2pClients: FieldDef[] = [
  field('pc_name', 'Имя или ник', 'text', { ...must, unique: true }), field('pc_status', 'Проверка', 'list', { options: [choice('new', 'Новый', 'slate'), choice('ok', 'Проверен', 'green'), choice('stop', 'Не работаем', 'red')] }),
  field('pc_contact', 'Контакт', 'text'), field('pc_docs', 'Документы', 'file', { personal: true }), field('pc_note', 'Заметка', 'long'),
];
const p2pWallets: FieldDef[] = [
  field('pw_name', 'Название', 'text', must), field('pw_currency', 'Валюта', 'currency'), field('pw_details', 'Реквизиты', 'long'),
  field('pw_status', 'Статус', 'list', { options: [choice('active', 'Работает', 'green'), choice('off', 'Отключён', 'slate')] }),
];
export const p2p: Builtin = {
  id: 'p2p', icon: 'arrow-left-right', name: 'P2P и обмен валют',
  about: 'Сделки с людьми снаружи: курс фиксируется, вторая сторона подтверждает оплату по ссылке, спор решает старший смены, комиссия попадает в финансы. Новых клиентов сначала проверяют.',
  group: 'trade', words: 'p2p обмен крипта валюта', lacks: 'Во многих странах для такой работы нужно разрешение. Вместо этого шаблона есть «Обмен валют»: там полный путь сделки.', hidden: 'bases.p2p_clients',
  parts() {
    const bases = { p2p_clients: p2pClients, p2p_wallets: p2pWallets };
    const deal = SEED_PROCESSES.find((p) => p.key === 'p2p_deal')!;
    const ids = {
      base: (k: string) => `bases.${k}`, roleId: (k: string) => `roles.${k}`, category: () => 'categories.deal_fee', account: ACCOUNT, rateSet: (k: string) => `rateSets.${k}`, process: (k: string) => `processes.${k}`,
      role: (k: string, team = 'any'): Executor => ({ kind: 'role', roleId: `roles.${k}`, team }), fieldOptions: () => [],
    };
    const DEAL = 'processes.p2p_deal';
    const v = views({
      reports: [{
        name: 'Сделки по сменам', about: 'Сколько сделок закрыла каждая смена, сколько с просрочкой и как изменилось к прошлой неделе', roles: ['lead', 'finance'],
        config: report('requests', DEAL, { view: 'rating', compare: 'prev', period: period('week', 'finished'), groups: [by('team')], measures: [count('done', 'Закрыто', only(is('status', 'eq', 'done'))), count('late', 'С просрочкой', only(is('late', 'eq', true)), 'down')] }),
      }],
      sections: [{
        name: 'Смена', icon: 'arrow-left-right', roles: ['operator', 'lead'],
        blocks: [
          buttons('go', 'third', 'Начать', DEAL),
          show('open', 'third', 'Сделок в работе', report('requests', DEAL, { view: 'number', period: period('all'), filter: only(is('status', 'in', ['active', 'error'])), measures: [count('n', 'В работе')] })),
          show('today', 'third', 'Закрыто сегодня', report('requests', DEAL, { view: 'number', compare: 'prev', period: period('today', 'finished'), filter: only(is('status', 'eq', 'done')), measures: [count('n', 'Закрыто')] })),
          tasks('half'), requests('deals', 'half', 'Сделки в работе', DEAL), rows('clients', 'full', 'Клиенты', 'bases.p2p_clients', 'table', null),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, deal_fee: { name: 'Комиссия за сделки', kind: 'income' } },
      rateSets: { main: { name: 'Основной' }, buy: { name: 'Покупка⟨курс⟩', parent: 'rateSets.main' }, sell: { name: 'Продажа⟨курс⟩', parent: 'rateSets.main' } },
      teams: { smena_1: { name: 'Смена 1' }, smena_2: { name: 'Смена 2' } },
      roles: {
        operator: { name: 'Оператор', color: 'violet', about: 'Ведёт сделки', hireable: true }, lead: { name: 'Старший смены', color: 'blue', about: 'Решает споры и проверяет клиентов', hireable: true },
        finance: { name: 'Финансист', color: 'green', about: 'Следит за счетами и курсами', hireable: true },
      },
      bases: { ...CORE.bases, p2p_clients: base('Клиенты', 'users', 'С кем работаем и кого проверили', p2pClients), p2p_wallets: base('Реквизиты', 'wallet', 'Куда принимаем оплату', p2pWallets) },
      kinds: { p2p: { name: 'P2P', icon: 'arrow-left-right', color: 'violet', about: 'Сделки и проверка клиентов' } },
      processes: {
        p2p_deal: process({ group: null, name: deal.name, about: deal.about, icon: deal.icon, kind: 'p2p', def: deal.def(ids) }, bases),
        client_check: process({
          group: null, name: 'Проверка клиента', about: 'Новый клиент попадает к старшему смены: пока его не проверили, сделки с ним не начинают.', icon: 'id-card', kind: 'p2p',
          def: def({
            start: onCreate('p2p_clients'), title: 'Проверка: {{row.pc_name}}',
            steps: [
              task('ck_look', role('lead'), 'проверяет клиента {{row.pc_name}}', hours(2), [field('ck_result', 'Решение', 'list', { ...must, options: [choice('ok', 'Можно работать', 'green'), choice('stop', 'Не работаем', 'red')] }), field('ck_why', 'Почему', 'long')], { late: 'lead' }),
              condition('ck_what', 'Можно работать?',
                branch('ck_yes', 'Да', all(when('data.ck_result', 'eq', 'ok')), record('ck_ok', 'update', 'bases.p2p_clients', 'source', { pc_status: val('ok') })),
                branch('ck_no', 'Нет', null, record('ck_stop', 'update', 'bases.p2p_clients', 'source', { pc_status: val('stop'), pc_note: ref('data.ck_why') }))),
            ],
          }),
        }, bases),
      },
      rights: {
        operator: { ...v.rights('operator'), bases: { p2p_clients: { ...work, edit: 'own' }, p2p_wallets: look }, kinds: { p2p: run('own') } },
        lead: { ...v.rights('lead'), bases: { p2p_clients: keep, p2p_wallets: work, staff: { ...look, view: 'team' } }, kinds: { p2p: run('all') } },
        finance: { ...v.rights('finance'), caps: [...FINANCE, 'finance_settings'], bases: { p2p_wallets: work }, kinds: { p2p: { ...run('all'), start: false } } },
      },
    };
  },
};

// ——— Один человек ———

const soloThings: FieldDef[] = [
  field('th_what', 'Что сделать', 'text', must), field('th_status', 'Статус', 'list', { options: [choice('later', 'Когда-нибудь', 'slate'), choice('now', 'Делаю', 'blue'), choice('done', 'Готово', 'green')] }),
  field('th_until', 'Срок', 'date'), field('th_area', 'Тема', 'list', { options: [choice('work', 'Работа', 'blue'), choice('home', 'Дом', 'teal'), choice('study', 'Учёба', 'violet')] }), field('th_result', 'Чем закончилось', 'long'),
];
const soloPeople: FieldDef[] = [field('sp_name', 'Имя', 'text', must), field('sp_contact', 'Как связаться', 'text'), field('sp_about', 'Кто это', 'text'), field('sp_next', 'Когда написать', 'date')];
export const solo: Builtin = {
  id: 'solo', icon: 'user', name: 'Личные дела и расходы',
  about: 'Для самозанятого или личных дел: список дел с доской и календарём, контакты и запись расходов в два нажатия. Роль «Помощник» пригодится, если подключите второго человека.',
  group: 'solo', words: 'один самозанятый фрилансер список дел планы бюджет траты помощник', fits: ['Самозанятый', 'Личный планировщик', 'Домашний бюджет'],
  lacks: 'Клиентов, записи на время и заказов здесь нет: это порядок в своих делах и деньгах.', later: ['telegram'],
  parts() {
    const bases = { things: soloThings, people: soloPeople };
    const v = views({
      reports: [ready('expenses', [])],
      sections: [{
        name: 'Мой день', icon: 'house', roles: ['helper'],
        blocks: [
          tasks('half'), buttons('go', 'half', 'Записать', 'processes.thing', 'processes.spend'), rows('things', 'full', 'Дела', 'bases.things', 'board', 'th_status', ['th_what', 'th_until']),
          show('money', 'full', 'На что ушли деньги за месяц', ready('expenses', []).config),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, income: { name: 'Заработок', kind: 'income' }, food: { name: 'Еда и дом', kind: 'expense' } },
      roles: { helper: { ...ROLES.helper, about: 'Видит дела и контакты, деньги не видит' } },
      bases: {
        ...CORE.bases,
        things: { ...base('Дела', 'list-checks', 'Что сделать и к какому дню', soloThings), views: { doska: { name: 'Доска', type: 'board', config: { sort: [], columns: [], boardField: 'th_status' } }, kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'th_until' } } } },
        people: base('Контакты', 'users', 'Кому позвонить и написать', soloPeople),
      },
      kinds: { personal: { name: 'Моё', icon: 'user', color: 'teal', about: 'Личные дела и расходы' } },
      processes: {
        thing: process({
          group: 'tasks', name: 'Сделать дело', about: 'Записывает дело в базу и держит его в «Моих задачах», пока оно не закончено.', icon: 'list-checks', kind: 'personal',
          def: def({
            title: '{{data.do_what}}', form: [field('do_what', 'Что сделать', 'text', must), field('do_until', 'Срок', 'date')],
            steps: [
              record('do_new', 'create', 'bases.things', 'source', { th_what: ref('data.do_what'), th_until: ref('data.do_until'), th_status: val('now') }),
              task('do_it', starter, 'делает: {{data.do_what}}', workdays(3), [field('do_result', 'Чем закончилось', 'long')]),
              record('do_done', 'update', 'bases.things', 'step:do_new', { th_status: val('done'), th_result: ref('data.do_result') }),
            ],
          }),
        }, bases),
        spend: process({
          group: 'money', name: 'Записать расход', about: 'Сумма и на что: операция сразу появляется в финансах.', icon: 'wallet', kind: 'personal',
          def: def({
            title: 'Расход: {{data.sp_what}}', form: [field('sp_sum', 'Сумма', 'money', must), field('sp_what', 'На что', 'text', must)],
            steps: [money('sp_money', 'expense', 'categories.prochie_rashody', ACCOUNT, ref('data.sp_sum'), '{{data.sp_what}}')],
          }),
        }, bases),
      },
      rights: { helper: { ...v.rights('helper'), bases: { things: work, people: own }, processes: { thing: run('own') } } },
    };
  },
};
