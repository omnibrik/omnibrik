// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Учебный центр: ученик закреплён за группой, платят помесячно, а договариваются с родителем. Расписание, пробное и перекличка общие со студией (recipes/classes.ts).
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { ReportConfig } from '@crm/shared/report';
import type { BaseGrant } from '@crm/shared/rights';
import type { Block } from '@crm/shared/section';
import { all, any, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { asSchool, change, classRecipes, every, find, groupBase, GROUPS, groups, guest, guestForm, lessonBase, LESSONS, lessons, seatBase, seatPay, SEATS, seats, trials, TRIAL } from '../recipes/classes.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { board, count, howMany, onDate, tell } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, REPORTS, roles, seen } from './common.ts';
import { BOSS, except, income, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const PUPILS = 'bases.enrolments';
const MEMBER = choice('group', 'Из группы', 'green');
const EXTRA = choice('extra', 'Отработка', 'blue');
const LEFT = [choice('price', 'Дорого', 'gold'), choice('time', 'Не подходит время', 'blue'), choice('bored', 'Не интересно', 'red'), choice('teacher', 'Не сошлись с преподавателем', 'violet'), choice('move', 'Переехали', 'teal'), choice('end', 'Закончил курс', 'green'), choice('else', 'Другое', 'slate')];
const people = clients(client.parent, client.born, client.health, client.from, client.agree, client.last);
const teams = groups(
  field('grp_level', 'Уровень или возраст', 'text', { hint: 'Например, 7-9 лет или с нуля' }), field('grp_price', 'Цена за месяц', 'money'),
  field('grp_taken', 'Учится', 'rollup', { linkBaseId: PUPILS, via: 'enr_group', op: 'count', where: all(when('enr_status', 'eq', 'on')) }),
  field('grp_free', 'Свободно мест', 'formula', { resultType: 'number', expr: 'если(пусто({grp_places}); ""; макс({grp_places} - {grp_taken}; 0))' }),
);
const pupils: FieldDef[] = [
  field('enr_name', 'Ученик и группа', 'text', must), field('enr_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('enr_group', 'Группа', 'link', { ...must, linkBaseId: GROUPS }), field('enr_teacher', 'Преподаватель', 'user', { owner: true }),
  field('enr_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Учится', 'green'), choice('wait', 'Ждёт место', 'violet'), choice('pause', 'Перерыв', 'gold'), choice('off', 'Ушёл', 'slate')] }),
  field('enr_from', 'Учится с', 'date'), field('enr_price', 'Платит в месяц', 'money', { hint: 'Скидка? Поставьте свою цену. Пусто: счёт не выставляется' }), field('enr_billed', 'Счета выставлены по', 'date', { hint: 'Последний день оплаченного или выставленного месяца. Ставит процесс, чтобы не выставить дважды' }),
  field('enr_missed', 'Пропусков подряд', 'number', { hint: 'Считает процесс «Занятие прошло»' }), field('enr_back', 'Вернётся', 'date', { showWhen: all(when('enr_status', 'eq', 'pause')), hint: 'За три дня до этого дня придёт задача позвонить' }),
  field('enr_care', 'Что важно знать', 'long', { personal: true, hint: 'Аллергия, особенности, кто забирает. Видит преподаватель группы' }), field('enr_until', 'Ушёл с', 'date'), field('enr_why', 'Почему ушёл', 'list', { options: LEFT }),
];
const bases: Record<string, FieldDef[]> = {
  clients: people, groups: teams, enrolments: pupils, lessons: lessons(field('lsn_topic', 'Тема', 'text'), field('lsn_home', 'Что задано', 'long')),
  attendance: seats({ how: [MEMBER, TRIAL, EXTRA], stays: 'Записался в группу' }, field('att_pupil', 'Ученик группы', 'link', { linkBaseId: PUPILS })),
  payments: payments(seatPay, field('enr_tell', 'Сказать об оплате', 'bool', { hint: 'Ставит процесс: сообщение о счёте не дошло' })),
};

