// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Медицинский центр. Запись общая, своё здесь назначения: что врач назначил, до какого дня и сделал ли это пациент. Заключение и результаты видит только врач.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Step } from '@crm/shared/process';
import { by, count, is, only, period, report } from '@crm/shared/report-samples';
import type { ReportConfig } from '@crm/shared/report';
import type { BaseGrant } from '@crm/shared/rights';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { tell, unless } from '../recipes/steps.ts';
import { seenBy, visitClient, visitRecipes, type VisitOptions } from '../recipes/visits.ts';
import {
  categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, payments, REPORTS, roles, seen, service, serviceBase, services, visit, visitBase, VISITS, visits, visitTime,
} from './common.ts';
import { BOSS, day, earned, except, income, jobs, missed, month, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const ORDERS = 'bases.care_orders';
const patients = clients(client.health, client.born, client.parent, client.from, ...visitClient);
const list = services(service.open, service.who, service.share, service.again, service.prep);
const book = visits(
  visitTime({ by: 'vi_master', roles: ['roles.doctor'], serviceWho: ['sv_who'], minutes: 30, step: 15, hours: [{ days: [1, 2, 3, 4, 5], from: '08:00', to: '20:00' }, { days: [6], from: '09:00', to: '15:00' }] }),
  field('cn_visit', 'По назначению', 'link', { linkBaseId: ORDERS, hint: 'По нему видно, что назначенное сделано' }), visit.sum, visit.earned, visit.done, visit.files,
);
const kindsOfCare = [choice('again', 'Повторный приём', 'blue'), choice('test', 'Анализ или обследование', 'violet'), choice('cure', 'Процедуры', 'teal'), choice('other', 'К другому врачу', 'orange')];
const refusals = [choice('price', 'Дорого', 'red'), choice('better', 'Стало лучше', 'green'), choice('place', 'Сделал в другом месте', 'blue'), choice('time', 'Нет времени', 'gold')];
const orders: FieldDef[] = [
  field('cn_name', 'Что назначено', 'text', { ...must, hint: 'Например, анализ крови, курс массажа, приём невролога' }), field('cn_client', 'Пациент', 'link', { ...must, linkBaseId: CLIENTS }),
  field('cn_doctor', 'Кто назначил', 'user', { owner: true, initial: { ref: 'me' } }), field('cn_kind', 'Вид', 'list', { options: kindsOfCare }), field('cn_until', 'Сделать до', 'date', { hint: 'За три дня до этого пациенту напомнят' }),
  field('cn_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Назначено', 'gold'), choice('sent', 'Сдан, ждём результат', 'blue'), choice('ready', 'Результат у врача', 'violet'), choice('done', 'Сделано', 'green'), choice('no', 'Отказался', 'red')] }),
  field('cn_times', 'Сколько раз', 'number', { initial: { value: 1 } }),
  field('cn_came', 'Прошёл раз', 'rollup', { linkBaseId: VISITS, via: 'cn_visit', op: 'count', where: all(when('vi_status', 'eq', 'came')) }),
  field('cn_left', 'Осталось раз', 'formula', { resultType: 'number', expr: 'макс({cn_times} - {cn_came}; 0)' }),
  field('cn_ahead', 'Записан вперёд', 'rollup', { linkBaseId: VISITS, via: 'cn_visit', op: 'count', where: all(when('vi_status', 'in', ['wait', 'sure'])) }),
  field('cn_why', 'Почему нет', 'list', { options: refusals }), field('cn_result', 'Результат', 'file', { personal: true, hint: 'Прикладывает процесс «Пришёл результат»' }),
];
const money = payments();
const bases: Record<string, FieldDef[]> = { clients: patients, price_list: list, visits: book, payments: money, care_orders: orders };

const doctor = (from: string): Executor => ({ kind: 'ref', ref: from, otherwise: { kind: 'role', roleId: 'roles.doctor', team: 'any' } });
/** Поле видно и обязательно только при этих ответах. */
const asked = (id: string, ...values: string[]): Partial<FormField> => ({ showWhen: all(when(id, 'in', values)), requiredWhen: all(when(id, 'in', values)) });
const order = (id: string, n: number | null, set: Record<string, Operand>): Step => record(id, 'create', ORDERS, 'source', { cn_doctor: ref('row.vi_master'), cn_client: ref('row.vi_client'), cn_status: val('wait'), ...(n ? { cn_name: ref(`data.cq_what${n}`), cn_kind: ref(`data.cq_kind${n}`), cn_until: ref(`data.cq_until${n}`), cn_times: { expr: `если(пусто({data.cq_times${n}}); 1; {data.cq_times${n}})` } } : {}), ...set });

