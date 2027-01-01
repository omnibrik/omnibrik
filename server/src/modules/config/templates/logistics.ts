// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Грузоперевозки и доставка: рейс от заявки до оплаты. Водитель отмечает погрузку и выгрузку и не видит ставок, перевозчику платят только после документов.
import type { FieldDef } from '@crm/shared/fields';
import type { Operand, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, CLEAR, condition, end, field, hours, money, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { count, dropPay, onlyFor, orderByHand, orderByLink, owedFields, owes, pause, REFUSED, selfRow, settle, settleForm, showFor, someone, spendFix, spendOn, untilDay, type NewOrder } from '../recipes/orders.ts';
import { board, calendar, howMany, onDate, tell, unless, weekly } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, REPORTS, roles, seen } from './common.ts';
import { BOSS, except, income, owe, start, tasks } from './front.ts';
import { ACCOUNT, base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const FREIGHTS = 'bases.freights';
const TRUCKS = 'bases.trucks';
const going = ['find', 'plan', 'road'];
const carried = ['there', 'pay', 'done'];
const freights: FieldDef[] = [
  field('frt_name', 'Рейс', 'text', { ...must, hint: 'Откуда и куда' }), field('frt_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('frt_cargo', 'Груз', 'text', { hint: 'Что везём, вес, объём, сколько мест' }),
  field('frt_from', 'Откуда', 'text', { hint: 'Адрес погрузки' }), field('frt_to', 'Куда', 'text', { hint: 'Адрес выгрузки' }), field('frt_people', 'С кем говорить на месте', 'long', { hint: 'Имена и телефоны на погрузке и выгрузке, пропуск, часы работы' }),
  field('frt_load', 'Погрузка', 'datetime'), field('frt_unload', 'Выгрузка', 'datetime'), field('frt_truck', 'Машина', 'link', { linkBaseId: TRUCKS }),
  field('frt_driver', 'Водитель', 'user', { owner: true, hint: 'Только ваш сотрудник. Чужой водитель записан в карточке машины, за него отмечает логист' }),
  field('frt_status', 'Статус', 'list', {
    initial: { value: 'find' },
    options: [choice('find', 'Ищем машину', 'gold'), choice('plan', 'Назначен', 'violet'), choice('road', 'В пути', 'blue'), choice('there', 'Ждём документы', 'orange'), choice('pay', 'Ждём оплату', 'teal'), choice('done', 'Закрыт', 'green'), choice('lost', 'Отказ', 'red')],
  }),
  field('frt_price', 'Ставка клиенту', 'money'), ...owedFields('frt_price', { paid: 'frt_paid', left: 'frt_left', link: 'frt_pay' }), field('frt_carrier', 'Платим перевозчику', 'money', { hint: 'Для своей машины оставьте пустым' }), field('frt_spent', 'Потрачено в рейсе', 'money', { hint: 'Складывает процесс «Расход рейса». Сами не меняйте' }),
  field('frt_profit', 'Заработали', 'formula', { resultType: 'money', expr: '{frt_price} - {frt_carrier} - {frt_spent}' }), field('frt_photo', 'Фото груза', 'file'), field('frt_paper', 'Накладная', 'file'), field('frt_note', 'Простой и замечания', 'long'),
  field('frt_manager', 'Кто ведёт', 'user'), field('frt_why', 'Почему отказ', 'list', { options: REFUSED, showWhen: all(when('frt_status', 'eq', 'lost')) }),
];
const trucks: FieldDef[] = [
  field('trk_name', 'Машина', 'text', { ...must, hint: 'Марка и номер' }), field('trk_whose', 'Чья', 'list', { options: [choice('own', 'Своя', 'green'), choice('hired', 'Перевозчика', 'violet')] }), field('trk_body', 'Кузов', 'text', { hint: 'Тент, фургон, рефрижератор, самосвал' }), field('trk_load', 'Сколько берёт, тонн', 'number'),
  field('trk_driver', 'Водитель', 'user', { owner: true, hint: 'Если он ваш сотрудник' }), field('trk_contact', 'Перевозчик и его водитель', 'text'), field('trk_phone', 'Телефон водителя', 'phone'), field('trk_until', 'Документы действуют до', 'date', { hint: 'Страховка, осмотр, разрешения: ближайший срок. За две недели придёт задача' }), field('trk_docs', 'Документы', 'file'),
  field('trk_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Ездит', 'green'), choice('off', 'Не ездит', 'slate')] }),
];
const bases: Record<string, FieldDef[]> = {
  clients: clients(
    client.contact, client.agree, client.last, field('frc_delay', 'Отсрочка оплаты, дней', 'number', { hint: 'По договору. По ней считается срок оплаты рейса' }),
    field('frc_going', 'Рейсов в работе', 'rollup', { linkBaseId: FREIGHTS, via: 'frt_client', op: 'count', where: all(when('frt_status', 'in', going)) }), field('frc_late', 'Просроченных оплат', 'rollup', { linkBaseId: PAYMENTS, via: 'pm_client', op: 'count', where: all(when('pm_status', 'eq', 'late')) }),
  ),
  freights, trucks, payments: payments(field('frt_pay', 'Рейс', 'link', { linkBaseId: FREIGHTS })),
};

