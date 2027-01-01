// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Студия с группами. Расписание, места и перекличка общие с учебным центром (recipes/classes.ts), своё здесь абонементы: сколько занятий осталось, до какого дня и когда предложить продлить.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { ReportConfig } from '@crm/shared/report';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, condition, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { change, classRecipes, find, groupBase, GROUPS, groups, guest, guestForm, lessonBase, LESSONS, lessons, ONCE, oncePrice, seatBase, seatPay, SEATS, seats, TRIAL, trials, type Seat } from '../recipes/classes.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { HOW_PAID, moneyRecipes, restForm, taken } from '../recipes/money.ts';
import { board, calendar } from '../recipes/steps.ts';
import { say } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, payments, REPORTS, roles, seen, service, serviceBase, SERVICES, services } from './common.ts';
import { BOSS, except, income, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const PASSES = 'bases.passes';
const PASS = choice('pass', 'По абонементу', 'green');
const members = clients(client.health, client.from, client.agree, client.last, field('att_ahead', 'Записан на занятия', 'rollup', { linkBaseId: SEATS, via: 'att_client', op: 'count', where: all(when('att_status', 'eq', 'booked')), hint: 'Сколько занятий впереди. Считается само' }));
const list = services(service.open, field('fps_count', 'Занятий в абонементе', 'number', { hint: 'Пусто: без ограничения' }), field('fps_days', 'Действует, дней', 'number', { hint: 'Заполните, и услуга станет абонементом' }));
const passes: FieldDef[] = [
  field('pas_name', 'Абонемент', 'text', must), field('pas_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('pas_kind', 'Вид', 'link', { linkBaseId: SERVICES }),
  field('pas_from', 'Начало', 'date', must), field('pas_days', 'Действует, дней', 'number', must), field('pas_freeze', 'Заморозка, дней', 'number', { hint: 'Заболел или уехал? Впишите, на сколько дней продлить срок' }),
  field('pas_until', 'Действует до', 'formula', { resultType: 'date', expr: 'плюсдней({pas_from}; {pas_days} + {pas_freeze})' }),
  field('pas_count', 'Занятий', 'number', { hint: 'Пусто: без ограничения' }),
  field('pas_used', 'Использовано', 'rollup', { linkBaseId: SEATS, via: 'att_pass', op: 'count', where: all(when('att_status', 'in', ['came', 'missed'])), hint: 'Пропуск без предупреждения тоже списывается. Не хотите? Уберите из условия «Не был»' }),
  field('pas_left', 'Осталось', 'formula', { resultType: 'number', expr: 'если(пусто({pas_count}); ""; {pas_count} - {pas_used})' }),
  field('pas_ahead', 'Записан вперёд', 'rollup', { linkBaseId: SEATS, via: 'att_pass', op: 'count', where: all(when('att_status', 'eq', 'booked')) }),
  field('pas_free', 'Можно ещё записать', 'formula', { resultType: 'number', expr: 'если(пусто({pas_count}); ""; {pas_left} - {pas_ahead})' }),
  // Последнее занятие или неделя до конца: что раньше. Заморозили, и день сдвинулся сам. Короткий абонемент предлагают продлить в последний день.
  field('pas_offer', 'Когда предложить продление', 'formula', { resultType: 'date', expr: 'если(не пусто({pas_count}) и {pas_left} <= 1; сегодня(); плюсдней({pas_until}; если({pas_days} < 14; 0; -7)))' }),
  field('pas_next', 'Продление', 'list', { options: [choice('soon', 'Пора продлить', 'gold'), choice('think', 'Думает', 'blue'), choice('yes', 'Продлил', 'green'), choice('no', 'Не будет', 'red')], hint: 'Ставит процесс' }),
  field('pas_why', 'Почему не продлил', 'list', { options: [choice('price', 'Дорого', 'gold'), choice('time', 'Нет времени', 'blue'), choice('move', 'Переехал', 'teal'), choice('health', 'Здоровье', 'violet'), choice('like', 'Не понравилось', 'red'), choice('quiet', 'Не отвечает', 'slate')] }),
  field('pas_sum', 'Цена', 'money'),
];
const bases: Record<string, FieldDef[]> = {
  clients: members, price_list: list, groups: groups(oncePrice.group), lessons: lessons(oncePrice.lesson), passes, payments: payments(seatPay),
  attendance: seats({ how: [PASS, TRIAL, ONCE], stays: 'Купил абонемент' }, field('att_pass', 'Абонемент', 'link', { linkBaseId: PASSES, hint: 'С него спишется занятие' })),
};

/** Ещё не кончился: ни по сроку, ни по занятиям. */
const alive = (until: string): Filter['items'] => [when('pas_until', 'gte', { ref: until }), any(when('pas_count', 'empty'), when('pas_free', 'gt', 0))];
const old = when('pas_next', 'in', ['soon', 'think', 'yes']);
/** По абонементу: сначала тратится тот, что скоро кончится, потом новый. Нет ни одного: человек записан, а ресепшен видит, что абонемент пора продать. */
const usePass = ({ id, card, client: who, lesson }: Seat): Step[] => {
  const his = when('pas_client', 'has', { ref: who });
  return [condition(`${id}_pass`, 'Идёт по абонементу?',
    branch(`${id}_pass_yes`, 'Да', all(when(`step.${card}.att_kind`, 'eq', 'pass')),
      find(`${id}_last`, PASSES, { match: 'all', items: [his, old, ...alive(`${lesson}.lsn_at`)] }), find(`${id}_main`, PASSES, { match: 'all', items: [his, ...alive(`${lesson}.lsn_at`)] }),
      condition(`${id}_which`, 'Есть действующий абонемент?',
        branch(`${id}_which_last`, 'Скоро закончится', all(when(`step.${id}_last.rowId`, 'filled')), record(`${id}_use_last`, 'update', SEATS, `step:${card}`, { att_pass: ref(`step.${id}_last.rowId`) })),
        branch(`${id}_which_main`, 'Да', all(when(`step.${id}_main.rowId`, 'filled')), record(`${id}_use_main`, 'update', SEATS, `step:${card}`, { att_pass: ref(`step.${id}_main.rowId`) })),
        branch(`${id}_which_no`, 'Нет', null))),
    branch(`${id}_pass_no`, 'Нет', null))];
};
/** Записан или уже отходил, а денег за это не видно: нет абонемента, который закроет занятие, или у разового нет цены. */
const without: Filter = { match: 'all', items: [is('att_status', 'in', ['booked', 'came', 'missed']), { match: 'any', items: [only(is('att_kind', 'eq', 'pass'), is('att_pass', 'empty')), only(is('att_kind', 'eq', 'once'), is('att_sum', 'empty'))] }] };
/** О чём спрашивают нового человека: без разрешения писать система никого не позовёт сама. */
const ABOUT: ('from' | 'agree')[] = ['from', 'agree'];

const flows = () => ({
  ...tuned(classRecipes({
    how: [PASS, TRIAL, ONCE], howDesk: [PASS, TRIAL, ONCE], seated: usePass, about: ABOUT, rule: 'Если не смогу прийти, предупрежу не позже чем за 12 часов: иначе занятие спишется',
    stay: { label: 'Купил абонемент', hint: 'Покупает? Оформите кнопкой «Продать абонемент»' },
  }), bases, 'class_week', 'class_rest', 'class_moved', 'class_link', 'class_desk', 'class_remind', 'class_done', 'class_off', 'class_free', 'class_trial'),
  pass_new: process({
    group: 'sales', gain: 'Вид, срок и число занятий подставятся сами, а оплата и долг сразу видны. Дальше остаток считает система, а не тетрадь.',
    name: 'Продать абонемент', about: 'Выбрали человека и вид, и абонемент готов: срок, число занятий, оплата. Если он уже ходил без абонемента, эти занятия спишутся с нового.', icon: 'credit-card', kind: 'sales',
    def: def({
      title: 'Абонемент: {{data.psn_kind}}',
      form: [
        ...guestForm('psn', false, ABOUT), field('psn_kind', 'Какой абонемент', 'link', { ...must, linkBaseId: SERVICES, where: all(when('fps_days', 'gt', 0)), hint: 'Виды лежат в базе «Услуги»: там, где указано, сколько дней он действует' }), field('psn_from', 'С какого дня', 'date', { ...must, default: ref('today') }),
        field('psn_sum', 'Сумма', 'money', { ...must, default: ref('data.psn_kind.sv_price') }), field('psn_paid', 'Оплата', 'list', { ...must, options: HOW_PAID }), ...restForm('psn'),
      ],
      steps: [
        ...guest('psn', { chosen: true, about: ABOUT }),
        // Следующий уже куплен, даже если прежний ещё действует: продлевать его больше не предложат.
        change('psn_prev', PASSES, { match: 'all', items: [when('pas_client', 'has', { ref: 'step.psn_one.rowId' }), any(when('pas_next', 'empty'), when('pas_next', 'ne', 'yes'))] }, { pas_next: val('yes') }),
        record('psn_card', 'create', PASSES, 'source', {
          pas_name: { expr: 'текст({step.psn_one.cl_name}; ", "; {data.psn_kind.sv_name})' }, pas_client: ref('step.psn_one.rowId'), pas_kind: ref('data.psn_kind'), pas_from: ref('data.psn_from'), pas_days: ref('data.psn_kind.fps_days'), pas_count: ref('data.psn_kind.fps_count'), pas_sum: ref('data.psn_sum'),
        }),
        change('psn_debts', SEATS, all(when('att_client', 'has', { ref: 'step.psn_one.rowId' }), when('att_kind', 'eq', 'pass'), when('att_pass', 'empty'), when('att_status', 'in', ['booked', 'came', 'missed'])), { att_pass: ref('step.psn_card.rowId') }),
        taken('psn', { what: ref('step.psn_card.pas_name'), client: 'step.psn_one.rowId' }),
      ],
    }),
  }, bases),
  pass_end: process({
    group: 'clients', gain: 'Разговор о продлении происходит до последнего занятия, а не после: человек не успевает уйти подумать.',
    name: 'Пора продлить абонемент', about: 'Осталось одно занятие или неделя срока: человеку пишут, а ресепшен говорит с ним о продлении. Думает? Напомнят в названный день. Не продлил? Останется причина.', icon: 'repeat', kind: 'clients',
    def: def({
      start: { kind: 'date', baseId: PASSES, field: 'pas_offer', shift: { n: 0, unit: 'day', dir: 'before' }, time: '12:00', missed: true, filter: all(when('pas_next', 'empty')) }, title: 'Продлить: {{row.pas_name}}',
      steps: [
        record('pse_mark', 'update', PASSES, 'source', { pas_next: val('soon') }),
        say('pse', 'row.pas_client', 'Здравствуйте! Ваш абонемент скоро закончится: он действует до {{row.pas_until}}. Продлить, чтобы место в группе осталось за вами? Просто ответьте на это сообщение.'),
        task('pse_talk', role('desk'), 'предлагает продлить абонемент: {{row.pas_name}}, до {{row.pas_until}}. Осталось занятий: {{row.pas_left}}. {{data.pse_how}}', workdays(2), [
          field('pse_said', 'Что решил', 'list', { ...must, options: [choice('yes', 'Продлил', 'green'), choice('think', 'Думает', 'gold'), choice('no', 'Не будет', 'red')], hint: 'Продлевает? Оформите кнопкой «Продать абонемент»' }),
          field('pse_day', 'Когда вернуться к разговору', 'date', { showWhen: all(when('pse_said', 'eq', 'think')), requiredWhen: all(when('pse_said', 'eq', 'think')) }),
          field('pse_why', 'Почему', 'list', { showWhen: all(when('pse_said', 'eq', 'no')), requiredWhen: all(when('pse_said', 'eq', 'no')), options: passes.find((f) => f.id === 'pas_why')!.options! }),
        ], { late: 'lead' }),
        record('pse_save', 'update', PASSES, 'source', { pas_next: ref('data.pse_said'), pas_why: ref('data.pse_why') }),
        condition('pse_what', 'Думает?', branch('pse_think', 'Да', all(when('data.pse_said', 'eq', 'think')), { id: 'pse_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.pse_day', filter: all() },
          condition('pse_self', 'Уже купил новый?', branch('pse_bought', 'Да', all(when('row.pas_next', 'eq', 'yes'))), branch('pse_not', 'Нет', null, back('pse_again', 'pse_talk')))), branch('pse_done', 'Нет', null)),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
  ...tuned(clientRecipes({ asks: 'desk', after: 14, next: false, busy: 'att_ahead', text: 'Здравствуйте! Давно вас не видели. Всё в порядке? Если болеете или уехали, заморозим абонемент. А если готовы вернуться, ответьте на это сообщение, и мы подберём занятие.' }), bases, 'client_back'),
});

const week = (title: string, filter: Filter = only(is('lsn_status', 'in', ['plan', 'done']))): Block => ({ id: 'week', kind: 'base', width: 'full', title, baseId: LESSONS, view: 'calendar', calendar: 'week', field: 'lsn_at', columns: ['lsn_name', 'lsn_coach', 'lsn_free'], filter });
const table = (id: string, title: string, baseId: string, columns: string[], filter: Filter, width: Block['width'] = 'full'): Block => ({ id, kind: 'base', width, title, baseId, view: 'table', field: null, columns, filter });
const working: Filter = { match: 'all', items: [is('pas_until', 'gte', { ref: 'today' }), any(is('pas_count', 'empty'), is('pas_left', 'gt', 0))] };
const renew: ReportConfig = report('base', PASSES, { view: 'shares', period: period('days90', 'pas_until'), filter: only(is('pas_next', 'filled')), groups: [by('pas_next')], measures: [amount('n', 'Абонементов')] });
const filling: ReportConfig = report('base', LESSONS, { view: 'table', period: period('days30', 'lsn_at'), filter: only(is('lsn_status', 'eq', 'done')), groups: [by('lsn_name')], limit: 30, measures: [amount('n', 'Занятий'), calc('busy', 'Ходят в среднем', 'avg', 'lsn_busy'), calc('places', 'Мест', 'avg', 'lsn_places')] });

export const fitness: Builtin = {
  id: 'fitness', icon: 'zap', name: 'Фитнес, йога, танцы',
  about: 'Расписание на две недели вперёд составляется само, люди записываются по ссылке и видят свободные места, а занятия списываются с абонемента. Кому пора продлить и кто перестал ходить, вы узнаёте заранее.',
  group: 'beauty', words: 'фитнес студия спортзал тренажёрный зал абонемент тренировки пилатес растяжка кроссфит единоборства бокс карате бассейн плавание аквааэробика пол-дэнс зумба',
  fits: ['Йога и пилатес', 'Студия танцев', 'Единоборства и кроссфит', 'Бассейн и растяжка', 'Тренажёрный зал с групповыми занятиями'],
  lacks: 'Турникета и списания с карты нет: оплату отмечаете вы. Посещение списывается через занятие в расписании: для свободного прихода в зал заведите группу «Зал» на каждый день. Чеки печатает ваша касса, а о здоровье система только напоминает тренеру, медицинской справки она не заменяет.', later: ['telegram', 'mail', 'site'],
  examples: {
    price_list: [
      { sv_name: 'Пробное занятие', sv_minutes: 60, sv_open: true }, { sv_name: 'Разовое занятие', sv_minutes: 60, sv_open: true }, { sv_name: '4 занятия', fps_count: 4, fps_days: 30, sv_open: true }, { sv_name: '8 занятий', fps_count: 8, fps_days: 30, sv_open: true },
      { sv_name: '12 занятий', fps_count: 12, fps_days: 45, sv_open: true }, { sv_name: 'Месяц без ограничений', fps_days: 30, sv_open: true },
    ],
    groups: [{ grp_name: 'Йога, утро', grp_days: ['d1', 'd3', 'd5'], grp_places: 12, grp_minutes: 60 }, { grp_name: 'Пилатес, вечер', grp_days: ['d2', 'd4'], grp_places: 10, grp_minutes: 60 }, { grp_name: 'Растяжка, выходной', grp_days: ['d6'], grp_places: 12, grp_minutes: 60 }],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'debts', 'from'),
        { name: 'Как продлевают абонементы', about: 'Что решили те, чей абонемент закончился за 90 дней: продлили, думают или ушли', roles: ['owner'], config: renew },
        { name: 'Почему не продлевают', about: 'Причины, которые назвали люди, не продлившие абонемент', roles: ['owner'], config: report('base', PASSES, { view: 'shares', period: period('year', 'pas_until'), filter: only(is('pas_next', 'eq', 'no')), groups: [by('pas_why')], measures: [amount('n', 'Человек')] }) },
        { name: 'Сколько людей на занятиях', about: 'Сколько в среднем ходит в каждую группу и сколько там мест: видно, где тесно, а где пусто', roles: ['owner'], config: filling },
        { name: 'Какие абонементы покупают', about: 'Сколько абонементов каждого вида продали за 90 дней и на какую сумму', roles: ['owner'], config: report('base', PASSES, { view: 'table', period: period('days90', 'pas_from'), groups: [by('pas_kind')], limit: 20, measures: [amount('n', 'Продали'), calc('sum', 'На сумму', 'sum', 'pas_sum')] }) },
        trials(['owner']),
      ],
      sections: [
        {
          name: 'Студия сегодня', icon: 'calendar', roles: ['desk', 'owner'],
          blocks: [
            tasks, start('Начать', 'class_desk', 'pass_new'), week('Расписание'), table('renew', 'Пора продлить', PASSES, ['pas_client', 'pas_kind', 'pas_left', 'pas_until', 'pas_next'], only(is('pas_next', 'in', ['soon', 'think']))),
            table('debts', 'Ходят без абонемента', SEATS, ['att_name', 'att_lesson', 'att_status'], without, 'half'), table('queue', 'Ждут место', SEATS, ['att_name', 'att_lesson'], only(is('att_status', 'eq', 'queue')), 'half'), owe,
          ],
        },
        {
          name: 'Мои занятия', icon: 'calendar', roles: ['coach'],
          blocks: [week('Моё расписание', only(is('lsn_status', 'in', ['plan', 'done']), is('lsn_coach', 'eq', { ref: 'me' }))), tasks, table('mine', 'Кто записан ко мне', SEATS, ['att_name', 'att_lesson', 'att_kind', 'att_care'], only(is('att_status', 'eq', 'booked')))],
        },
        {
          name: 'Дела студии', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Тренеры.** Добавьте их на странице «Сотрудники» с ролью «Тренер». Ведёте сами? Дайте эту роль и себе.\n- **Абонементы.** В базе «Услуги» впишите цены, а у абонементов ещё и сколько занятий и дней.\n- **Расписание.** В базе «Группы» у каждой группы укажите тренера, места, цену разового и день и время ближайшего занятия. Через минуту занятия на две недели появятся в календаре.\n- **Плата тренеру.** Впишите её у группы в поле «Ведущему за занятие»: она начислится сама после каждого занятия. Пусто: ничего не начисляется.\n- **Ссылка для клиентов.** Откройте процесс «Запись на занятие по ссылке», шаг «Старт», и поставьте ссылку на сайт и в соцсети.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, show('active', 'third', 'Действующих абонементов', report('base', PASSES, { view: 'number', period: period('all'), filter: working, measures: [amount('n', 'Абонементов')] })),
            show('came', 'third', 'Посещений за месяц', report('base', SEATS, { view: 'number', compare: 'prev', period: period('month', 'att_at'), filter: only(is('att_status', 'eq', 'came')), measures: [amount('n', 'Посещений')] })),
            show('renew', 'half', 'Как продлевают абонементы', renew), show('filling', 'half', 'Сколько людей на занятиях', filling), show('owes', 'half', 'Кто должен', REPORTS.debts.config),
            table('groups', 'Группы и расписание', GROUPS, ['grp_name', 'grp_coach', 'grp_days', 'grp_next', 'grp_places', 'grp_status'], only()), table('prices', 'Абонементы и цены', SERVICES, ['sv_name', 'sv_price', 'fps_count', 'fps_days', 'sv_open'], only()),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'sales', 'clients', 'payments'), roles: roles('desk', 'coach', 'owner'), inbox: INBOX, processes: flows(),
      bases: {
        ...CORE.bases, clients: clientBase(members, 'Кто у вас занимается, как с ним связаться и когда он был'), price_list: serviceBase(list, 'Абонементы и разовые занятия: сколько стоят и сколько действуют'), groups: groupBase(bases.groups), lessons: lessonBase(bases.lessons),
        passes: { ...base('Абонементы', 'credit-card', 'У кого какой абонемент, сколько занятий осталось и до какого дня', passes), views: { ...board('pas_next'), ...calendar('pas_until') } },
        attendance: seatBase(bases.attendance), payments: paymentBase(bases.payments),
      },
      rights: {
        desk: {
          ...v.rights('desk'), inbox: 'all', caps: ['personal'],
          bases: { clients: work, price_list: look, groups: { ...look, hidden: ['grp_pay'] }, lessons: work, attendance: work, passes: { ...work, create: false, readonly: except(passes, 'pas_freeze', 'pas_next', 'pas_why') }, payments: { ...work, readonly: ['pm_booked'] } },
          kinds: { visits: run('own'), sales: run('own'), clients: run('own'), payments: { ...run('all'), start: false } },
        },
        // Телефонов, цен и чужих групп тренер не видит. О здоровье он знает у тех, кто записан к нему.
        coach: {
          ...v.rights('coach'), caps: ['personal'],
          bases: { lessons: { ...look, hidden: ['lsn_group', 'lsn_once'] }, attendance: { ...own, create: false, readonly: except(bases.attendance, 'att_note'), hidden: ['att_client', 'att_pass', 'att_ring', 'att_why', 'att_sum'] } }, kinds: { visits: { ...run('own'), start: false } },
        },
        owner: { ...v.rights('owner'), inbox: 'all', caps: BOSS, bases: { clients: keep, price_list: keep, groups: keep, lessons: keep, attendance: keep, passes: keep, payments: keep, staff: work }, kinds: { visits: lead, sales: lead, clients: lead, payments: lead } },
      },
    };
  },
};