/** Три назначения в одной форме: следующее появляется, когда названо предыдущее. */
const THREE = [1, 2, 3];
const WHAT = ['Что назначить', 'Второе назначение', 'Третье назначение'];
const KIND = ['Вид', 'Вид второго назначения', 'Вид третьего назначения'];
const UNTIL = ['Сделать до', 'Второе сделать до', 'Третье сделать до'];
const TIMES = ['Сколько раз', 'Сколько раз второе', 'Сколько раз третье'];
const careForm: FormField[] = THREE.flatMap((n) => {
  const here = all(when(`cq_what${n}`, 'filled'));
  return [
    field(`cq_what${n}`, WHAT[n - 1], 'text', n === 1 ? { hint: 'Анализ, процедура, повторный приём. Пусто, если ничего' } : { showWhen: all(when(`cq_what${n - 1}`, 'filled')) }),
    field(`cq_kind${n}`, KIND[n - 1], 'list', { showWhen: here, requiredWhen: here, options: kindsOfCare }), field(`cq_until${n}`, UNTIL[n - 1], 'date', { showWhen: here, requiredWhen: here }),
    field(`cq_times${n}`, TIMES[n - 1], 'number', { showWhen: all(when(`cq_kind${n}`, 'eq', 'cure')), hint: 'Пусто: один раз' }),
  ];
});
/** Врач после приёма: заключение и что назначить. */
const afterVisit: Step[] = [
  task('cq_said', doctor('row.vi_master'), 'пишет заключение и назначения: {{row.vi_at}}', workdays(1), [field('cq_done', 'Заключение', 'long', { ...must, personal: true, ...seenBy('doctor') }), field('cq_files', 'Файлы', 'file', { personal: true, ...seenBy('doctor') }), ...careForm], { late: 'lead' }),
  record('cq_save', 'update', VISITS, 'source', { vi_done: ref('data.cq_done'), vi_files: ref('data.cq_files') }),
  condition('cq_by', 'Это было назначено?',
    // Анализ сдан, но не закончен: его закроет процесс «Пришёл результат», а пока результата нет, о нём напомнит «Результата ещё нет».
    branch('cq_sent', 'Анализ сдан', all(when('row.cn_visit.cn_kind', 'eq', 'test'), when('row.cn_visit.cn_left', 'eq', 0), when('row.cn_visit.cn_status', 'eq', 'wait')), record('cq_wait', 'update', ORDERS, 'ref:row.cn_visit', { cn_status: val('sent') })),
    branch('cq_yes', 'Да', all(when('row.cn_visit', 'filled'), when('row.cn_visit.cn_left', 'eq', 0), when('row.cn_visit.cn_kind', 'ne', 'test')), record('cq_mark', 'update', ORDERS, 'ref:row.cn_visit', { cn_status: val('done') })), branch('cq_no', 'Нет', null)),
  ...THREE.map((n) => condition(`cq_has${n}`, 'Назначено ещё?', branch(`cq_add${n}`, 'Да', all(when(`data.cq_what${n}`, 'filled'), when('row.vi_client', 'filled')), order(`cq_order${n}`, n, {})), branch(`cq_none${n}`, 'Нет', null))),
];
const pause = (id: string, n: number, unit: 'day' | 'workday'): Step => ({ id, kind: 'wait', mode: 'time', due: { n, unit }, until: null, filter: all() });
/** Почему сотрудник получил задачу позвонить: видно в самой задаче. */
const REASON = field('co_reason', 'Почему звоним', 'text');

