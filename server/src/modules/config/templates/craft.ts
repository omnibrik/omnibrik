// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Мастерская с прокатом и обмен валют: два живых дела, собранные с нуля обычными кирпичами конструктора.
import type { FieldDef } from '@crm/shared/fields';
import { paperSample } from '@crm/shared/paper-samples';
import type { PaperDef, PaperWorld } from '@crm/shared/papers';
import { emptyDef, type ApprovalStep, type Executor, type Operand, type PaperStep, type ProcessDef, type Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { all, approval, branch, choice, CLEAR, condition, end, field, hours, issue, minutes, money, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { client, clientBase, CLIENTS, clients, INBOX, nameOnly, ROLES } from './common.ts';
import { base, CORE, keep, lead, look, own, over, process, role, run, views, work, type Builtin } from './kit.ts';
import { weekly } from '../recipes/steps.ts';

const def = (d: Partial<ProcessDef>): ProcessDef => ({ ...emptyDef(), ...d });
const buttons = (title: string, ...processIds: string[]): Block => ({ id: 'go', kind: 'start', width: 'half', title, processIds });
const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', fieldId: string | null, columns: string[] = [], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: fieldId, columns, filter });
const outside = (label: string): Executor => ({ kind: 'external', label });
const board = (fieldId: string) => ({ board: { name: 'Доска', type: 'board', config: { sort: [], filter: all(), columns: [], dateField: null, boardField: fieldId } } });
const calendar = (fieldId: string) => ({ calendar: { name: 'Календарь', type: 'calendar', config: { sort: [], filter: all(), columns: [], dateField: fieldId, boardField: null } } });
/** Подтверждение с двумя ветками: после согласия заявка идёт дальше, после отказа закрывается своими шагами. */
const decide = (step: ApprovalStep, yes: Step[], no: Step[]): ApprovalStep => ({ ...step, branches: [branch(`${step.id}_yes`, 'Подтверждено', null, ...yes), branch(`${step.id}_no`, 'Отказ', null, ...no)] });
const FINANCE = ['finance_view', 'finance_operate', 'reports', 'motivation'];
/** Час записи берётся из поля базы: общая занятость у ссылки и у самой базы. */
const sameTime = (same: string): Partial<FieldDef> => ({ ...must, slot: { ...newSlot(), same } });
const visitTime = (rules: Partial<SlotRules>): Partial<FieldDef> => ({ slot: { ...newSlot(), ...rules } });

// ——— Мастерская и прокат ———

const BIKES = 'bases.ws_bikes';
const REPAIRS = 'bases.ws_repairs';
const workshopBases: Record<string, FieldDef[]> = {
  clients: clients(client.from),
  ws_bikes: [
    field('wb_name', 'Название', 'text', must), field('wb_code', 'Инвентарный номер', 'text', { unique: true }), field('wb_price', 'Цена за день', 'money', must),
    field('wb_status', 'Статус', 'list', { ...must, initial: { value: 'free' }, options: [choice('free', 'Свободен', 'green'), choice('rent', 'В прокате', 'blue'), choice('repair', 'В ремонте', 'orange')] }),
    field('wb_back', 'Вернуть до', 'date', { hint: 'Ставит процесс «Прокат»' }), field('wb_client', 'У кого сейчас', 'link', { linkBaseId: CLIENTS, hint: 'Ставит процесс «Прокат»' }),
  ],
  ws_repairs: [
    field('wr_name', 'Ремонт', 'text', must), field('wr_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('wr_broken', 'Что сломалось', 'long'), field('wr_todo', 'Что нужно сделать', 'long'), field('wr_price', 'Цена', 'money'),
    field('wr_master', 'Мастер', 'user', { people: { roles: ['roles.master'] } }),
    field('wr_status', 'Статус', 'list', { options: [choice('new', 'Принят', 'slate'), choice('ask', 'Ждёт согласия', 'gold'), choice('work', 'В работе', 'blue'), choice('ready', 'Готов', 'green'), choice('out', 'Выдан', 'teal'), choice('refused', 'Клиент отказался', 'red')] }),
  ],
  ws_visits: [field('wv_name', 'Имя', 'text', must), field('wv_phone', 'Телефон', 'phone'), field('wv_time', 'Время', 'datetime', visitTime({ minutes: 30 }))],
};
const invoice = (() => {
  const names: Record<string, string> = { clients: 'Клиенты', ws_bikes: 'Велосипеды', ws_repairs: 'Ремонты', ws_visits: 'Записи на осмотр' };
  const world: PaperWorld = {
    base: (id) => workshopBases[id.slice(6)], baseName: (id) => names[id.slice(6)], titleField: (id) => workshopBases[id.slice(6)]?.[0].id, bases: () => Object.entries(names).map(([key, name]) => ({ id: `bases.${key}`, name })), process: () => undefined,
    our: [field('full_name', 'Полное название', 'text'), field('tax_id', 'Налоговый номер', 'text'), field('address', 'Адрес', 'long'), field('bank', 'Банковские реквизиты', 'long')],
  };
  return (): PaperDef => ({ ...paperSample('invoice', { kind: 'base', baseId: REPAIRS }, world), word: null });
})();
const paperStep = (id: string, paperId: string, row: string, name: string): PaperStep => ({ id, kind: 'paper', paperId, row, format: 'pdf', field: field(`${id}_file`, name, 'file'), rowField: null, consent: null });

export const workshop: Builtin = {
  id: 'workshop', icon: 'wrench', name: 'Мастерская и прокат',
  about: 'Ремонт с согласием клиента по ссылке и прокат по дням, на примере велосипедов. Выдать можно только свободный. Ремонт заканчивает тот мастер, который осматривал. Клиент отказался: статус меняется сам, и приёмщик узнаёт об этом. Запись на осмотр по ссылке, счёт, оплата и процент мастеру.',
  group: 'craft', words: 'ремонт сервис починка аренда прокат велосипед велик самокат мото техника инструмент телефон ноутбук бытовая техника',
  fits: ['Прокат и ремонт велосипедов', 'Аренда инструмента и техники', 'Ремонт телефонов и техники', 'Прокат лыж и снаряжения'],
  lacks: 'Склада запчастей здесь нет, для него есть шаблон «Склад». Залог только записывают, банк его не держит. Названия «Велосипеды» и «Ремонты» поменяйте на свои.', later: ['mail', 'telegram', 'sms'],
  // Вместо него два шаблона: «Сервисный центр» и «Прокат». Этот видят только те, кто его уже ставил.
  hidden: 'bases.ws_bikes', was: ['bases.ws_clients', 'roles.ws_master'],
  parts() {
    const master = role('master');
    const desk = role('ws_desk');
    const bike = (id: string, set: Parameters<typeof record>[4]) => record(id, 'update', BIKES, 'ref:data.rn_bike', set);
    /** Велосипед вернули: он больше ни у кого, и ждать его не нужно. */
    const returned = { wb_client: CLEAR, wb_back: CLEAR } as const;
    const repair = (id: string, set: Record<string, Operand>) => record(id, 'update', REPAIRS, 'step:rp_card', set);
    const income = only(is('type', 'eq', 'income'));
    const v = views({
      reports: [{
        name: 'Ремонты по мастерам', about: 'Сколько велосипедов починил каждый и на какую сумму', roles: ['ws_manager'],
        config: report('base', REPAIRS, { view: 'rating', period: period('month'), filter: only(is('wr_status', 'eq', 'out')), groups: [by('wr_master')], measures: [calc('sum', 'На сумму', 'sum', 'wr_price'), count('n', 'Ремонтов')] }),
      }],
      sections: [{
        name: 'Мастерская', icon: 'wrench', roles: ['master', 'ws_desk', 'ws_manager'],
        blocks: [
          buttons('Начать', 'processes.ws_repair', 'processes.ws_rent'), tasks,
          show('free', 'third', 'Свободно для проката', report('base', BIKES, { view: 'number', period: period('all'), filter: only(is('wb_status', 'eq', 'free')), measures: [count('n', 'Велосипедов')] })),
          show('ready', 'third', 'Готово к выдаче', report('base', REPAIRS, { view: 'number', period: period('all'), filter: only(is('wr_status', 'eq', 'ready')), measures: [count('n', 'Ремонтов')] })),
          show('paid', 'third', 'Ремонты за месяц', report('base', REPAIRS, { view: 'number', compare: 'prev', filter: only(is('wr_status', 'eq', 'out')), measures: [calc('sum', 'Сумма', 'sum', 'wr_price')] })),
          rows('repairs', 'Ремонты', REPAIRS, 'board', 'wr_status', ['wr_name', 'wr_client', 'wr_master', 'wr_price']), rows('bikes', 'Велосипеды', BIKES, 'table', null), weekly(rows('visits', 'Записи на осмотр', 'bases.ws_visits', 'calendar', 'wv_time')),
        ],
      }, {
        name: 'Обзор', icon: 'layout-dashboard', roles: ['ws_manager'],
        blocks: [
          show('income', 'third', 'Выручка', report('operations', null, { view: 'number', compare: 'prev', filter: income, measures: [calc('sum', 'Выручка', 'sum', 'amount')] })),
          show('closed', 'third', 'Закрыто ремонтов', report('requests', 'processes.ws_repair', { view: 'number', compare: 'prev', period: period('month', 'finished'), filter: only(is('status', 'eq', 'done')), measures: [count('n', 'Закрыто ремонтов')] })),
          show('now', 'third', 'Сейчас в работе', report('requests', null, { view: 'number', period: period('all'), filter: only(is('status', 'in', ['active', 'error'])), measures: [count('n', 'Сейчас в работе')] })),
          show('byDay', 'half', 'Выручка по дням', report('operations', null, { view: 'line', groups: [by('date', 'day')], filter: income, measures: [calc('sum', 'Выручка', 'sum', 'amount')] })),
          show('people', 'half', 'Кто сколько сделал', report('tasks', null, {
            view: 'rating', compare: 'prev', period: period('month', 'done'), groups: [by('doer')], limit: 5, filter: only(is('status', 'in', ['done', 'rejected'])),
            measures: [count('done', 'Сделано'), count('late', 'Просрочено', only(is('late', 'eq', true)), 'down')],
          })),
          rows('repairs', 'Ремонты', REPAIRS, 'board', 'wr_status', ['wr_name', 'wr_client', 'wr_master', 'wr_price']),
          show('expenses', 'half', 'Расходы по статьям', report('operations', null, { view: 'shares', groups: [by('category')], filter: only(is('type', 'eq', 'expense')), measures: [calc('sum', 'Расходы', 'sum', 'amount', undefined, 'down')] })),
          { id: 'duty', kind: 'duty', width: 'half', title: '', scope: 'all' },
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, ws_rent: { name: 'Прокат', kind: 'income' }, ws_repair: { name: 'Ремонт', kind: 'income' } },
      accounts: { ...CORE.accounts, ws_cash: { name: 'Касса мастерской', kind: 'cash' } },
      roles: {
        master: { ...ROLES.master, about: 'Осматривает, называет цену и чинит' }, ws_desk: { name: 'Приёмщик', color: 'blue', about: 'Принимает и выдаёт велосипеды, общается с клиентами', hireable: true },
        ws_manager: { name: 'Управляющий мастерской', color: 'gold', about: 'Следит за работой и деньгами', hireable: true },
      },
      bases: {
        ...CORE.bases, clients: clientBase(workshopBases.clients, 'Кто чинит и берёт напрокат'), ws_bikes: base('Велосипеды', 'tag', 'Что даём напрокат', workshopBases.ws_bikes),
        ws_repairs: { ...base('Ремонты', 'wrench', 'Каждый ремонт от приёма до выдачи', workshopBases.ws_repairs), views: board('wr_status') }, ws_visits: { ...base('Записи на осмотр', 'calendar', 'Клиент записывается сам по ссылке', workshopBases.ws_visits), views: calendar('wv_time') },
      },
      inbox: INBOX,
      kinds: { workshop: { name: 'Мастерская', icon: 'wrench', color: 'teal', about: 'Ремонт, прокат и запись на осмотр' } },
      papers: { ws_invoice: { name: 'Счёт за ремонт', about: 'Создаёт процесс «Ремонт», когда мастер закончил', icon: 'receipt', ...invoice() } },
      gradeLines: { ws_masters: { name: 'Мастера', about: 'Чем выше уровень, тем больше процент с ремонта', role: 'roles.master' } },
      grades: { ws_master_1: { name: 'Мастер', line: 'gradeLines.ws_masters' }, ws_master_2: { name: 'Старший мастер', line: 'gradeLines.ws_masters', color: 'gold' } },
      commissionRules: {
        ws_percent: { name: 'Процент мастеру', active: false, processes: ['processes.ws_repair'], who: 'step', steps: ['rp_fix'], how: 'percent', of: ['data.rp_price'], line: 'gradeLines.ws_masters' },
      },
      processes: {
        ws_repair: process({
          group: 'sales', gain: 'Клиент заранее согласен с ценой, а мастер, приёмщик и касса видят, где сейчас вещь.',
          name: 'Ремонт', about: 'Мастер осматривает и называет цену, клиент соглашается по ссылке, тот же мастер чинит.', icon: 'wrench', kind: 'workshop',
          def: def({
            title: 'Ремонт: {{data.rp_client.cl_name}}',
            form: [field('rp_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('rp_broken', 'Что сломалось', 'long', must)],
            steps: [
              record('rp_card', 'create', REPAIRS, 'source', { wr_name: { expr: 'текст("Ремонт № "; {req.no})' }, wr_client: ref('data.rp_client'), wr_broken: ref('data.rp_broken'), wr_status: val('new') }),
              task('rp_look', master, 'осматривает велосипед и называет цену', hours(8), [field('rp_price', 'Цена ремонта', 'money', must), field('rp_todo', 'Что нужно сделать', 'long', must)]),
              repair('rp_ask', { wr_status: val('ask'), wr_price: ref('data.rp_price'), wr_todo: ref('data.rp_todo'), wr_master: ref('step.rp_look.@by') }),
              decide(approval('rp_agree', outside('Клиент'), 'Ремонт стоит {{data.rp_price}}. Нужно сделать: {{data.rp_todo}}. Согласны?', hours(48)), [], [
                repair('rp_refused', { wr_status: val('refused') }), notify('rp_tell', desk, 'Клиент {{data.rp_client.cl_name}} отказался от ремонта. Верните велосипед'),
              ]),
              repair('rp_work', { wr_status: val('work') }),
              task('rp_fix', { kind: 'ref', ref: 'step.rp_look.@by', otherwise: { kind: 'role', roleId: 'roles.master', team: 'any' } }, 'чинит: {{data.rp_todo}}', workdays(2)),
              repair('rp_ready', { wr_status: val('ready') }), paperStep('rp_invoice', 'papers.ws_invoice', 'step.rp_card.rowId', 'Счёт'),
              task('rp_hand', desk, 'берёт {{data.rp_price}} и отдаёт велосипед', workdays(5)),
              money('rp_money', 'income', 'categories.ws_repair', 'accounts.ws_cash', ref('data.rp_price'), 'Ремонт № {{req.no}}'), repair('rp_out', { wr_status: val('out') }),
            ],
          }),
        }, bases()),
        ws_rent: process({
          group: 'sales', gain: 'Одну и ту же вещь двоим не выдадут, а о сроке возврата помнит система.',
          name: 'Прокат', about: 'Выбрать можно только свободный велосипед. Двое один и тот же не возьмут.', icon: 'key', kind: 'workshop',
          def: def({
            title: '{{data.rn_bike.wb_name}}: {{data.rn_client.cl_name}}',
            form: [
              field('rn_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('rn_bike', 'Велосипед', 'link', { ...must, linkBaseId: BIKES, where: all(when('wb_status', 'eq', 'free')) }),
              field('rn_days', 'На сколько дней', 'number', { ...must, default: val(1) }),
            ],
            steps: [
              bike('rn_take', { wb_status: val('rent'), wb_client: ref('data.rn_client'), wb_back: { expr: 'плюсдней(сегодня(); макс({data.rn_days}; 1))' } }), { id: 'rn_count', kind: 'calc', field: field('rn_sum', 'Сумма проката', 'money'), expr: '{data.rn_bike.wb_price} * макс({data.rn_days}; 1)' },
              task('rn_give', desk, 'берёт {{data.rn_sum}} и залог, выдаёт велосипед', hours(1), [field('rn_deposit', 'Залог', 'money')]), money('rn_money', 'income', 'categories.ws_rent', 'accounts.ws_cash', ref('data.rn_sum'), 'Прокат: {{data.rn_bike.wb_name}}'),
              task('rn_back', desk, 'принимает велосипед и возвращает залог', hours(1), [field('rn_state', 'Состояние', 'list', { ...must, options: [choice('good', 'Цел', 'green'), choice('broken', 'Нужен ремонт', 'red')] })], { due: { ref: 'data.rn_bike.wb_back' } }),
              condition('rn_check', 'Велосипед цел?', branch('rn_good', 'Да', all(when('data.rn_state', 'eq', 'good'))), branch('rn_broken', 'Нет', null, bike('rn_stop', { wb_status: val('repair'), ...returned }), task('rn_fix', master, 'чинит {{data.rn_bike.wb_name}} после проката', workdays(2)))),
              bike('rn_free', { wb_status: val('free'), ...returned }),
            ],
          }),
        }, bases()),
        ws_remind: process({
          group: 'visits', name: 'Напомнить о возврате', about: 'Утром в день возврата приёмщик узнаёт, кто и что должен вернуть.', icon: 'bell', kind: 'workshop',
          def: def({ start: { kind: 'date', baseId: BIKES, field: 'wb_back', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', filter: all(when('wb_status', 'eq', 'rent')) }, title: 'Возврат: {{row.wb_name}}', steps: [notify('rm_tell', desk, 'Сегодня вернут {{row.wb_name}}: {{row.wb_client.cl_name}}, {{row.wb_client.cl_phone}}')] }),
        }, bases()),
        ws_visit: process({
          group: 'visits', name: 'Запись на осмотр', about: 'Клиент открывает ссылку и выбирает свободное время.', icon: 'calendar', kind: 'workshop',
          def: def({
            start: { kind: 'link' }, title: 'Осмотр: {{data.vs_name}}', form: [field('vs_name', 'Как вас зовут', 'text', must), field('vs_phone', 'Телефон', 'phone', must), field('vs_time', 'Когда удобно', 'datetime', sameTime('bases.ws_visits.wv_time'))],
            steps: [record('vs_card', 'create', 'bases.ws_visits', 'source', { wv_name: ref('data.vs_name'), wv_phone: ref('data.vs_phone'), wv_time: ref('data.vs_time') }), notify('vs_tell', desk, 'Новая запись: {{data.vs_name}}, {{data.vs_time}}'), end('vs_end', 'Вы записаны', 'ok')],
          }),
        }, bases()),
      },
      rights: {
        master: { ...v.rights('master'), bases: { clients: nameOnly, ws_bikes: look, ws_repairs: look }, kinds: { workshop: { ...run('own'), start: false } } },
        ws_desk: { ...v.rights('ws_desk'), bases: { clients: work, ws_bikes: work, ws_repairs: look, ws_visits: work }, kinds: { workshop: run('all') } },
        ws_manager: { ...v.rights('ws_manager'), caps: [...FINANCE, 'payroll_prepare', 'schedule', 'time', 'news', 'knowledge'], bases: { clients: keep, ws_bikes: keep, ws_repairs: keep, ws_visits: keep, staff: look }, kinds: { workshop: lead } },
      },
    };
  },
};
function bases(): Record<string, FieldDef[]> {
  return { ...workshopBases, ...exchangeBases };
}

// ——— Обмен валют ———

const DEALS = 'bases.ex_deals';
const ACCOUNTS = 'bases.ex_accounts';
const exchangeBases: Record<string, FieldDef[]> = {
  ex_buyers: [
    field('eb_name', 'Имя', 'text', must), field('eb_phone', 'Телефон', 'phone', { personal: true }), field('eb_email', 'Почта', 'email', { personal: true }),
    field('eb_trust', 'Доверие', 'list', { ...must, initial: { value: 'new' }, options: [choice('new', 'Новый', 'slate'), choice('ok', 'Проверен', 'green'), choice('stop', 'Не работаем', 'red')] }),
  ],
  ex_accounts: [
    field('ea_name', 'Название', 'text', { ...must, unique: true }), field('ea_bank', 'Банк', 'text'), field('ea_number', 'Номер счёта', 'secret', must),
    field('ea_status', 'Статус', 'list', { ...must, initial: { value: 'new' }, options: [choice('new', 'Новый', 'slate'), choice('active', 'Работает', 'green'), choice('busy', 'Занят', 'gold'), choice('bad', 'Не прошёл проверку', 'red')] }),
    field('ea_again', 'Проверить снова', 'date'), field('ea_note', 'Заметка проверки', 'long'),
  ],
  ex_deals: [
    field('ed_name', 'Сделка', 'text', must), field('ed_buyer', 'Покупатель', 'link', { linkBaseId: 'bases.ex_buyers' }), field('ed_amount', 'Продаём', 'money', { currency: 'USDT' }), field('ed_rate', 'Курс', 'number'), field('ed_sum', 'К оплате', 'money'),
    field('ed_manager', 'Кто ведёт', 'user'), field('ed_account', 'Куда платят', 'link', { linkBaseId: ACCOUNTS }),
    field('ed_status', 'Статус', 'list', { options: [choice('ask', 'Ждёт согласия', 'slate'), choice('pay', 'Ждёт оплаты', 'gold'), choice('done', 'Закрыта', 'green'), choice('dispute', 'Спор', 'red'), choice('cancel', 'Отменена', 'brown')] }),
  ],
  ex_meets: [field('em_name', 'Имя', 'text', must), field('em_phone', 'Телефон', 'phone'), field('em_time', 'Время', 'datetime', visitTime({ minutes: 30, ahead: 14 }))],
};

export const exchange: Builtin = {
  id: 'exchange', icon: 'coins', name: 'Обмен валют',
  about: 'Продажа USDT за деньги: курс, согласие и оплата покупателя по ссылке, проверка поступления, споры. Счета для оплаты сначала проверяет отдельный человек, занятый счёт второй сделке не достаётся. Крупную сделку согласует старший. Процент менеджеру по его уровню посчитается сам, если вы его назначите.',
  group: 'service', words: 'обменник криптовалюта usdt биткоин валюта курс p2p',
  fits: ['Обмен криптовалюты', 'Обмен наличной валюты'], lacks: 'Для обмена валют во многих странах нужно разрешение: узнайте про своё до начала работы. Курс вписывают руками, проверку покупателей по закону вашей страны добавляете сами.', later: ['mail', 'telegram', 'sms'],
  parts() {
    const senior = role('ex_senior');
    const checker = role('ex_checker');
    const deal = (id: string, status: string, more: Record<string, Operand> = {}) => record(id, 'update', DEALS, 'step:dl_card', { ed_status: val(status), ...more });
    const account = (id: string, status: string) => record(id, 'update', ACCOUNTS, 'issued', { ea_status: val(status) });
    const checked = (id: string) => field(id, 'Платёж дошёл', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет', 'red')] });
    const month: Operand = { expr: 'плюсдней(сегодня(); 30)' };
    const closed = only(is('ed_status', 'eq', 'done'));
    const v = views({
      reports: [
        { name: 'Сделки по менеджерам', about: 'Сколько закрыл каждый и на какую сумму', roles: ['ex_senior', 'ex_head'], config: report('base', DEALS, { view: 'rating', period: period('month'), filter: closed, groups: [by('ed_manager')], measures: [calc('sum', 'Оборот', 'sum', 'ed_sum'), count('n', 'Сделок')] }) },
        { name: 'Оборот по дням', about: 'Закрытые сделки за последние тридцать дней', roles: ['ex_head'], config: report('base', DEALS, { view: 'bars', period: period('days30'), filter: closed, groups: [by('@created', 'day')], measures: [calc('sum', 'Оборот', 'sum', 'ed_sum')] }) },
      ],
      sections: [{
        name: 'Обмен', icon: 'coins', roles: ['ex_manager', 'ex_senior', 'ex_head'],
        blocks: [buttons('Новая сделка', 'processes.ex_deal'), tasks, rows('deals', 'Сделки', DEALS, 'board', 'ed_status', ['ed_buyer', 'ed_sum', 'ed_manager']), weekly(rows('meets', 'Встречи', 'bases.ex_meets', 'calendar', 'em_time'))],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, currencies: { USDT: {} },
      categories: { ...CORE.categories, ex_sale: { name: 'Продажа валюты', kind: 'income' }, ex_sold: { name: 'Отдали покупателю', kind: 'expense' } },
      accounts: { ...CORE.accounts, ex_wallet: { name: 'Кошелёк USDT', kind: 'wallet', currency: 'USDT' } },
      teams: { ex_shift_a: { name: 'Смена А' }, ex_shift_b: { name: 'Смена Б' } },
      roles: {
        ex_manager: { name: 'Менеджер обмена', color: 'blue', about: 'Ведёт сделки с покупателями', hireable: true }, ex_checker: { name: 'Проверяющий счета', color: 'violet', about: 'Делает пробный платёж до того, как счёт дадут покупателю', hireable: true },
        ex_senior: { name: 'Старший обмена', color: 'gold', about: 'Согласует крупные сделки и решает споры', hireable: true }, ex_head: { name: 'Руководитель обмена', color: 'teal', about: 'Следит за деньгами и людьми', hireable: true },
      },
      bases: {
        ...CORE.bases, ex_buyers: base('Покупатели', 'users', 'С кем меняем', exchangeBases.ex_buyers), ex_accounts: { ...base('Счета для оплаты', 'credit-card', 'Куда платят покупатели', exchangeBases.ex_accounts), views: board('ea_status') },
        ex_deals: { ...base('Сделки', 'arrow-left-right', 'Все обмены', exchangeBases.ex_deals), views: board('ed_status') }, ex_meets: base('Встречи', 'calendar', 'Новые покупатели записываются сами по ссылке', exchangeBases.ex_meets),
      },
      kinds: { ex_deals: { name: 'Сделки', icon: 'arrow-left-right', color: 'teal', about: 'Обмен и запись на встречу' }, ex_accounts: { name: 'Счета для оплаты', icon: 'credit-card', color: 'violet', about: 'Проверка до работы и каждый месяц' } },
      gradeLines: { ex_managers: { name: 'Менеджеры обмена', about: 'Чем выше уровень, тем больше может быть процент со сделки. Впишите его в «Правилах комиссий» и включите правило: пока ничего не начисляется', role: 'roles.ex_manager' } },
      grades: { ex_grade_1: { name: 'Младший менеджер', line: 'gradeLines.ex_managers' }, ex_grade_2: { name: 'Менеджер', line: 'gradeLines.ex_managers', color: 'blue' }, ex_grade_3: { name: 'Старший менеджер', line: 'gradeLines.ex_managers', color: 'gold' } },
      commissionRules: {
        ex_percent: { name: 'Процент за сделку', active: false, processes: ['processes.ex_deal'], who: 'starter', how: 'percent', of: ['data.dl_sum'], line: 'gradeLines.ex_managers' },
      },
      processes: {
        ex_deal: process({
          group: 'sales', name: 'Сделка', about: 'Курс, согласие покупателя, оплата на свободный счёт, проверка поступления и доход.', icon: 'arrow-left-right', kind: 'ex_deals',
          asks: { limit: { name: 'С какой суммы нужно согласие', hint: 'Ноль: согласовать каждую сделку', kind: 'money', at: over('dl_big') } },
          def: def({
            title: '{{data.dl_buyer.eb_name}}: {{data.dl_amount}}',
            form: [
              field('dl_buyer', 'Покупатель', 'link', { ...must, linkBaseId: 'bases.ex_buyers', where: all(when('eb_trust', 'ne', 'stop')), hint: 'Тех, с кем не работаем, в списке нет' }), field('dl_amount', 'Продаём', 'money', { ...must, currency: 'USDT' }),
              field('dl_rate', 'Курс', 'number', { ...must, hint: 'Сколько денег за 1 USDT' }),
            ],
            steps: [
              { id: 'dl_count', kind: 'calc', field: field('dl_sum', 'К оплате', 'money'), expr: '{data.dl_amount} * {data.dl_rate}' },
              condition('dl_big', 'Сделка крупная?', branch('dl_big_yes', 'Да', all(when('data.dl_sum', 'gte', 5000)), approval('dl_senior', senior, 'согласует крупную сделку на {{data.dl_sum}}', minutes(30))), branch('dl_big_no', 'Нет', null)),
              record('dl_card', 'create', DEALS, 'source', { ed_name: { expr: 'текст("Сделка № "; {req.no})' }, ed_buyer: ref('data.dl_buyer'), ed_amount: ref('data.dl_amount'), ed_rate: ref('data.dl_rate'), ed_sum: ref('data.dl_sum'), ed_manager: ref('req.starter'), ed_status: val('ask') }),
              decide(approval('dl_agree', outside('Покупатель'), 'Обмен: {{data.dl_amount}} за {{data.dl_sum}}. Согласны?', hours(2)), [], [deal('dl_refused', 'cancel'), notify('dl_tell', starter, 'Покупатель {{data.dl_buyer.eb_name}} отказался от обмена')]),
              issue('dl_account', ACCOUNTS, starter, all(when('ea_status', 'eq', 'active')), { perTake: 1, repeat: 'free', scope: [], order: 'old', returnHours: null, short: 'wait' }), account('dl_busy', 'busy'), deal('dl_wait', 'pay', { ed_account: ref('step.dl_account.rowId') }),
              task('dl_pay', outside('Покупатель'), 'Переведите {{data.dl_sum}} на счёт ниже и приложите чек', hours(2), [field('dl_check', 'Чек', 'file', must)], { reveal: ['step.dl_account.ea_number'] }),
              task('dl_money', starter, 'проверяет, пришли ли {{data.dl_sum}}', hours(1), [field('dl_came', 'Деньги пришли', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет, спор', 'red')] })], { late: 'lead' }),
              condition('dl_result', 'Деньги пришли?',
                branch('dl_came_yes', 'Да', all(when('data.dl_came', 'eq', 'yes'))),
                branch('dl_came_no', 'Спор', null, deal('dl_dispute', 'dispute'), decide(approval('dl_solve', senior, 'решает спор: деньги за сделку нашлись?', hours(4)), [], [deal('dl_cancel', 'cancel'), account('dl_back', 'active')]))),
              money('dl_income', 'income', 'categories.ex_sale', 'accounts.osnovnoy', ref('data.dl_sum'), 'Сделка № {{req.no}}'), money('dl_expense', 'expense', 'categories.ex_sold', 'accounts.ex_wallet', ref('data.dl_amount'), 'Сделка № {{req.no}}'), deal('dl_done', 'done'), account('dl_free', 'active'),
            ],
          }),
        }, bases()),
        ex_check: process({
          group: 'quality', name: 'Проверка счёта', about: 'Новый счёт попадает в работу только после пробного платежа.', icon: 'credit-card', kind: 'ex_accounts',
          def: def({
            start: { kind: 'row', baseId: ACCOUNTS, on: 'create', filter: all() }, title: 'Проверить: {{row.ea_name}}',
            steps: [
              task('ck_try', checker, 'делает пробный платёж на «{{row.ea_name}}»', hours(4), [checked('ck_result'), field('ck_note', 'Заметка', 'long')], { late: 'lead' }),
              condition('ck_what', 'Платёж дошёл?', branch('ck_yes', 'Да', all(when('data.ck_result', 'eq', 'yes')), record('ck_ok', 'update', ACCOUNTS, 'source', { ea_status: val('active'), ea_note: ref('data.ck_note'), ea_again: month })),
                branch('ck_no', 'Нет', null, record('ck_bad', 'update', ACCOUNTS, 'source', { ea_status: val('bad'), ea_note: ref('data.ck_note') }), notify('ck_tell', senior, 'Счёт «{{row.ea_name}}» не прошёл проверку'), end('ck_end', 'Не прошёл проверку'))),
            ],
          }),
        }, bases()),
        ex_recheck: process({
          group: 'quality', name: 'Повторная проверка счёта', about: 'Раз в месяц счёт проверяют ещё раз.', icon: 'repeat', kind: 'ex_accounts',
          def: def({
            start: { kind: 'date', baseId: ACCOUNTS, field: 'ea_again', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', filter: all(when('ea_status', 'eq', 'active')) }, title: 'Проверить снова: {{row.ea_name}}',
            steps: [
              task('rc_try', checker, 'повторяет пробный платёж на «{{row.ea_name}}»', workdays(1), [checked('rc_result')]),
              condition('rc_what', 'Платёж дошёл?', branch('rc_yes', 'Да', all(when('data.rc_result', 'eq', 'yes')), record('rc_ok', 'update', ACCOUNTS, 'source', { ea_again: month })),
                branch('rc_no', 'Нет', null, record('rc_bad', 'update', ACCOUNTS, 'source', { ea_status: val('bad') }), notify('rc_tell', senior, 'Счёт «{{row.ea_name}}» больше не принимает платежи'))),
            ],
          }),
        }, bases()),
        ex_meet: process({
          group: 'visits', name: 'Запись на встречу', about: 'Новый покупатель сам выбирает свободное время по ссылке.', icon: 'calendar', kind: 'ex_deals',
          def: def({
            start: { kind: 'link' }, title: 'Встреча: {{data.mt_name}}', form: [field('mt_name', 'Как вас зовут', 'text', must), field('mt_phone', 'Телефон', 'phone', must), field('mt_time', 'Когда удобно', 'datetime', sameTime('bases.ex_meets.em_time'))],
            steps: [record('mt_card', 'create', 'bases.ex_meets', 'source', { em_name: ref('data.mt_name'), em_phone: ref('data.mt_phone'), em_time: ref('data.mt_time') }), notify('mt_tell', senior, 'Новая встреча: {{data.mt_name}}, {{data.mt_time}}'), end('mt_end', 'Вы записаны', 'ok')],
          }),
        }, bases()),
      },
      rights: {
        ex_manager: { ...v.rights('ex_manager'), bases: { ex_buyers: work, ex_deals: { ...own, create: false, edit: 'none' }, ex_meets: work }, kinds: { ex_deals: run('own') } },
        ex_checker: { bases: { ex_accounts: { ...work, reveal: 'all' } }, kinds: { ex_accounts: { ...run('all'), start: false } } },
        ex_senior: { ...v.rights('ex_senior'), bases: { ex_buyers: keep, ex_deals: work, ex_accounts: work, ex_meets: work }, kinds: { ex_deals: run('all'), ex_accounts: run('all') } },
        ex_head: { ...v.rights('ex_head'), caps: FINANCE, bases: { ex_buyers: keep, ex_deals: keep, ex_accounts: keep, ex_meets: keep, staff: look }, kinds: { ex_deals: lead, ex_accounts: lead } },
      },
    };
  },
};