const his = someone('row.frt_manager', 'logist');
const driver = someone('row.frt_driver', 'logist');
const books = role('accountant');
const status = (id: string, x: string, more: Record<string, Operand | typeof CLEAR> = {}): Step => record(id, 'update', FREIGHTS, 'source', { frt_status: val(x), ...more });
/** От рейса отказались: открытые задачи по нему снимаются, и отменённый рейс сам не поедет. */
const alive = (id: string, steps: Step[], then: Step[] = [], ...also: string[]): Step => unless(`${id}_alive`, 'Рейс отменили', all(when('frt_status', 'in', ['lost', ...also])), steps, { then: [...then, end(`${id}_over`, 'Рейс отменили')] });
const intake = (id: 'fln' | 'fnw', manager?: Operand): NewOrder => ({
  base: FREIGHTS, title: '', thanks: 'Спасибо! Мы подберём машину и свяжемся с вами',
  ask: [field(`${id}_from`, 'Откуда', 'text', { ...must, hint: 'Адрес погрузки' }), field(`${id}_to`, 'Куда', 'text', { ...must, hint: 'Адрес выгрузки' }), field(`${id}_cargo`, 'Что везём', 'text', { ...must, hint: 'Вес, объём, сколько мест' }), field(`${id}_load`, 'Когда забрать', 'datetime', must)],
  set: ({ client }) => ({
    frt_name: { expr: `текст({data.${id}_from}; " → "; {data.${id}_to})` }, frt_client: ref(client), frt_cargo: ref(`data.${id}_cargo`), frt_from: ref(`data.${id}_from`), frt_to: ref(`data.${id}_to`), frt_load: ref(`data.${id}_load`), frt_status: val('find'), ...(manager ? { frt_manager: manager } : {}),
  }),
});
/** По каким рейсам тратят и где это складывается. */
const spent = { base: FREIGHTS, label: 'Рейс', where: all(when('frt_status', 'in', ['plan', 'road', ...carried])), total: 'frt_spent', boss: 'owner' };
/** Водитель получает задачу вечером накануне, а не ночью. */
const eve = count('fro_day', 'Накануне погрузки', 'date', { expr: 'плюсдней({row.frt_load}; -1)' });
const flows = () => ({
  freight_link: process({
    group: null, name: 'Заявка на перевозку', about: 'Клиент пишет по ссылке, откуда, куда, что везём и когда забрать. Рейс сразу появляется на доске, и логист ищет машину.', icon: 'inbox', kind: 'sales', def: orderByLink('fln', { ...intake('fln'), title: 'Заявка: {{data.fln_from}} → {{data.fln_to}}' }),
  }, bases),
  freight_new: process({
    group: null, name: 'Новый рейс', about: 'Позвонили или написали: впишите маршрут, груз и время погрузки, а дальше рейс ведёт система. Постоянный клиент второй раз не заводится.', icon: 'truck', kind: 'sales', def: orderByHand('fnw', { ...intake('fnw', ref('req.starter')), title: 'Новый рейс: {{data.fnw_from}} → {{data.fnw_to}}' }),
  }, bases),
  freight_find: process({
    group: 'sales', gain: 'Клиент с просроченной оплатой не получит новый рейс без вашего согласия, а одна машина не поедет в два места.',
    name: 'Найти машину на рейс', about: 'Логист подбирает машину, договаривается о ставке и датах. У клиента просрочена оплата: сначала решает управляющий. Машина уже занята в эти дни: система предупредит.', icon: 'truck', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: FREIGHTS, on: 'change', filter: all(when('frt_status', 'eq', 'find')) }, title: 'Машина на рейс: {{row.frt_name}}',
      steps: [alive('fnd', [
        condition('fnd_debt', 'У клиента есть просроченные оплаты?',
          branch('fnd_debt_yes', 'Да', all(when('row.frt_client', 'filled'), when('row.frt_client.frc_late', 'gt', 0)),
            task('fnd_boss', role('owner'), 'решает, везти ли клиенту с просроченной оплатой: {{row.frt_client}}, {{row.frt_name}}', { n: 4, unit: 'hour', work: true }, [field('fnd_ok', 'Что решили', 'list', { ...must, options: [choice('yes', 'Везём', 'green'), choice('no', 'Не везём, пока не заплатят', 'red')] })], { late: 'lead' }),
            condition('fnd_ban', 'Везём?', branch('fnd_ban_no', 'Нет', all(when('data.fnd_ok', 'eq', 'no')), status('fnd_stop', 'lost'), notify('fnd_news', his, 'Рейс не берём, пока клиент не заплатит: {{row.frt_client}}, {{row.frt_name}}'), end('fnd_closed', 'Клиент не заплатил за прошлые рейсы')), branch('fnd_ban_yes', 'Да', null))),
          branch('fnd_debt_no', 'Нет', null)),
        task('fnd_ask', his, 'ищет машину и подтверждает рейс: {{row.frt_name}}, {{row.frt_cargo}}, погрузка {{row.frt_load}}', { n: 2, unit: 'hour', work: true }, [
          field('fnd_said', 'Чем закончилось', 'list', { ...must, options: [choice('go', 'Рейс подтверждён', 'green'), choice('wait', 'Ещё ищем машину', 'slate'), choice('later', 'Клиент просит связаться позже', 'gold'), choice('no', 'Отказ', 'red')] }),
          field('fnd_truck', 'Машина', 'link', { ...onlyFor('fnd_said', 'go'), linkBaseId: TRUCKS, where: all(when('trk_status', 'eq', 'on')) }), field('fnd_who', 'Кто за рулём', 'user', { ...showFor('fnd_said', 'go'), hint: 'Пусто: водитель из карточки машины' }),
          field('fnd_load', 'Погрузка', 'datetime', { ...onlyFor('fnd_said', 'go'), default: ref('row.frt_load') }), field('fnd_unload', 'Выгрузка', 'datetime', { ...onlyFor('fnd_said', 'go'), default: ref('row.frt_unload') }),
          field('fnd_price', 'Ставка клиенту', 'money', { ...onlyFor('fnd_said', 'go'), default: ref('row.frt_price') }), field('fnd_carrier', 'Платим перевозчику', 'money', { ...showFor('fnd_said', 'go'), hint: 'Для своей машины оставьте пустым' }),
          field('fnd_people', 'С кем говорить на месте', 'long', { ...showFor('fnd_said', 'go'), default: ref('row.frt_people'), hint: 'Имена и телефоны на погрузке и выгрузке' }), field('fnd_day', 'Когда связаться', 'date', onlyFor('fnd_said', 'later')), field('fnd_why', 'Почему отказ', 'list', { ...onlyFor('fnd_said', 'no'), options: REFUSED }),
        ], { late: 'lead' }),
        condition('fnd_what', 'Чем закончилось?',
          branch('fnd_wait', 'Ещё ищем', all(when('data.fnd_said', 'eq', 'wait')), pause('fnd_rest', { n: 2, unit: 'hour', work: true }), back('fnd_retry', 'fnd_ask')),
          branch('fnd_later', 'Связаться позже', all(when('data.fnd_said', 'eq', 'later')), untilDay('fnd_till', 'data.fnd_day'), back('fnd_again', 'fnd_ask')),
          branch('fnd_no', 'Отказ', all(when('data.fnd_said', 'eq', 'no')), status('fnd_lost', 'lost', { frt_why: ref('data.fnd_why') }), end('fnd_end', 'Отказ')),
          branch('fnd_go', 'Рейс подтверждён', null)),
        howMany('fnd_same', 'Рейсов у машины в эти дни', FREIGHTS, all(when('frt_truck', 'has', { ref: 'data.fnd_truck' }), when('frt_status', 'in', ['plan', 'road']), when('frt_load', 'lt', { ref: 'data.fnd_unload' }), when('frt_unload', 'gt', { ref: 'data.fnd_load' }))),
        condition('fnd_busy', 'Машина уже занята?',
          branch('fnd_busy_yes', 'Да', all(when('data.fnd_same', 'gt', 0)),
            task('fnd_twice', his, 'решает: машина {{data.fnd_truck}} в эти дни уже в рейсе. {{row.frt_name}}', { n: 2, unit: 'hour', work: true }, [field('fnd_both', 'Что решили', 'list', { ...must, options: [choice('both', 'Везём вместе: по пути', 'green'), choice('other', 'Подобрать другую', 'gold')] })]),
            condition('fnd_swap', 'Другая машина?', branch('fnd_swap_yes', 'Да', all(when('data.fnd_both', 'eq', 'other')), back('fnd_other', 'fnd_ask')), branch('fnd_swap_no', 'Нет', null))),
          branch('fnd_busy_no', 'Нет', null)),
        condition('fnd_wheel', 'Водителя назвали?',
          branch('fnd_wheel_yes', 'Да', all(when('data.fnd_who', 'filled')), record('fnd_his', 'update', FREIGHTS, 'source', { frt_driver: ref('data.fnd_who') })),
          branch('fnd_wheel_no', 'Нет', null, record('fnd_card', 'update', FREIGHTS, 'source', { frt_driver: ref('data.fnd_truck.trk_driver') }))),
        status('fnd_set', 'plan', {
          frt_truck: ref('data.fnd_truck'), frt_load: ref('data.fnd_load'), frt_unload: ref('data.fnd_unload'), frt_price: ref('data.fnd_price'), frt_carrier: ref('data.fnd_carrier'), frt_people: ref('data.fnd_people'), frt_manager: ref('step.fnd_ask.@by'),
        }),
        tell('fnd_say', 'row.frt_client', 'Здравствуйте! Рейс подтверждён: {{row.frt_name}}. Погрузка {{row.frt_load}}, машина {{row.frt_truck}}.', notify('fnd_mute', his, 'Подтверждение клиенту не ушло: {{row.frt_name}}. Назовите ему день погрузки и машину сами')),
      ])],
    }),
  }, bases),
  freight_road: process({
    group: 'quality', gain: 'Видно, где каждый рейс, без звонков водителю, а простой и повреждения записаны с фото.',
    name: 'Погрузка и выгрузка', about: 'Накануне погрузки водитель получает задачу с адресом, а на месте отмечает, что загрузился, а потом, что выгрузил, с фото накладной. О задержке сразу знает логист, о доставке клиент.', icon: 'map-pin', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: FREIGHTS, on: 'change', filter: all(when('frt_status', 'eq', 'plan')) }, title: 'Рейс: {{row.frt_name}}',
      steps: [alive('fro', [
        notify('fro_tell', driver, 'Новый рейс: {{row.frt_name}}, погрузка {{row.frt_load}}'), eve,
        condition('fro_far', 'До погрузки больше дня?',
          branch('fro_far_yes', 'Да', all(when('data.fro_day', 'gt', { ref: 'today' })), untilDay('fro_wait', 'data.fro_day'), pause('fro_evening', hours(17)), { ...eve, id: 'fro_look' },
            condition('fro_still', 'Рейс ещё в силе?', branch('fro_gone', 'Нет', all(when('row.frt_status', 'ne', 'plan')), end('fro_off', 'Рейс отменили', 'ok')), branch('fro_live', 'Да', null, back('fro_more', 'fro_far')))),
          branch('fro_far_no', 'Нет', null)),
        task('fro_load', driver, 'загружается: {{row.frt_name}}, {{row.frt_from}}, {{row.frt_load}}', workdays(1), [
          field('fro_said', 'Как погрузка', 'list', { ...must, options: [choice('ok', 'Загрузились', 'green'), choice('wait', 'Стоим и ждём', 'gold'), choice('fail', 'Не загрузили', 'red')] }),
          field('fro_photo', 'Фото груза', 'file', { ...showFor('fro_said', 'ok'), hint: 'Пригодится, если груз окажется повреждён' }), field('fro_why', 'Что случилось', 'text', { ...showFor('fro_said', 'wait', 'fail'), requiredWhen: all(when('fro_said', 'in', ['wait', 'fail'])), hint: 'Сколько ждёте и почему' }),
        ], { late: 'lead', due: { ref: 'row.frt_load' }, view: ['row.frt_cargo', 'row.frt_people', 'row.frt_truck'] }),
        condition('fro_what', 'Загрузились?',
          branch('fro_hold', 'Стоим и ждём', all(when('data.fro_said', 'eq', 'wait')), record('fro_idle', 'update', FREIGHTS, 'source', { frt_note: { expr: 'текст({row.frt_note}; " Погрузка: "; {data.fro_why}; ".")' } }), notify('fro_idle_tell', his, 'Простой на погрузке: {{row.frt_name}}. {{data.fro_why}}'), back('fro_idle_back', 'fro_load')),
          branch('fro_fail', 'Не загрузили', all(when('data.fro_said', 'eq', 'fail')),
            task('fro_fix', his, 'решает, что с рейсом: {{row.frt_name}}. Не загрузили: {{data.fro_why}}', { n: 2, unit: 'hour', work: true }, [
              field('fro_plan', 'Что решили', 'list', { ...must, options: [choice('move', 'Новое время погрузки', 'blue'), choice('other', 'Искать другую машину', 'gold'), choice('stop', 'Рейс отменён', 'red')] }),
              field('fro_new', 'Погрузка', 'datetime', onlyFor('fro_plan', 'move')), field('fro_new_to', 'Выгрузка', 'datetime', onlyFor('fro_plan', 'move')),
            ], { late: 'lead' }),
            condition('fro_next', 'Что решили?',
              branch('fro_move', 'Новое время', all(when('data.fro_plan', 'eq', 'move')), record('fro_time', 'update', FREIGHTS, 'source', { frt_load: ref('data.fro_new'), frt_unload: ref('data.fro_new_to') }), { ...eve, id: 'fro_recount' }, back('fro_time_back', 'fro_far')),
              branch('fro_other', 'Другая машина', all(when('data.fro_plan', 'eq', 'other')), status('fro_search', 'find', { frt_truck: CLEAR, frt_driver: CLEAR }), end('fro_searching', 'Ищем другую машину', 'ok')),
              branch('fro_stop', 'Рейс отменён', null, status('fro_lost', 'lost'), end('fro_cancel', 'Рейс отменили')))),
          branch('fro_ok', 'Загрузились', null)),
        status('fro_road', 'road', { frt_photo: ref('data.fro_photo') }),
        task('fro_unload', driver, 'выгружается: {{row.frt_name}}, {{row.frt_to}}, {{row.frt_unload}}', workdays(2), [
          field('fro_done', 'Как выгрузка', 'list', { ...must, options: [choice('ok', 'Груз сдан', 'green'), choice('claim', 'Груз сдан с замечаниями', 'orange'), choice('late', 'Задерживаемся', 'gold')] }),
          field('fro_paper', 'Фото накладной с отметкой', 'file', { ...showFor('fro_done', 'ok', 'claim'), hint: 'Подпись того, кто принял груз' }), field('fro_claim', 'Что не так с грузом', 'long', onlyFor('fro_done', 'claim')),
          field('fro_late', 'Когда будете', 'datetime', onlyFor('fro_done', 'late')), field('fro_reason', 'Почему задержка', 'text', onlyFor('fro_done', 'late')),
        ], { late: 'lead', due: { ref: 'row.frt_unload' }, view: ['row.frt_cargo', 'row.frt_people'] }),
        condition('fro_there', 'Груз сдан?',
          branch('fro_delay', 'Задерживаемся', all(when('data.fro_done', 'eq', 'late')),
            record('fro_later', 'update', FREIGHTS, 'source', { frt_unload: ref('data.fro_late') }),
            tell('fro_warn', 'row.frt_client', 'Здравствуйте! Рейс {{row.frt_name}} задерживается, будем {{row.frt_unload}}. Извините за ожидание.', task('fro_call', his, 'предупреждает клиента о задержке: {{row.frt_name}}, будем {{row.frt_unload}}. Причина: {{data.fro_reason}}', { n: 1, unit: 'hour', work: true })), back('fro_late_back', 'fro_unload')),
          branch('fro_bad', 'С замечаниями', all(when('data.fro_done', 'eq', 'claim')), record('fro_claims', 'update', FREIGHTS, 'source', { frt_note: { expr: 'текст({row.frt_note}; " Выгрузка: "; {data.fro_claim}; ".")' } }), task('fro_talk', his, 'разбирается с замечаниями по грузу: {{row.frt_name}}. {{data.fro_claim}}', workdays(1), [field('fro_result', 'Что решили', 'long', must)], { late: 'lead' })),
          branch('fro_good', 'Да', null)),
        status('fro_end', 'there', { frt_paper: ref('data.fro_paper') }),
        condition('fro_whose', 'Клиент указан?', branch('fro_whose_yes', 'Да', all(when('row.frt_client', 'filled')), record('fro_last', 'update', CLIENTS, 'ref:row.frt_client', { cl_last: ref('today') })), branch('fro_whose_no', 'Нет', null)),
        tell('fro_say', 'row.frt_client', 'Здравствуйте! Груз доставлен: {{row.frt_name}}. Спасибо, что выбрали нас.', task('fro_report', his, 'сообщает клиенту, что груз доставлен: {{row.frt_name}}', { n: 2, unit: 'hour', work: true })),
      ], [notify('fro_halt', driver, 'Не едем, рейс сняли: {{row.frt_name}}, погрузка {{row.frt_load}}')], 'find')],
    }),
  }, bases),
  freight_papers: process({
    group: 'money', gain: 'Счёт уходит сразу, как пришли документы, а перевозчику не платят раньше времени.',
    name: 'Документы и оплата рейса', about: 'Груз сдан: логист собирает документы, бухгалтер выставляет счёт со сроком по договору клиента и платит перевозчику. Рейс закрывается, когда клиент заплатил.', icon: 'receipt', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: FREIGHTS, on: 'change', filter: all(when('frt_status', 'eq', 'there')) }, title: 'Документы и оплата: {{row.frt_name}}',
      steps: [alive('fpp', [
        task('fpp_docs', his, 'собирает документы по рейсу: {{row.frt_name}}, {{row.frt_truck}}', workdays(5), [
          field('fpp_said', 'Документы', 'list', { ...must, options: [choice('got', 'Получили', 'green'), choice('none', 'Для этого рейса не нужны', 'slate'), choice('wait', 'Ещё не пришли', 'gold')] }), field('fpp_scan', 'Скан накладной', 'file', showFor('fpp_said', 'got')),
        ], { late: 'lead' }),
        condition('fpp_have', 'Документы есть?', branch('fpp_have_no', 'Нет', all(when('data.fpp_said', 'eq', 'wait')), pause('fpp_rest', workdays(3)), back('fpp_again', 'fpp_docs')), branch('fpp_have_yes', 'Да', null)),
        status('fpp_self', 'pay'),
        condition('fpp_new', 'Есть новый скан?', branch('fpp_new_yes', 'Да', all(when('data.fpp_scan', 'filled')), record('fpp_keep', 'update', FREIGHTS, 'source', { frt_paper: ref('data.fpp_scan') })), branch('fpp_new_no', 'Нет', null)),
        {
          id: 'fpp_both', kind: 'parallel', join: 'all', branches: [
            branch('fpp_in', 'Клиент', null,
              owes('fpb', 'row.frt_left'), task('fpp_bill', books, 'выставляет счёт клиенту: {{row.frt_name}}, {{row.frt_client}}', workdays(1), [
                ...settleForm('fpb', 'row.frt_left', {
                  always: true, hint: 'Ставка и всё, о чём договорились сверх неё', labels: { now: 'Уже заплатил', later: 'По счёту', none: 'Платить не нужно' }, day: { expr: 'плюсдней(сегодня(); макс({row.frt_client.frc_delay}; 3))' },
                }),
                field('fpp_file', 'Счёт', 'file', { showWhen: any(when('fpb_paid', 'eq', 'later'), when('fpb_rest', 'eq', 'wait')) }),
              ], { late: 'lead', view: ['row.frt_price', 'row.frt_paid', 'row.frt_note', 'row.frt_paper'] }),
              ...settle('fpb', { base: FREIGHTS, target: 'source', order: 'step.fpp_self.rowId', sum: 'frt_price', worth: 'row.frt_price', link: 'frt_pay', what: ref('row.frt_name'), client: 'row.frt_client' }),
              { id: 'fpp_debt', kind: 'record', op: 'find', baseId: PAYMENTS, target: 'filter', filter: all(when('frt_pay', 'has', { ref: 'step.fpp_self.rowId' }), when('pm_status', 'in', ['wait', 'late'])), set: [] },
              condition('fpp_money', 'Ждём оплату?',
                branch('fpp_wait', 'Да', all(when('step.fpp_debt.rowId', 'filled')),
                  record('fpp_put', 'update', PAYMENTS, 'step:fpp_debt', { pm_file: ref('data.fpp_file') }),
                  { ...tell('fpp_send', 'row.frt_client', 'Здравствуйте! Счёт за рейс {{row.frt_name}}: {{step.fpp_put.pm_sum}}, оплатить до {{step.fpp_put.pm_until}}. Спасибо!', task('fpp_hand', books, 'отправляет счёт клиенту: {{row.frt_client}}, {{row.frt_name}}', workdays(1))), files: ['data.fpp_file'] } as Step,
                  { id: 'fpp_came', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'in', ['paid', 'cancel'])), baseId: PAYMENTS, target: 'step:fpp_debt', rows: 'all', within: null }),
                branch('fpp_free', 'Нет', null))),
            branch('fpp_out', 'Перевозчик', null,
              condition('fpp_hired', 'Платим перевозчику?',
                branch('fpp_hired_yes', 'Да', all(when('row.frt_carrier', 'gt', 0)),
                  task('fpp_pay', books, 'платит перевозчику: {{row.frt_name}}, {{row.frt_truck}}', workdays(5), [field('fpp_cost', 'Сколько заплатили', 'money', { ...must, default: ref('row.frt_carrier') }), field('fpp_proof', 'Подтверждение оплаты', 'file')], { late: 'lead' }),
                  record('fpp_fact', 'update', FREIGHTS, 'source', { frt_carrier: ref('data.fpp_cost') }), condition('fpp_some', 'Сумма больше нуля?', branch('fpp_some_yes', 'Да', all(when('data.fpp_cost', 'gt', 0)), money('fpp_expense', 'expense', 'categories.contractors', ACCOUNT, ref('data.fpp_cost'), 'Перевозчику: {{row.frt_name}}')), branch('fpp_some_no', 'Нет', null))),
                branch('fpp_hired_no', 'Нет', null))),
          ],
        },
        status('fpp_done', 'done'),
      ])],
    }),
  }, bases),
  freight_off: process({
    group: null, name: 'Отмена рейса', about: 'Поставили «Отказ»: водитель узнаёт об этом сразу, его задачи снимаются, а неоплаченный счёт больше не ждут. Клиент уже заплатил? Бухгалтер решает, сколько вернуть.', icon: 'circle-x', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: FREIGHTS, on: 'change', filter: all(when('frt_status', 'eq', 'lost')) }, title: 'Отмена рейса: {{row.frt_name}}',
      steps: [selfRow('ffo_self', FREIGHTS), ...dropPay('ffo', { order: 'step.ffo_self.rowId', link: 'frt_pay', who: books, ask: 'решает, вернуть ли деньги за отменённый рейс: {{row.frt_name}}, заплатили {{data.ffo_paid}}', comment: 'Возврат: {{row.frt_name}}' })],
    }),
  }, bases),
  freight_cost: process({
    group: null, name: 'Расход рейса', about: 'Топливо, дорога, стоянка, грузчики: сумма и фото чека. Расход сразу попадает в финансы и в заработок по рейсу, а потраченные свои деньги вернут.', icon: 'receipt', kind: 'jobs',
    def: spendOn({
      ...spent, cap: 'frt_price',
      kinds: [
        { id: 'fuel', label: 'Топливо', color: 'orange', category: 'categories.transport' }, { id: 'road', label: 'Дорога и стоянка', color: 'blue', category: 'categories.transport' }, { id: 'hands', label: 'Грузчики', color: 'violet', category: 'categories.contractors' },
        { id: 'fix', label: 'Ремонт в пути и другое', color: 'slate', category: 'categories.transport' },
      ],
    }),
  }, bases),
  freight_cost_fix: process({
    group: null, name: 'Исправить расход рейса', about: 'Ошиблись в сумме чека: лишнее сразу уходит из расходов рейса, а управляющий поправит и финансы.', icon: 'receipt', kind: 'jobs', def: spendFix(spent),
  }, bases),
  truck_papers: process({
    group: 'papers', gain: 'Машина не выйдет в рейс с просроченной страховкой.',
    name: 'Документы машины заканчиваются', about: 'Заранее, до срока, логист получает задачу: продлить документы или больше не ставить машину в рейсы.', icon: 'file-text', kind: 'paperwork',
    asks: { days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 90 } },
    def: onDate('tkp', {
      base: TRUCKS, field: 'trk_until', shift: { n: 14, unit: 'day', dir: 'before' }, open: [when('trk_status', 'eq', 'on')], title: 'Документы машины: {{row.trk_name}}', who: role('logist'), ask: 'продлевает документы машины: {{row.trk_name}}, действуют до {{row.trk_until}}', due: workdays(5), question: ['Что с документами', 'Документы продлили?'],
      next: { id: 'next', label: 'Продлили', color: 'green', day: 'Новая дата' }, ends: [{ id: 'off', label: 'Машина больше не ездит', color: 'slate', set: { trk_status: val('off') } }],
    }),
  }, bases),
  ...tuned(clientRecipes({ asks: 'logist', after: 30, next: false, busy: 'frc_going', text: 'Здравствуйте! Давно не возили для вас. Планируете перевозки в ближайшее время? Ответьте на это сообщение, и мы подберём машину.' }), bases, 'client_back'),
  ...tuned(moneyRecipes({ asks: 'accountant' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const trips = (id: string, title: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], ...where: ReturnType<typeof is>[]): Block => ({ id, kind: 'base', width: 'full', title, baseId: FREIGHTS, view, field: at, columns, filter: only(...where) });

export const logistics: Builtin = {
  id: 'logistics', icon: 'truck', name: 'Грузоперевозки и доставка',
  about: 'Каждый рейс от заявки до оплаты: маршрут, груз, машина, водитель, документы. Видно, сколько заработали с каждого рейса и кто ещё не заплатил. Водитель отмечает погрузку и выгрузку с телефона.',
  group: 'auto', words: 'фура газель экспедитор перевозчик курьер водитель рейс груз логистика самосвал эвакуатор манипулятор спецтехника рефрижератор грузчики вывоз мусора логист',
  fits: ['Перевозчики со своими машинами', 'Экспедиторы, которые возят чужими', 'Переезды с грузчиками', 'Доставка стройматериалов и мебели', 'Спецтехника с водителем', 'Небольшая курьерская служба'],
  lacks: 'Машин на карте, расчёта маршрута и поиска грузов на бирже здесь нет. Накладные и договоры перевозки у каждой страны свои: готовые можно хранить здесь, а бланки берёте вы. Для сотен доставок в день по городу нужна отдельная программа.', later: ['telegram', 'mail', 'site'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner', 'accountant', 'logist'], 'debts'), ...seen(['owner'], 'paid'),
        { name: 'Сколько заработали на рейсах', about: 'По каждому клиенту за месяц: сколько рейсов, на какую сумму и что осталось после перевозчика и расходов', roles: ['owner'], config: report('base', FREIGHTS, { view: 'table', compare: 'prev', period: period('month', 'frt_unload'), filter: only(is('frt_status', 'in', carried)), groups: [by('frt_client')], limit: 50, measures: [amount('n', 'Рейсов'), calc('sum', 'Ставки', 'sum', 'frt_price'), calc('left', 'Заработали', 'sum', 'frt_profit')] }) },
        { name: 'Рейсы по машинам', about: 'Сколько рейсов сделала каждая машина за месяц: видно, какая простаивает', roles: ['owner', 'logist'], config: report('base', FREIGHTS, { view: 'table', limit: 50, period: period('month', 'frt_unload'), filter: only(is('frt_status', 'in', carried)), groups: [by('frt_truck')], measures: [amount('n', 'Рейсов')] }) },
        { name: 'Почему рейс не состоялся', about: 'Причины отказа за последние 90 дней: цена, сроки или выбрали других', roles: ['owner', 'logist'], config: report('base', FREIGHTS, { view: 'shares', period: period('days90'), filter: only(is('frt_status', 'eq', 'lost')), groups: [by('frt_why')], measures: [amount('n', 'Рейсов', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Рейсы и заявки', icon: 'truck', roles: ['logist'],
          blocks: [tasks, start('Начать', 'freight_new', 'freight_cost', 'freight_cost_fix'), trips('board', 'Где какой рейс', 'board', 'frt_status', ['frt_name', 'frt_client', 'frt_load', 'frt_truck'], is('frt_status', 'in', [...going, 'there'])), weekly(trips('loads', 'Погрузки', 'calendar', 'frt_load', ['frt_name', 'frt_truck', 'frt_driver', 'frt_status'], is('frt_status', 'ne', 'lost'))), show('debts', 'half', 'Кто должен', REPORTS.debts.config)],
        },
        { name: 'Мои рейсы', icon: 'map-pin', roles: ['driver'], blocks: [tasks, start('Потратили в рейсе', 'freight_cost', 'freight_cost_fix'), trips('mine', 'Куда ехать', 'table', null, ['frt_name', 'frt_load', 'frt_from', 'frt_unload', 'frt_to', 'frt_people', 'frt_status'], is('frt_status', 'in', ['plan', 'road']))] },
        { name: 'Счета за рейсы', icon: 'receipt', roles: ['accountant'], blocks: [tasks, owe, trips('papers', 'Ждём документы', 'table', null, ['frt_name', 'frt_client', 'frt_unload', 'frt_truck', 'frt_price', 'frt_carrier', 'frt_manager'], is('frt_status', 'eq', 'there'))] },
        {
          name: 'Перевозки в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            income, show('earned', 'third', 'Заработали на рейсах за месяц', report('base', FREIGHTS, { view: 'number', compare: 'prev', period: period('month', 'frt_unload'), filter: only(is('frt_status', 'in', carried)), measures: [calc('sum', 'Заработали', 'sum', 'frt_profit')] })),
            show('going', 'third', 'Рейсов в работе', report('base', FREIGHTS, { view: 'number', period: period('all'), filter: only(is('frt_status', 'in', going)), measures: [amount('n', 'Рейсов')] })),
            tasks, show('debts', 'half', 'Кто должен', REPORTS.debts.config), trips('board', 'Где какой рейс', 'board', 'frt_status', ['frt_name', 'frt_client', 'frt_truck', 'frt_profit'], is('frt_status', 'in', [...going, 'there', 'pay'])),
            text('begin', '# С чего начать\n- **Машины и перевозчики.** Впишите свои машины и постоянных перевозчиков, укажите водителя и срок документов.\n- **Люди.** Дайте водителям роль «Водитель»: они увидят только свои рейсы и без ставок.\n- **Клиенты.** Поставьте отсрочку оплаты: по ней считается срок каждого счёта.\n- **Ссылка.** Адрес формы лежит в процессе «Заявка на перевозку», его можно поставить на сайт.\n- **Деньги.** Пришла оплата? Бухгалтер ставит «Оплачено» в списке «Кто ещё не заплатил», и доход запишется сам.'),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service', 'transport', 'contractors', 'refunds') }, kinds: kinds('sales', 'jobs', 'payments', 'paperwork', 'clients'), inbox: INBOX, processes: flows(),
      roles: {
        logist: { name: 'Логист', color: 'orange', about: 'Принимает заявки, ищет машины, ведёт рейсы и собирает документы', hireable: true }, driver: { name: 'Водитель', color: 'blue', about: 'Отмечает погрузку и выгрузку, прикладывает фото и чеки', hireable: true }, ...roles('accountant', 'owner'),
      },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Для кого возим и на каких условиях платят'), payments: paymentBase(bases.payments), freights: { ...base('Рейсы', 'truck', 'Каждая перевозка от заявки до оплаты', freights), views: { ...board('frt_status'), ...calendar('frt_load', 'week') } },
        trucks: { ...base('Машины и перевозчики', 'truck', 'Чем возим: водители, телефоны и срок документов', trucks), views: calendar('trk_until') },
      },
      rights: {
        logist: { ...v.rights('logist'), inbox: 'all', kinds: { sales: run('all'), jobs: run('all'), clients: run('own'), payments: run('own'), paperwork: run('own') }, bases: { clients: work, freights: work, trucks: work, payments: look } },
        // Водителю нужны адрес, груз, время и телефон на месте. Кто клиент, какая ставка и что заработали, он не видит.
        driver: { ...v.rights('driver'), processes: { freight_cost: run('own'), freight_cost_fix: run('own') }, bases: { freights: { ...look, view: 'own', hidden: except(freights, 'frt_name', 'frt_cargo', 'frt_from', 'frt_to', 'frt_people', 'frt_load', 'frt_unload', 'frt_truck', 'frt_status', 'frt_photo', 'frt_paper', 'frt_driver') } } },
        accountant: { ...v.rights('accountant'), caps: ['finance_view', 'finance_operate'], kinds: { payments: run('own') }, bases: { clients: { ...look, edit: 'all' }, freights: look, trucks: { ...look, hidden: ['trk_phone', 'trk_docs'] }, payments: { ...work, readonly: ['pm_booked'] } } },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: BOSS, kinds: { sales: lead, jobs: lead, payments: lead, paperwork: lead, clients: lead }, bases: { clients: keep, freights: keep, trucks: keep, payments: keep, staff: look } },
      },
    };
  },
};