const visiting: VisitOptions = {
  quiet: true, family: true, again: false, lost: true, sum: true, from: true, rule: 'Если не смогу прийти, предупрежу не позже чем за сутки', recall: 'Здравствуйте! Ждём вас в клинике снова. Ответьте на это сообщение, и мы подберём удобное время.',
  remind: { text: 'Здравствуйте! Напоминаем о записи: {{row.vi_at}}. Если планы изменились, ответьте на это сообщение, и мы подберём другое время. {{row.vi_service.cn_prep}}', call: 'напоминает клиенту о записи: {{row.vi_at}}. {{row.vi_service.cn_prep}}' },
  askDesk: {
    form: [field('bk_order', 'По назначению', 'link', { linkBaseId: ORDERS, showWhen: all(when('bd_client', 'filled')), where: all(when('cn_status', 'eq', 'wait'), when('cn_left', 'gt', 0), when('cn_client', 'has', { ref: 'data.bd_client' })), hint: 'Если пациента направил врач' })], set: { cn_visit: 'bk_order' },
  },
  close: { came: afterVisit, what: val('Приём врача') },
};
const visitFlows = () => {
  const shared = visitRecipes(visiting);
  return { ...shared, visit_close: { ...shared.visit_close, about: 'Ресепшен отмечает приход и оплату, врач пишет заключение и что назначить: анализ, процедуры, повторный приём. О каждом назначении потом напомнят.' } };
};
const flows = () => ({
  ...tuned(visitFlows(), bases, 'visit_link', 'visit_desk', 'visit_remind', 'visit_close', 'visit_cancel', 'visit_again', 'visit_share'),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
  care_due: process({
    group: 'visits', gain: 'Врач сказал «покажитесь через месяц», и пациент действительно приходит: о каждом назначении помнит система, а не бумажка.',
    name: 'Назначение не сделано', about: 'За три дня до срока пациенту пишут, а кто не записался, тому звонят. Курс из десяти процедур доводят до последней. Отказался? Врач узнает.', icon: 'clock', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: ORDERS, field: 'cn_until', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('cn_status', 'eq', 'wait')) }, title: 'Назначение врача, срок {{row.cn_until}}',
      steps: [
        condition('co_first', 'Нужно напомнить?', branch('co_calm', 'Нет', any(when('row.cn_ahead', 'gt', 0), when('row.cn_left', 'eq', 0))),
          // Ответа ждут два рабочих дня. Писать некуда: звонят сразу, и в задаче видно почему.
          branch('co_write', 'Да', null, {
            id: 'co_say', kind: 'message', to: 'row.cn_client', text: 'Здравствуйте! Врач просил вас прийти до {{row.cn_until}}. Ответьте на это сообщение, и мы подберём удобное время.', files: [], wait: false, reply: null, due: null,
            branches: [branch('co_sent', 'Отправлено', null, pause('co_reply', 2, 'workday'), { id: 'co_silent', kind: 'calc', field: REASON, expr: '"Написали два дня назад, пациент ещё не записан"' }), branch('co_not', 'Не вышло', null, { id: 'co_lone', kind: 'calc', field: REASON, expr: '"Написать пациенту не удалось"' })],
          })),
        condition('co_now', 'Что с назначением?',
          branch('co_done', 'Сделано', any(when('row.cn_status', 'ne', 'wait'), when('row.cn_left', 'eq', 0)), end('co_end', 'Назначение выполнено', 'ok')),
          branch('co_booked', 'Пациент записан', all(when('row.cn_ahead', 'gt', 0)), pause('co_week', 7, 'day'), back('co_look', 'co_now')),
          branch('co_open', 'Не записан', null,
            task('co_call', role('desk'), 'напоминает пациенту о назначении врача и записывает его', workdays(1), [
              field('co_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записали', 'green'), choice('later', 'Просит позже', 'gold'), choice('no', 'Делать не будет', 'red')], hint: 'Записывайте кнопкой «Записать клиента» и выберите там назначение' }),
              field('co_day', 'Когда напомнить', 'date', asked('co_said', 'later')), field('co_why', 'Почему', 'list', { ...asked('co_said', 'no'), options: refusals }),
            ], { late: 'lead' }),
            condition('co_what', 'Чем закончилось?',
              branch('co_good', 'Записали', all(when('data.co_said', 'eq', 'yes')), pause('co_then', 7, 'day'), back('co_again', 'co_now')),
              branch('co_later', 'Просит позже', all(when('data.co_said', 'eq', 'later')), { id: 'co_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.co_day', filter: all() }, back('co_back', 'co_now')),
              branch('co_no', 'Делать не будет', null, record('co_lost', 'update', ORDERS, 'source', { cn_status: val('no'), cn_why: ref('data.co_why') }), notify('co_tell', doctor('row.cn_doctor'), 'Пациент отказался от вашего назначения. Подробности в базе «Назначения»'), end('co_off', 'Пациент отказался'))))),
      ],
    }),
  }, bases),
  care_late: process({
    group: 'visits', gain: 'Анализ сдан, а лаборатория молчит: об этом вспомнит система, а не пациент через месяц.',
    name: 'Результата ещё нет', about: 'Анализ сдан, дни идут, а результата нет: ресепшен узнаёт, где он. Не готов? Напомнят в названный день. Результат приложили? Никого не тревожат.', icon: 'clock', kind: 'visits',
    asks: { days: { name: 'Через сколько рабочих дней спросить о результате', at: 'cw_wait.within.n', min: 1, max: 60 } },
    def: def({
      start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('cn_status', 'eq', 'sent')) }, title: 'Ждём результат, назначение № {{row.@no}}',
      steps: [
        { id: 'cw_wait', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, within: { n: 3, unit: 'workday' }, filter: all(when('cn_status', 'ne', 'sent')), branches: [branch('cw_came', 'Дождались', null, end('cw_end', 'Результат получен', 'ok')), branch('cw_not', 'Не дождались', null)] },
        unless('cw_still', 'Результат получен', all(when('cn_status', 'ne', 'sent')), [task('cw_ask', role('desk'), 'узнаёт, где результат анализа: назначение № {{row.@no}}', workdays(1), [
          field('cw_said', 'Что с результатом', 'list', { ...must, options: [choice('wait', 'Ещё не готов', 'gold'), choice('no', 'Результата не будет', 'red')], hint: 'Пришёл? Приложите его кнопкой «Пришёл результат», и эта задача закроется сама' }), field('cw_day', 'Когда спросить снова', 'date', asked('cw_said', 'wait')),
        ], { late: 'lead' })], { then: [end('cw_done', 'Результат получен', 'ok')] }),
        condition('cw_what', 'Ещё не готов?',
          branch('cw_later', 'Да', all(when('data.cw_said', 'eq', 'wait')), { id: 'cw_pause', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.cw_day', filter: all() }, back('cw_again', 'cw_still')),
          branch('cw_lost', 'Нет', null, record('cw_off', 'update', ORDERS, 'source', { cn_status: val('no') }), notify('cw_tell', doctor('row.cn_doctor'), 'Результата по вашему назначению не будет. Подробности в базе «Назначения»'))),
      ],
    }),
  }, bases),
  care_ready: process({
    group: 'visits', gain: 'Пациент не звонит каждый день узнать, готов ли анализ, а врач не забывает посмотреть результат.',
    name: 'Пришёл результат', about: 'Ресепшен прикладывает файл, врач смотрит и решает, нужен ли приём, а пациенту сообщают, что результат готов. Самого результата в сообщении нет.', icon: 'file-text', kind: 'visits',
    def: def({
      title: 'Пришёл результат № {{req.no}}',
      form: [field('cr_order', 'Чей результат', 'link', { ...must, linkBaseId: ORDERS, where: all(when('cn_kind', 'eq', 'test'), when('cn_status', 'in', ['wait', 'sent'])) }), field('cr_file', 'Файл с результатом', 'file', { ...must, personal: true, ...seenBy('doctor') })],
      steps: [
        record('cr_save', 'update', ORDERS, 'ref:data.cr_order', { cn_result: ref('data.cr_file'), cn_status: val('ready') }),
        task('cr_look', doctor('data.cr_order.cn_doctor'), 'смотрит результат и решает, нужен ли приём', workdays(1), [
          field('cr_said', 'Что сказать пациенту', 'list', { ...must, options: [choice('calm', 'Готово, приём не нужен', 'green'), choice('see', 'Нужно прийти на приём', 'gold')] }), field('cr_until', 'Прийти до', 'date', asked('cr_said', 'see')),
        ], { late: 'lead' }),
        record('cr_done', 'update', ORDERS, 'ref:data.cr_order', { cn_status: val('done') }),
        condition('cr_what', 'Нужен приём?',
          branch('cr_yes', 'Да', all(when('data.cr_said', 'eq', 'see')),
            record('cr_next', 'create', ORDERS, 'source', { cn_name: val('Приём по результату'), cn_client: ref('data.cr_order.cn_client'), cn_doctor: ref('data.cr_order.cn_doctor'), cn_kind: val('again'), cn_until: ref('data.cr_until'), cn_times: val(1), cn_status: val('wait') }),
            tell('cr_ask', 'data.cr_order.cn_client', 'Здравствуйте! Ваш результат готов, врач ждёт вас на приёме до {{data.cr_until}}. Ответьте на это сообщение, и мы подберём время.', task('cr_ring', role('desk'), 'звонит пациенту: результат готов, врач ждёт до {{data.cr_until}}', workdays(1)))),
          branch('cr_no', 'Нет', null, tell('cr_tell', 'data.cr_order.cn_client', 'Здравствуйте! Ваш результат готов, забрать его можно в клинике.', task('cr_call', role('desk'), 'звонит пациенту: результат готов, забрать его можно в клинике', workdays(1))))),
      ],
    }),
  }, bases),
});