/** Последний день месяца, в котором стоит эта дата. За него счёт уже есть, и следующий придёт только в новом месяце. */
const monthEnd = (day: string) => `конецмесяца({${day}})`; // без перевода: формула
/** Счёта за этот месяц ещё нет. */
const unpaid = (): Filter => any(when('enr_billed', 'empty'), when('enr_billed', 'lt', { ref: 'today' }));
/** Ученики группы попадают в «Посещения» прямо перед перекличкой. Кто предупредил и отмечен заранее, того второй раз не добавляют. */
const roster = (at: string): Step[] => {
  const id = at.replace('_self', '');
  return [
    count(`${id}_day`, 'День занятия', 'date', 'adddays({row.lsn_at}; 0)'),
    // Кто начнёт позже, того на занятии ещё не ждут: ни пропусков, ни звонков родителям.
    every(`${id}_team`, 'Добавить учеников группы', PUPILS, { match: 'all', items: [when('enr_group', 'has', { ref: 'row.lsn_group' }), when('enr_status', 'eq', 'on'), any(when('enr_from', 'empty'), when('enr_from', 'lte', { ref: `data.${id}_day` }))] },
      find(`${id}_inlist`, SEATS, all(when('att_lesson', 'has', { ref: `step.${at}.rowId` }), when('att_client', 'has', { ref: `step.${id}_team.enr_client` }))),
      condition(`${id}_there`, 'Уже в списке?', branch(`${id}_there_yes`, 'Да', all(when(`step.${id}_inlist.rowId`, 'filled'))), branch(`${id}_there_no`, 'Нет', null,
        record(`${id}_put`, 'create', SEATS, 'source', { att_name: ref(`step.${id}_team.enr_name`), att_client: ref(`step.${id}_team.enr_client`), att_lesson: ref(`step.${at}.rowId`), att_kind: val('group'), att_status: val('booked'), att_care: ref(`step.${id}_team.enr_care`), att_pupil: ref(`step.${id}_team.rowId`), att_coach: ref('row.lsn_coach') })))),
  ];
};
/** Ученик группы был: пропусков подряд снова ноль. Не был: на один больше. */
const missedInRow = (id: string, step: Step): Step => condition(id, 'Учится в группе?', branch(`${id}_yes`, 'Да', all(when('step.gdn_each.att_pupil', 'filled')), step), branch(`${id}_no`, 'Нет', null));
const shared = () => {
  const list = classRecipes({
    coach: 'teacher', family: true, how: [TRIAL], howDesk: [TRIAL, EXTRA], places: 'row.grp_free', queue: false, roster, about: ['from'], stay: { label: 'Записался в группу', hint: 'Остаётся? Оформите кнопкой «Зачислить в группу»' },
    mark: {
      form: [field('gdn_topic', 'Тема занятия', 'text'), field('gdn_home', 'Что задано', 'long')], set: { lsn_topic: ref('data.gdn_topic'), lsn_home: ref('data.gdn_home') },
      came: [missedInRow('gdn_reset', record('gdn_zero', 'update', PUPILS, 'ref:step.gdn_each.att_pupil', { enr_missed: val(0) }))],
      missed: [missedInRow('gdn_more', { ...record('gdn_plus', 'update', PUPILS, 'ref:step.gdn_each.att_pupil', {}), set: [{ fieldId: 'enr_missed', op: 'add', value: val(1) }] } as Step)],
    },
  });
  const own = (key: string, name: string, about?: string) => ({ [key]: { ...list[key], name, ...(about ? { about } : {}) } });
  return {
    ...own('class_week', 'Расписание уроков составляется само'), ...own('class_desk', 'Записать на пробное или отработку'), ...own('class_remind', 'Напомнить об уроке'), ...own('class_off', 'Урок отменили'), ...own('class_rest', 'Перерыв в учебной группе'), ...own('class_moved', 'Урок перенесли'), ...own('class_trial', 'После пробного урока'),
    ...own('class_link', 'Запись на пробное по ссылке', 'Родитель сам видит группы, время и свободные места и записывает ребёнка на пробное. Не знает, что выбрать? Ему позвонят и подберут.'),
    ...own('class_done', 'Урок прошёл', 'Преподаватель отмечает только отсутствующих и пишет, что задал. Журнал, пропуски и плата за занятие считаются сами.'),
  };
};
/** За что счёт: ученик, группа и этот месяц. */
const MONTH = { expr: 'текст({row.enr_name}; ", "; месяц(сегодня()))' };
const waiting: Filter = all(when('enr_group', 'has', { ref: 'row.enr_group' }), when('enr_status', 'eq', 'wait'));
const only2 = (said: string, x: string) => ({ showWhen: all(when(said, 'eq', x)), requiredWhen: all(when(said, 'eq', x)) });
const paying = [when('enr_status', 'eq', 'on'), when('enr_price', 'gt', 0)];

