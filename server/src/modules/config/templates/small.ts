// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Небольшие шаблоны для других дел. Каждый ставится на пустую систему и сразу работает.
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type Executor, type ProcessDef } from '@crm/shared/process';
import {
  all, approval, branch, choice, condition, end, field, hours, money, must, notify, record, ref, SEED_PROCESSES, starter, task, val, when, workdays,
} from '../../../seed/processes.ts';
import { by, calc, count, is, only, overviewBlocks, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { own as show, ready, type SampleSection } from '../../views/samples.ts';
import { stock as supply } from '../recipes/stock.ts';
import { recipe } from '../recipes/book.ts';
import { categories, client, clientBase, CLIENTS, clients, good, goods, goodsBase, INBOX, nameOnly, roles, ROLES } from './common.ts';
import { ACCOUNT, base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const def = (d: Partial<ProcessDef>): ProcessDef => ({ ...emptyDef(), ...d });
const onCreate = (key: string): ProcessDef['start'] => ({ kind: 'row', baseId: `bases.${key}`, on: 'create', filter: all() });
const person = (r: string): Executor => ({ kind: 'ref', ref: r });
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

// ——— Магазин и заказы ———

const shopGoods = goods(good.status, good.photo);
const shopClients = clients(client.address, client.from);
const shopOrders: FieldDef[] = [
  field('so_what', 'Заказ', 'text', { ...must, hint: 'Коротко: что и сколько' }), field('so_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('so_goods', 'Товары', 'link', { linkBaseId: 'bases.goods' }), field('so_sum', 'Сумма', 'money', must),
  field('so_status', 'Статус', 'list', { options: [choice('new', 'Новый', 'slate'), choice('pack', 'Собирается', 'gold'), choice('sent', 'Отправлен', 'blue'), choice('done', 'Получен', 'green'), choice('cancel', 'Отменён', 'red')] }),
  field('so_address', 'Куда доставить', 'text'), field('so_track', 'Номер отправления', 'text'),
];
export const shop: Builtin = {
  id: 'shop', icon: 'shopping-cart', name: 'Магазин и заказы',
  about: 'Товары, клиенты и заказы. Новый заказ сам проходит путь: менеджер подтверждает, склад собирает и отправляет, оплата попадает в финансы. Закупки согласует управляющий.',
  group: 'trade', words: 'торговля товар продажа корзина маркетплейс инстаграм магазин доставка торт букет запчасти одежда',
  fits: ['Интернет-магазин', 'Продажи через соцсети', 'Продавец на маркетплейсе', 'Цветы, подарки, торты на заказ', 'Автозапчасти', 'Магазин с постоянными покупателями'],
  lacks: 'Это не касса: чеки по закону печатает ваша кассовая программа. Остаток сам не уменьшается, для этого поставьте ещё и «Склад». Налоги и формы отчётности вашей страны вы вписываете сами.', later: ['mail', 'telegram', 'site'],
  parts() {
    const bases = { goods: shopGoods, clients: shopClients, orders: shopOrders };
    const status = (id: string, value: string, more = {}) => record(id, 'update', 'bases.orders', 'source', { so_status: val(value), ...more });
    const v = views({
      reports: [{
        name: 'Воронка заказов', about: 'Сколько заказов дошло до сборки, отправки и получения, и где они теряются', roles: ['manager', 'owner'],
        config: report('base', 'bases.orders', { view: 'funnel', funnel: { field: 'so_status', stages: ['new', 'pack', 'sent', 'done'] } }),
      }],
      sections: [{
        name: 'Работа с заказами', icon: 'shopping-cart', roles: ['manager', 'packer', 'owner'],
        blocks: [
          show('today', 'third', 'Новых сегодня', report('base', 'bases.orders', { view: 'number', compare: 'prev', period: period('today'), measures: [count('n', 'Заказов')] })),
          show('sum', 'third', 'Сумма за месяц', report('base', 'bases.orders', { view: 'number', compare: 'prev', measures: [calc('sum', 'Сумма', 'sum', 'so_sum')] })),
          buttons('go', 'third', 'Начать', 'processes.purchase'),
          rows('board', 'full', 'Заказы по статусам', 'bases.orders', 'board', 'so_status', ['so_what', 'so_sum', 'so_address']),
          show('days', 'full', 'Заказы по дням', report('base', 'bases.orders', { view: 'line', compare: 'prev', groups: [by('@created', 'day')], measures: [count('n', 'Заказы')] })),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, ...categories('sales', 'purchases') },
      roles: {
        ...roles('manager', 'packer', 'owner'),
      },
      bases: {
        ...CORE.bases, clients: clientBase(shopClients), goods: goodsBase(shopGoods),
        orders: { ...base('Заказы', 'shopping-cart', 'Новая строка сразу запускает обработку', shopOrders), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'so_status' } } } },
      },
      inbox: INBOX,
      kinds: { orders: { name: 'Заказы и склад', icon: 'shopping-cart', color: 'orange', about: 'От заказа до доставки и закупки' } },
      processes: {
        order: process({
          group: 'sales', gain: 'Каждый заказ доходит до покупателя: менеджер подтверждает, склад собирает, а оплата сама попадает в финансы.',
          name: 'Обработка заказа', about: 'Запускается сама, когда появился заказ.', icon: 'shopping-cart', kind: 'orders',
          def: def({
            start: onCreate('orders'), title: 'Заказ: {{row.so_what}}',
            steps: [
              // Заказ без статуса на доске попал бы в «Не заполнено».
              condition('or_fresh', 'Статус не указан?', branch('or_fresh_yes', 'Да', all(when('row.so_status', 'empty')), status('or_new', 'new')), branch('or_fresh_no', 'Нет', null)),
              task('or_call', role('manager'), 'подтверждает заказ с клиентом', hours(2), [
                field('or_answer', 'Что решили', 'list', { ...must, options: [choice('yes', 'Клиент подтвердил', 'green'), choice('no', 'Клиент отказался', 'red')] }), field('or_wish', 'Пожелания', 'long'),
              ], { late: 'lead' }),
              condition('or_ok', 'Клиент подтвердил?',
                branch('or_yes', 'Да', all(when('data.or_answer', 'eq', 'yes'))),
                branch('or_no', 'Нет', null, status('or_cancel', 'cancel'), end('or_end', 'Клиент отказался'))),
              status('or_packing', 'pack'),
              task('or_pack', role('packer'), 'собирает и отправляет заказ «{{row.so_what}}»', workdays(1), [field('or_track', 'Номер отправления', 'text'), field('or_photo', 'Фото посылки', 'file')], { late: 'lead', watchers: ['roles.manager'] }),
              status('or_sent', 'sent', { so_track: ref('data.or_track') }),
              task('or_paid', role('manager'), 'убеждается, что заказ получен и оплачен', workdays(5), [field('or_note', 'Комментарий', 'text')]),
              status('or_done', 'done'),
              money('or_income', 'income', 'categories.sales', ACCOUNT, ref('row.so_sum'), 'Заказ: {{row.so_what}}'),
            ],
          }),
        }, bases),
        purchase: { ...(recipe(supply, 'purchase').purchase as object), kind: 'kinds.orders' },
      },
      rights: {
        manager: { ...v.rights('manager'), bases: { clients: work, orders: work, goods: look }, kinds: { orders: run('all') } },
        packer: { ...v.rights('packer'), bases: { orders: look, clients: nameOnly, goods: { ...work, create: false } }, kinds: { orders: run('own') } },
        owner: { ...v.rights('owner', true), caps: [...FINANCE, 'finance_settings', 'finance_close', 'payroll_approve', 'reports'], bases: { clients: keep, orders: keep, goods: keep, staff: look }, kinds: { orders: lead } },
      },
    };
  },
};

// ——— Агентство ———

const agClients = clients(client.contact, field('ag_state', 'На каком этапе', 'list', { options: [choice('talks', 'Переговоры', 'gold'), choice('works', 'Работаем', 'green'), choice('past', 'Завершили', 'slate')] }), client.from);
const agProjects: FieldDef[] = [
  field('ap_name', 'Проект', 'text', must), field('ap_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('ap_manager', 'Ведёт', 'user'), field('ap_budget', 'Бюджет', 'money'), field('ap_until', 'Сдать до', 'date'),
  field('ap_status', 'Статус', 'list', { options: [choice('plan', 'Готовим', 'slate'), choice('work', 'В работе', 'blue'), choice('review', 'На согласовании', 'gold'), choice('done', 'Сдан', 'green')] }),
  field('ap_files', 'Файлы', 'file'),
];
export const agency: Builtin = {
  id: 'agency', icon: 'briefcase', name: 'Агентство: клиенты и проекты',
  about: 'Клиенты, проекты и задачи по ним. Менеджер ставит задачу, специалист сдаёт результат, менеджер принимает. Счёт клиенту доводят до оплаты, и она попадает в финансы.',
  group: 'service', words: 'маркетинг реклама смм сайт программа айти it дизайн интерьер архитектор видео продакшен консалтинг студия',
  fits: ['Маркетинг и реклама', 'Разработка сайтов и программ', 'Дизайн-студия', 'Архитектор и дизайн интерьера', 'Видео и продакшен', 'Консалтинг'],
  lacks: 'Часы по задачам здесь не считаются, а счёт клиенту отправляют сами. Договор и акт добавит шаблон «Заказы и документы».', later: ['mail', 'telegram'], was: ['roles.head'],
  parts() {
    const bases = { clients: agClients, projects: agProjects };
    const project = field('project', 'Проект', 'link', { ...must, linkBaseId: 'bases.projects' });
    const v = views({
      reports: [{
        name: 'Проекты по менеджерам', about: 'Сколько проектов ведёт каждый и на какую сумму', roles: ['manager', 'owner'],
        config: report('base', 'bases.projects', { view: 'table', period: period('all'), groups: [by('ap_manager'), by('ap_status')], limit: 50, measures: [count('n', 'Проектов'), calc('sum', 'Бюджет', 'sum', 'ap_budget')] }),
      }],
      sections: [{
        name: 'Проекты сейчас', icon: 'briefcase', roles: ['manager', 'maker', 'owner'],
        blocks: [
          tasks('half'), buttons('go', 'half', 'Начать', 'processes.project_task', 'processes.invoice'), rows('board', 'full', 'Проекты по статусам', 'bases.projects', 'board', 'ap_status', ['ap_name', 'ap_client', 'ap_until']),
          rows('dates', 'full', 'Сроки', 'bases.projects', 'calendar', 'ap_until'),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, projects: { name: 'Оплата проектов', kind: 'income' }, contractors: { name: 'Подрядчики', kind: 'expense' } },
      roles: {
        manager: { ...ROLES.manager, about: 'Ведёт клиентов, ставит и принимает задачи' }, ...roles('maker', 'owner'),
      },
      bases: {
        ...CORE.bases, clients: clientBase(agClients, 'Для кого работаем и на каком этапе договорённости'),
        projects: { ...base('Проекты', 'briefcase', 'Что делаем, для кого и к какому сроку', agProjects), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ap_status' } }, sroki: { name: 'Сроки', type: 'calendar', config: { sort: [], columns: [], dateField: 'ap_until' } } } },
      },
      inbox: INBOX,
      kinds: { projects: { name: 'Проекты', icon: 'briefcase', color: 'blue', about: 'Задачи по проектам и счета клиентам' } },
      processes: {
        project_task: process({
          group: 'tasks', name: 'Задача по проекту', about: 'Менеджер поручает работу специалисту и принимает результат или возвращает на доработку.', icon: 'clipboard-check', kind: 'projects',
          def: def({
            title: '{{data.project}}: {{data.tk_what}}', form: [project, field('tk_who', 'Кому', 'user', must), field('tk_what', 'Что сделать', 'text', must), field('tk_about', 'Подробности', 'long'), field('tk_files', 'Файлы', 'file')],
            steps: [
              task('tk_do', person('data.tk_who'), 'делает: {{data.tk_what}}', workdays(3), [field('tk_result', 'Что сделано', 'long', must), field('tk_done', 'Файлы с результатом', 'file')], { late: 'lead' }),
              approval('tk_accept', starter, 'принимает результат', workdays(1), 'tk_do'),
              notify('tk_tell', person('data.tk_who'), 'Работа принята: {{data.tk_what}}'),
            ],
          }),
        }, bases),
        invoice: process({
          group: 'money', gain: 'Счёт не зависнет: согласовали, отправили, дождались денег, и доход записан.',
          name: 'Счёт клиенту', about: 'От выставления счёта до оплаты.', icon: 'receipt', kind: 'projects',
          def: def({
            title: 'Счёт: {{data.project}}', form: [project, field('iv_sum', 'Сумма', 'money', must), field('iv_for', 'За что', 'text', must)],
            steps: [
              approval('iv_ok', role('owner'), 'согласует счёт на {{data.iv_sum}}', workdays(1)),
              task('iv_send', starter, 'отправляет счёт клиенту', workdays(1), [field('iv_file', 'Счёт⟨документ⟩', 'file')]),
              task('iv_paid', role('owner'), 'отмечает, что оплата пришла', workdays(10), [field('iv_doc', 'Подтверждение оплаты', 'file')]),
              money('iv_money', 'income', 'categories.projects', ACCOUNT, ref('data.iv_sum'), '{{data.project}}: {{data.iv_for}}'),
              notify('iv_tell', starter, 'Оплата по проекту «{{data.project}}» пришла'),
            ],
          }),
        }, bases),
      },
      rights: {
        manager: { ...v.rights('manager'), bases: { clients: work, projects: work }, kinds: { projects: run('all') } },
        maker: { ...v.rights('maker'), bases: { projects: look, clients: nameOnly }, kinds: { projects: run('own') } },
        owner: { ...v.rights('owner', true), caps: [...FINANCE, 'finance_settings', 'finance_close', 'payroll_approve', 'reports'], bases: { clients: keep, projects: keep, staff: look }, kinds: { projects: lead } },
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
      roles: { helper: { name: 'Помощник', color: 'teal', about: 'Видит дела и контакты, деньги не видит', hireable: true } },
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