const care = (title: string): Block => ({ id: 'care', kind: 'base', width: 'full', title, baseId: ORDERS, view: 'table', field: null, columns: ['cn_client', 'cn_name', 'cn_status', 'cn_until', 'cn_left', 'cn_ahead'], filter: only(is('cn_status', 'in', ['wait', 'sent'])) });
const kept: ReportConfig = report('base', ORDERS, { view: 'table', period: period('days90'), groups: [by('cn_kind')], measures: [count('n', 'Назначили'), count('done', 'Сделали', only(is('cn_status', 'eq', 'done'))), count('no', 'Отказались', only(is('cn_status', 'eq', 'no')), 'down')] });
/** Чужие назначения врач видит, чтобы не назначить то же самое, а меняет только свои. */
const mine: BaseGrant = { ...own, view: 'all' };
export const clinic: Builtin = {
  id: 'clinic', icon: 'heart', name: 'Медицинский центр',
  about: 'Пациенты записываются к нужному врачу сами, получают напоминание и знают, как подготовиться. Система следит, чтобы назначенное врачом было сделано: повторный приём, анализы, курс процедур.',
  group: 'health', words: 'клиника врач доктор больница поликлиника терапевт невролог гинеколог педиатр кардиолог пациент лаборатория остеопат мануальный регистратура',
  fits: ['Многопрофильная клиника', 'Кабинет врача', 'УЗИ и анализы', 'Физиотерапия и реабилитация', 'Пластическая хирургия'],
  lacks: 'Не заменяет обязательную медицинскую карту, рецепты и отчёты, которые требует ваша страна. Лаборатории и аппараты не подключаются: файл с результатом прикладываете вы. Кассы и расчётов со страховыми нет.', later: ['telegram', 'mail', 'site'],
  visits: { who: 'doctor', whose: 'К врачу', options: visiting, bases },
  examples: {
    price_list: [
      { sv_name: 'Приём терапевта', sv_minutes: 30, sv_open: true }, { sv_name: 'Приём невролога', sv_minutes: 30, sv_open: true }, { sv_name: 'Приём гинеколога', sv_minutes: 30, sv_open: true }, { sv_name: 'Приём педиатра', sv_minutes: 30, sv_open: true, sv_about: 'Приходите вместе с ребёнком' },
      { sv_name: 'Повторный приём', sv_minutes: 20, sv_open: true }, { sv_name: 'УЗИ брюшной полости', sv_minutes: 30, sv_open: true, cn_prep: 'Не ешьте 6 часов до визита.' }, { sv_name: 'Анализ крови', sv_minutes: 15, sv_open: true, cn_prep: 'Приходите натощак, воду пить можно.' },
      { sv_name: 'Капельница', sv_minutes: 60 }, { sv_name: 'Лечебный массаж', sv_minutes: 45 }, { sv_name: 'Физиотерапия', sv_minutes: 30 },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'masters', 'paid', 'debts', 'visits', 'services', 'from'),
        { name: 'Назначения врачей', about: 'Сколько назначили за 90 дней, сколько из этого сделали и сколько пациентов отказались', roles: ['owner'], config: kept },
        {
          name: 'Почему не делают назначенное', about: 'Что говорят пациенты, которые отказались от назначения', roles: ['owner'],
          config: report('base', ORDERS, { view: 'shares', period: period('days90'), groups: [by('cn_why')], filter: only(is('cn_status', 'eq', 'no')), measures: [count('n', 'Пациентов')] }),
        },
      ],
      sections: [
        { name: 'Регистратура', icon: 'calendar', roles: ['desk', 'owner'], blocks: [tasks, start('Начать', 'visit_desk', 'care_ready'), day('Кто сегодня придёт', 'cn_visit'), care('Назначено и ещё не сделано'), owe] },
        {
          name: 'Кабинет врача', icon: 'stethoscope', roles: ['doctor'],
          blocks: [
            day('Кто ко мне придёт', 'cn_visit'), tasks, { id: 'order', kind: 'form', width: 'half', title: 'Назначить', baseId: ORDERS, fields: ['cn_client', 'cn_name', 'cn_kind', 'cn_until', 'cn_times'] },
            care('Назначено и ещё не сделано'), month('mine', 'Принято за месяц'), earned,
          ],
        },
        {
          name: 'Дела клиники', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Врачи.** Добавьте их на странице «Сотрудники» с ролью «Врач»: пока их нет, записаться не к кому. Принимаете сами? Дайте эту роль и себе.\n- **Услуги.** Впишите цены и укажите, какой врач что делает: пациенту предложат только этих врачей.\n- **Процент врачу.** Впишите его у услуги в поле «Исполнителю, %»: он начислится сам, когда отмечено, что клиент пришёл. Пусто: ничего не начисляется.\n- **Часы.** Записаться можно по будням с 8:00 до 20:00 и в субботу до 15:00. Поменять: база «Записи», поле «Время».\n- **Ссылка для пациентов.** Откройте процесс «Запись по ссылке», шаг «Старт», и поставьте ссылку на сайт и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('came', 'Приёмов за месяц', { measures: [count('n', 'Приёмов')] }), missed,
            show('masters', 'half', 'Кто сколько принял', REPORTS.masters.config), show('care', 'half', 'Назначения врачей', kept), show('debts', 'half', 'Кто должен', REPORTS.debts.config), jobs('cn_prep'),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'payments'), roles: roles('desk', 'doctor', 'owner'), inbox: INBOX, processes: flows(),
      bases: {
        ...CORE.bases, clients: clientBase(patients, 'Ваши пациенты: как связаться, на что аллергия и когда были'), price_list: serviceBase(list, 'Приёмы, анализы и процедуры: сколько длятся и стоят, как подготовиться и какой врач это делает'),
        visits: visitBase(book, 'Кто, когда, на что и к какому врачу записан'), payments: paymentBase(money),
        care_orders: { ...base('Назначения', 'clipboard-check', 'Что назначил врач, до какого дня и сделано ли это', orders), views: { doska: { name: 'Доска', type: 'board', config: { sort: [], columns: [], boardField: 'cn_status' } } } },
      },
      rights: {
        // Заключение, аллергии и результаты ресепшен не видит: это личные данные, а права на них у него нет.
        desk: {
          ...v.rights('desk'), inbox: 'all',
          bases: { clients: work, price_list: { ...look, hidden: ['sv_share'] }, visits: { ...work, hidden: ['vi_earned'], readonly: ['vi_closed'] }, payments: { ...work, readonly: ['pm_booked'] }, care_orders: work }, kinds: { visits: run('own'), payments: { ...run('all'), start: false } },
        },
        doctor: {
          ...v.rights('doctor'), caps: ['personal'],
          bases: { clients: { ...nameOnly, edit: 'all', readonly: except(patients, 'cl_health', 'cl_born', 'cl_phone', 'cl_email') }, price_list: look, visits: { ...own, create: false, readonly: except(book, 'vi_status', 'vi_done', 'vi_files', 'vi_note') }, care_orders: mine }, kinds: { visits: run('own') },
        },
        // Управляющий видит, что назначают и сколько приносит приём, но не заключения. Он же врач? Дайте ему обе роли.
        owner: {
          ...v.rights('owner'), inbox: 'all', caps: BOSS,
          bases: { clients: { ...keep, hidden: ['cl_health'] }, price_list: keep, visits: { ...keep, hidden: ['vi_done', 'vi_files'] }, payments: keep, care_orders: { ...keep, hidden: ['cn_result'] }, staff: work }, kinds: { visits: lead, payments: lead },
        },
      },
    };
  },
};