/** За что первая оплата: ученик, группа и месяц. */
const FIRST = { expr: 'текст({step.pnw_card.enr_name}; ", "; месяц({data.pnw_month}))' };
const paid = (id: string): Step => record(id, 'create', PAYMENTS, 'source', { pm_what: FIRST, pm_client: ref('step.pnw_one.rowId'), pm_sum: ref('data.pnw_sum'), pm_status: val('paid'), pm_paid: ref('today') });

const flows = () => ({
  ...tuned(shared(), bases, 'class_week', 'class_rest', 'class_moved', 'class_link', 'class_desk', 'class_remind', 'class_done', 'class_off', 'class_trial'),
  pupil_new: process({
    group: 'sales', gain: 'Ученик, группа и первая оплата в одной форме. Дальше счета каждый месяц выставляются сами.',
    name: 'Зачислить в группу', about: 'Выбрали ученика и группу, и он в списках преподавателя, а первая оплата в «Оплатах». Мест больше нет? Он встанет в очередь.', icon: 'graduation-cap', kind: 'sales',
    def: def({
      title: 'Зачисление: {{data.pnw_group}}',
      form: [
        ...guestForm('pnw', true, ['from']), field('pnw_group', 'Группа', 'link', { ...must, linkBaseId: GROUPS, where: all(when('grp_status', 'eq', 'on')) }), field('pnw_from', 'С какого дня', 'date', { ...must, default: ref('today') }),
        field('pnw_price', 'Сколько платит в месяц', 'money', { default: ref('data.pnw_group.grp_price'), hint: 'Для одного ученика цена может быть своей' }),
        field('pnw_sum', 'Сколько за первый месяц', 'money', { default: ref('data.pnw_group.grp_price'), hint: 'Начинает с середины? Поставьте меньше. Дальше счёт выставится первого числа' }),
        field('pnw_paid', 'Уже заплатил', 'bool', { showWhen: all(when('pnw_sum', 'gt', 0)) }), field('pnw_care', 'Что важно знать преподавателю', 'long', { personal: true, hint: 'Аллергия, особенности, кто забирает' }),
      ],
      steps: [
        ...guest('pnw', { chosen: true, family: true, about: ['from'] }),
        find('pnw_twice', PUPILS, all(when('enr_client', 'has', { ref: 'step.pnw_one.rowId' }), when('enr_group', 'has', { ref: 'data.pnw_group' }), when('enr_status', 'in', ['on', 'pause', 'wait']))),
        condition('pnw_already', 'Уже есть в этой группе?', branch('pnw_there', 'Да', all(when('step.pnw_twice.rowId', 'filled')), end('pnw_stop', 'Этот ученик уже есть в этой группе')), branch('pnw_fresh', 'Нет', null)),
        // Месяц, за который берут сейчас. В августе зачисляют с сентября: второй счёт за сентябрь не придёт. Вписали того, кто учится давно: это текущий месяц.
        count('pnw_month', 'За какой месяц платит', 'date', 'if({data.pnw_from} > today(); {data.pnw_from}; today())'),
        {
          ...record('pnw_card', 'create', PUPILS, 'source', {
            enr_name: { expr: 'текст({step.pnw_one.cl_name}; ", "; {data.pnw_group.grp_name})' }, enr_client: ref('step.pnw_one.rowId'), enr_group: ref('data.pnw_group'), enr_status: val('on'), enr_from: ref('data.pnw_from'), enr_price: ref('data.pnw_price'),
            enr_billed: { expr: monthEnd('data.pnw_month') }, enr_missed: val(0), enr_care: ref('data.pnw_care'),
          }),
          owner: { kind: 'ref', ref: 'data.pnw_group.grp_coach', otherwise: { kind: 'starter' } },
        } as Step,
        howMany('pnw_n', 'Сколько учится', PUPILS, all(when('enr_group', 'has', { ref: 'data.pnw_group' }), when('enr_status', 'eq', 'on'))),
        condition('pnw_room', 'Место есть?',
          branch('pnw_full', 'Нет', all(when('data.pnw_group.grp_places', 'filled'), when('data.pnw_n', 'gt', { ref: 'data.pnw_group.grp_places' })), record('pnw_queue', 'update', PUPILS, 'step:pnw_card', { enr_status: val('wait') }),
            // Деньги уже взяли, и они видны в «Оплатах». Не взяли: счёт появится, когда найдётся место.
            condition('pnw_early', 'Уже заплатил?', branch('pnw_early_yes', 'Да', all(when('data.pnw_sum', 'gt', 0), when('data.pnw_paid', 'eq', true)), paid('pnw_kept')), branch('pnw_early_no', 'Нет', null, record('pnw_later_bill', 'update', PUPILS, 'step:pnw_card', { enr_billed: CLEAR }))),
            end('pnw_wait', 'Мест в группе нет. Ученик ждёт место', 'ok')),
          branch('pnw_fine', 'Да', null)),
        condition('pnw_money', 'Как с оплатой?',
          branch('pnw_now', 'Уже заплатил', all(when('data.pnw_sum', 'gt', 0), when('data.pnw_paid', 'eq', true)), paid('pnw_income')),
          branch('pnw_later', 'Заплатит позже', all(when('data.pnw_sum', 'gt', 0)), record('pnw_debt', 'create', PAYMENTS, 'source', { pm_what: FIRST, pm_client: ref('step.pnw_one.rowId'), pm_sum: ref('data.pnw_sum'), pm_until: { expr: 'если(дней(сегодня(); {data.pnw_from}) > 5; {data.pnw_from}; плюсдней(сегодня(); 5))' }, pm_status: val('wait') })),
          branch('pnw_free', 'Ничего не должен', null)),
      ],
    }),
  }, bases),
  pupil_bill: process({
    group: 'money', gain: 'Счёт за месяц есть у каждого, кто учится, а кто не заплатил, видно сразу.',
    name: 'Счета за месяц', about: 'Первого числа каждому ученику сам выставляется счёт, и родитель получает сообщение. До кого оно не дошло, тем скажет ресепшен: список готов.', icon: 'receipt', kind: 'payments',
    asks: { time: { name: 'Во сколько выставлять', kind: 'time', at: 'start.time' } },
    def: def({
      start: { kind: 'schedule', every: 'month', day: 1, time: '10:00' }, title: 'Счета за месяц',
      steps: [
        count('pbl_month', 'За какой месяц', 'text', 'month(today())'), count('pbl_end', 'Последний день месяца', 'date', monthEnd('today')), count('pbl_until', 'Оплатить до', 'date', 'adddays(today(); 5)'),
        every('pbl_each', 'Каждому ученику', PUPILS, { match: 'all', items: [...paying, any(when('enr_from', 'empty'), when('enr_from', 'lte', { ref: 'today' })), unpaid()] },
          // Сначала отметка, потом счёт: второй раз за тот же месяц он не появится.
          record('pbl_mark', 'update', PUPILS, 'step:pbl_each', { enr_billed: ref('data.pbl_end') }),
          record('pbl_card', 'create', PAYMENTS, 'source', { pm_what: { expr: 'текст({step.pbl_each.enr_name}; ", "; {data.pbl_month})' }, pm_client: ref('step.pbl_each.enr_client'), pm_sum: ref('step.pbl_each.enr_price'), pm_until: ref('data.pbl_until'), pm_status: val('wait') }),
          tell('pbl_say', 'step.pbl_each.enr_client', 'Здравствуйте! Счёт за {{data.pbl_month}}: {{step.pbl_each.enr_name}}, {{step.pbl_each.enr_price}}. Оплатить можно до {{data.pbl_until}}. Вопросы? Просто ответьте на это сообщение.', record('pbl_ring', 'update', PAYMENTS, 'step:pbl_card', { enr_tell: val(true) }))),
        howMany('pbl_n', 'Скольким сказать', PAYMENTS, all(when('enr_tell', 'eq', true), when('pm_status', 'eq', 'wait'))),
        condition('pbl_need', 'Есть кому сказать?', branch('pbl_yes', 'Да', all(when('data.pbl_n', 'gt', 0)),
          task('pbl_call', role('desk'), 'говорит об оплате за {{data.pbl_month}} тем, до кого не дошло сообщение: {{data.pbl_n}}. Они отмечены в базе «Оплаты», оплатить нужно до {{data.pbl_until}}', workdays(3)),
          change('pbl_told', PAYMENTS, all(when('enr_tell', 'eq', true)), { enr_tell: val(false) })), branch('pbl_no', 'Нет', null)),
      ],
    }),
  }, bases),
  pupil_month: process({
    group: 'money', gain: 'Кто пришёл из очереди или вернулся с перерыва посреди месяца, не занимается в долг до первого числа.',
    name: 'Счёт за неполный месяц', about: 'Ученик начал или вернулся, а счёта за этот месяц ещё нет: ресепшен называет сумму, и она попадает в «Оплаты». Дальше счета приходят как у всех.', icon: 'receipt', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: PUPILS, on: 'change', filter: { match: 'all', items: [...paying, any(when('enr_from', 'empty'), when('enr_from', 'lte', { ref: 'today' })), unpaid()] } }, title: 'Счёт за остаток месяца: {{row.enr_name}}',
      steps: [
        // Сначала отметка: первого числа второй счёт за этот же месяц не придёт, даже если задача ещё открыта.
        record('pmo_mark', 'update', PUPILS, 'source', { enr_billed: { expr: monthEnd('today') } }),
        task('pmo_ask', role('desk'), 'называет, сколько ученик платит до конца месяца: {{row.enr_name}}', workdays(1), [
          field('pmo_sum', 'Сумма', 'money', { ...must, default: ref('row.enr_price'), hint: 'Осталось полмесяца? Поставьте меньше. Ноль: платить не нужно' }), field('pmo_paid', 'Уже заплатил', 'bool'),
        ], { late: 'lead' }),
        condition('pmo_what', 'Как с оплатой?',
          branch('pmo_now', 'Уже заплатил', all(when('data.pmo_sum', 'gt', 0), when('data.pmo_paid', 'eq', true)), record('pmo_income', 'create', PAYMENTS, 'source', { pm_what: MONTH, pm_client: ref('row.enr_client'), pm_sum: ref('data.pmo_sum'), pm_status: val('paid'), pm_paid: ref('today') })),
          branch('pmo_later', 'Заплатит позже', all(when('data.pmo_sum', 'gt', 0)), record('pmo_debt', 'create', PAYMENTS, 'source', { pm_what: MONTH, pm_client: ref('row.enr_client'), pm_sum: ref('data.pmo_sum'), pm_until: { expr: 'плюсдней(сегодня(); 5)' }, pm_status: val('wait') })),
          branch('pmo_free', 'Платить не нужно', null)),
      ],
    }),
  }, bases),
  pupil_place: process({
    group: 'clients', gain: 'Место в полной группе не пустует, а тот, кто ждал, узнаёт о нём первым.',
    name: 'Место в группе освободилось', about: 'Ученик ушёл или взял перерыв, а в группе кто-то ждёт: ресепшен предлагает место. Согласились? Ученик уже в списках, и счёт за остаток месяца выставлен.', icon: 'clock', kind: 'clients',
    def: def({
      start: { kind: 'row', baseId: PUPILS, on: 'change', filter: all(when('enr_status', 'in', ['off', 'pause'])) }, title: 'Место освободилось: {{row.enr_group}}',
      steps: [
        howMany('ppl_n', 'Сколько ждут', PUPILS, waiting), condition('ppl_need', 'Есть кому предложить?', branch('ppl_yes', 'Да', all(when('data.ppl_n', 'gt', 0))), branch('ppl_no', 'Нет', null, end('ppl_quiet', 'Место никто не ждёт', 'ok'))),
        task('ppl_call', role('desk'), 'предлагает освободившееся место: {{row.enr_group}}. Ждут: {{data.ppl_n}}', workdays(1), [field('ppl_who', 'Кого берём', 'link', { linkBaseId: PUPILS, where: waiting, hint: 'Никому не подошло? Оставьте пустым' })], { late: 'lead' }),
        condition('ppl_what', 'Кто-то согласился?', branch('ppl_go', 'Да', all(when('data.ppl_who', 'filled')), record('ppl_set', 'update', PUPILS, 'ref:data.ppl_who', { enr_status: val('on'), enr_from: ref('today'), enr_missed: val(0) })), branch('ppl_none', 'Нет', null)),
      ],
    }),
  }, bases),
  pupil_missed: process({
    group: 'clients', gain: 'Ребёнок не перестаёт ходить молча: после второго пропуска подряд родителям звонят, пока его ещё можно вернуть.',
    name: 'Ученик пропускает', about: 'Два пропуска подряд, и ресепшен узнаёт, что случилось. Нужен перерыв? Напомнят, когда он закончится. Уходит? Останется причина, а место освободится.', icon: 'bell', kind: 'clients',
    def: def({
      start: { kind: 'row', baseId: PUPILS, on: 'change', filter: all(when('enr_status', 'eq', 'on'), when('enr_missed', 'gte', 2)) }, title: 'Пропускает: {{row.enr_name}}',
      steps: [
        task('pms_call', role('desk'), 'узнаёт, почему пропускает: {{row.enr_name}}. Говорить с: {{row.enr_client.cl_parent}}, {{row.enr_client.cl_phone}}', workdays(1), [
          field('pms_said', 'Что случилось', 'list', { ...must, options: [choice('back', 'Вернётся на занятия', 'green'), choice('pause', 'Нужен перерыв', 'gold'), choice('off', 'Уходит', 'red')] }),
          field('pms_day', 'Когда вернётся', 'date', only2('pms_said', 'pause')), field('pms_why', 'Почему уходит', 'list', { ...only2('pms_said', 'off'), options: LEFT }),
        ], { late: 'lead' }),
        condition('pms_what', 'Что случилось?',
          branch('pms_back', 'Вернётся на занятия', all(when('data.pms_said', 'eq', 'back')), record('pms_zero', 'update', PUPILS, 'source', { enr_missed: val(0) })),
          branch('pms_pause', 'Нужен перерыв', all(when('data.pms_said', 'eq', 'pause')), record('pms_rest', 'update', PUPILS, 'source', { enr_status: val('pause'), enr_back: ref('data.pms_day'), enr_missed: val(0) })),
          branch('pms_off', 'Уходит', null, record('pms_left', 'update', PUPILS, 'source', { enr_status: val('off'), enr_until: ref('today'), enr_why: ref('data.pms_why'), enr_missed: val(0) }), notify('pms_tell', role('owner'), 'Ученик уходит: {{row.enr_name}}'))),
      ],
    }),
  }, bases),
  pupil_back: process({
    group: 'clients', gain: 'После каникул возвращаются свои ученики, и искать новых с нуля не нужно.',
    name: 'Перерыв заканчивается', about: 'За три дня до конца перерыва родителю звонят: возвращаются, ждут ещё или уходят. Никто не потеряется за лето.', icon: 'rotate-ccw', kind: 'clients',
    def: onDate('pbk', {
      base: PUPILS, field: 'enr_back', shift: { n: 3, unit: 'day', dir: 'before' }, open: [when('enr_status', 'eq', 'pause')], title: 'Перерыв заканчивается: {{row.enr_name}}', who: role('desk'), ask: 'зовёт обратно после перерыва: {{row.enr_name}}, {{row.enr_client.cl_phone}}', due: workdays(2), question: ['Что решили', 'Что решили?'],
      next: { id: 'later', label: 'Ещё перерыв', color: 'gold', day: 'До какого дня' },
      ends: [
        { id: 'back', label: 'Возвращается', color: 'green', set: { enr_status: val('on'), enr_back: CLEAR, enr_missed: val(0) } },
        { id: 'off', label: 'Уходит', color: 'red', form: [field('pbk_why', 'Почему', 'list', { ...must, options: LEFT })], set: { enr_status: val('off'), enr_until: ref('today'), enr_back: CLEAR, enr_why: ref('data.pbk_why') } },
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const calendar = (title: string, filter: Filter = only(is('lsn_status', 'in', ['plan', 'done']))): Block => ({ id: 'week', kind: 'base', width: 'full', title, baseId: LESSONS, view: 'calendar', calendar: 'week', field: 'lsn_at', columns: ['lsn_name', 'lsn_coach', 'lsn_free'], filter });
const table = (id: string, title: string, baseId: string, columns: string[], filter: Filter, width: Block['width'] = 'full'): Block => ({ id, kind: 'base', width, title, baseId, view: 'table', field: null, columns, filter });
const filled: ReportConfig = report('base', GROUPS, { view: 'table', period: period('all'), filter: only(is('grp_status', 'eq', 'on')), groups: [by('grp_name')], limit: 50, measures: [calc('taken', 'Учится', 'sum', 'grp_taken'), calc('places', 'Мест', 'sum', 'grp_places')] });
const gone: ReportConfig = report('base', PUPILS, { view: 'shares', period: period('year', 'enr_until'), filter: only(is('enr_status', 'eq', 'off')), groups: [by('enr_why')], measures: [amount('n', 'Учеников')] });
/** Группа, ученики и занятия преподавателя: только его. */
const mine: BaseGrant = { ...look, view: 'own' };

export const school: Builtin = {
  id: 'school', icon: 'graduation-cap', name: 'Учебный центр, курсы, детский центр',
  about: 'Группы, расписание и журнал. Преподаватель отмечает только отсутствующих, счета за месяц выставляются сами, а вы сразу видите, кто не заплатил и кто начал пропускать.',
  group: 'learning', words: 'школа учёба ученики группы уроки английский языки кружок секция развивашки подготовка к школе экзамены робототехника программирование рисование музыкальная художественная автошкола',
  fits: ['Языковая школа', 'Детский развивающий центр', 'Подготовка к экзаменам', 'Музыкальная и художественная школа', 'Детская секция'],
  lacks: 'Онлайн-уроков и проверки домашних заданий здесь нет. Занимаются группами: записи к преподавателю на свободный час, например на вождение, нет. Не заменяет документы об обучении, которые требует ваша страна, а оплату вы отмечаете сами: приёма карт нет.', later: ['telegram', 'mail', 'site'],
  examples: {
    school_groups: [
      { scg_name: 'Английский, начальный', scg_level: '7-9 лет', scg_days: ['d2', 'd4'], scg_places: 8, scg_minutes: 60 }, { scg_name: 'Подготовка к школе', scg_level: '5-6 лет', scg_days: ['d1', 'd3', 'd5'], scg_places: 10, scg_minutes: 45 }, { scg_name: 'Рисование', scg_level: '6-10 лет', scg_days: ['d6'], scg_places: 10, scg_minutes: 90 },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'debts', 'from'),
        { name: 'Сколько учеников в группах', about: 'Сколько учится в каждой группе и сколько в ней мест: видно, куда набирать', roles: ['owner'], config: filled },
        { name: 'Почему уходят ученики', about: 'Причины, по которым ученики ушли в этом году', roles: ['owner'], config: gone },
        { name: 'Как посещают занятия', about: 'Сколько раз ученики были и не были на занятиях за 30 дней', roles: ['owner'], config: report('base', SEATS, { view: 'shares', period: period('days30', 'att_at'), filter: only(is('att_status', 'in', ['came', 'missed', 'cancel'])), groups: [by('att_status')], measures: [amount('n', 'Посещений')] }) },
        { ...trials(['owner']), name: 'Что после пробного урока' },
      ],
      sections: [
        {
          name: 'Школа сегодня', icon: 'calendar', roles: ['desk', 'owner'],
          blocks: [
            tasks, start('Начать', 'class_desk', 'pupil_new'), calendar('Расписание'), owe, table('free', 'Группы и свободные места', GROUPS, ['grp_name', 'grp_level', 'grp_days', 'grp_taken', 'grp_free', 'grp_price'], only(is('grp_status', 'eq', 'on'))),
            { id: 'pupils', kind: 'base', width: 'full', title: 'Ученики', baseId: PUPILS, view: 'board', field: 'enr_status', columns: ['enr_name', 'enr_missed', 'enr_back'], filter: only(is('enr_status', 'ne', 'off')) },
          ],
        },
        {
          name: 'Мои группы', icon: 'graduation-cap', roles: ['teacher'],
          blocks: [
            calendar('Моё расписание', only(is('lsn_status', 'in', ['plan', 'done']), is('lsn_coach', 'eq', { ref: 'me' }))), tasks, table('pupils', 'Мои ученики', PUPILS, ['enr_name', 'enr_missed', 'enr_care'], only(is('enr_status', 'eq', 'on'))),
            table('past', 'Что проходили и задавали', LESSONS, ['lsn_title', 'lsn_topic', 'lsn_home'], only(is('lsn_status', 'eq', 'done'), is('lsn_coach', 'eq', { ref: 'me' }))),
          ],
        },
        {
          name: 'Дела школы', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Преподаватели.** Добавьте их на странице «Сотрудники» с ролью «Преподаватель». Ведёте сами? Дайте эту роль и себе.\n- **Группы.** В базе «Группы» укажите преподавателя, места, цену за месяц и день и время ближайшего занятия. Через минуту расписание на две недели появится в календаре.\n- **Ученики.** Тех, кто уже учится, добавьте кнопкой «Зачислить в группу»: первого числа счета выставятся сами.\n- **Плата преподавателю.** Впишите её у группы в поле «Ведущему за занятие»: она начислится сама после каждого занятия. Пусто: ничего не начисляется.\n- **Ссылка для родителей.** Откройте процесс «Запись на пробное по ссылке», шаг «Старт», и поставьте ссылку на сайт и в соцсети.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, show('active', 'third', 'Учеников сейчас', report('base', PUPILS, { view: 'number', period: period('all'), filter: only(is('enr_status', 'eq', 'on')), measures: [amount('n', 'Учеников')] })),
            show('left', 'third', 'Ушли за месяц', report('base', PUPILS, { view: 'number', compare: 'prev', period: period('month', 'enr_until'), filter: only(is('enr_status', 'eq', 'off')), measures: [amount('n', 'Учеников', undefined, 'down')] })),
            show('filled', 'half', 'Сколько учеников в группах', filled), show('gone', 'half', 'Почему уходят ученики', gone), show('owes', 'half', 'Кто должен', REPORTS.debts.config),
          ],
        },
      ],
    });
    // Базы, поля и процессы занятий у школы свои: рядом может стоять студия, а приставки grp_, lsn_ и att_ здесь только запись.
    return asSchool({
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'sales', 'clients', 'payments'), roles: roles('desk', 'teacher', 'owner'), inbox: INBOX, processes: flows(),
      bases: {
        ...CORE.bases, clients: clientBase(people, 'Ученики: как зовут, кто приводит и по какому телефону звонить'), groups: groupBase(teams, 'Кто, когда и чему учится, сколько стоит и есть ли места. По этим строкам само составляется расписание'),
        enrolments: { ...base('Ученики в группах', 'graduation-cap', 'Кто в какой группе учится, сколько платит и не пропускает ли', pupils), views: board('enr_status') }, lessons: lessonBase(bases.lessons, 'Расписание и журнал: что было на занятии и что задано'), attendance: seatBase(bases.attendance), payments: paymentBase(bases.payments),
      },
      rights: {
        desk: {
          ...v.rights('desk'), inbox: 'all', caps: ['personal'],
          bases: { clients: work, groups: { ...look, hidden: ['grp_pay'] }, enrolments: { ...work, create: false, readonly: ['enr_billed'] }, lessons: work, attendance: work, payments: { ...work, readonly: ['pm_booked'] } },
          kinds: { visits: run('own'), sales: run('own'), clients: run('own'), payments: { ...run('all'), start: false } },
        },
        // Телефонов родителей, оплат и чужих групп преподаватель не видит.
        teacher: {
          ...v.rights('teacher'), caps: ['personal'],
          bases: {
            groups: { ...mine, hidden: ['grp_price', 'grp_pay'] }, enrolments: { ...mine, hidden: ['enr_client', 'enr_price', 'enr_billed', 'enr_why'] }, lessons: { ...own, view: 'all', create: false, readonly: except(bases.lessons, 'lsn_topic', 'lsn_home') },
            attendance: { ...own, create: false, readonly: except(bases.attendance, 'att_note'), hidden: ['att_client', 'att_ring', 'att_why', 'att_sum'] },
          },
          kinds: { visits: { ...run('own'), start: false } },
        },
        owner: { ...v.rights('owner'), inbox: 'all', caps: BOSS, bases: { clients: keep, groups: keep, enrolments: keep, lessons: keep, attendance: keep, payments: keep, staff: work }, kinds: { visits: lead, sales: lead, clients: lead, payments: lead } },
      },
    });
  },
};
