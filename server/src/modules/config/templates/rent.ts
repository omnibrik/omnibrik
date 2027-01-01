// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Сдача в аренду: счёт каждый месяц до последнего дня договора, депозит на отдельном счёте, показания, ремонт и выплаты собственникам.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, Operand, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, approval, back, branch, choice, CLEAR, condition, end, field, money, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes, partPaid } from '../recipes/money.ts';
import { bill, count, onlyFor, someone, untilDay } from '../recipes/orders.ts';
import { newOne, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, howMany, tell, withClient } from '../recipes/steps.ts';
import { nextMonth } from '../recipes/terms.ts';
import { client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, ROLES, roles, seen } from './common.ts';
import { ACCOUNT, base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const PLACES = 'bases.rent_places';
const LEASES = 'bases.leases';
const FIXES = 'bases.rent_fixes';
/** Депозит это деньги арендатора, поэтому он лежит на своём счёте и не попадает в «Оплаты». */
const DEPOSITS = 'accounts.deposits';
const LEFT = [choice('price', 'Дорого', 'gold'), choice('move', 'Переезд', 'blue'), choice('own', 'Купил своё', 'green'), choice('state', 'Не устроило состояние', 'orange'), choice('near', 'Соседи', 'violet'), choice('we', 'Мы не продлили', 'slate')];
const RUSH = [choice('now', 'Авария: течёт, нет света или тепла', 'red'), choice('day', 'Мешает жить или работать', 'gold'), choice('later', 'Не срочно', 'slate')];
const LIVE = ['on', 'end'];
const tenants = clients(client.contact, client.who, client.last);
const places: FieldDef[] = [
  field('flt_name', 'Объект', 'text', { ...must, hint: 'Адрес и номер: так его называют в счетах и задачах' }), field('flt_kind', 'Вид', 'list', { options: [choice('flat', 'Квартира', 'blue'), choice('room', 'Комната', 'teal'), choice('house', 'Дом', 'green'), choice('office', 'Офис', 'violet'), choice('shop', 'Магазин', 'pink'), choice('store', 'Склад', 'brown'), choice('garage', 'Гараж или кладовая', 'slate')] }),
  field('flt_status', 'Статус', 'list', { initial: { value: 'free' }, options: [choice('free', 'Свободен', 'green'), choice('on', 'Сдан', 'blue'), choice('soon', 'Скоро освободится', 'gold'), choice('fix', 'Ремонт', 'orange'), choice('off', 'Не сдаём', 'slate')] }), field('flt_price', 'Цена в месяц', 'money'),
  field('flt_owner', 'Собственник', 'text', { hint: 'Пусто, если объект ваш' }), field('flt_phone', 'Телефон собственника', 'phone', { personal: true }), field('flt_share', 'Наш процент', 'number', { hint: 'Сколько процентов аренды остаётся вам, остальное собственнику' }), field('flt_minus', 'Вычесть у собственника', 'money', { hint: 'Ремонт за его счёт. Вычтется из следующей выплаты само' }),
  field('flt_inside', 'Что внутри', 'long', { hint: 'Мебель, техника, сколько ключей' }), field('flt_files', 'Фото и документы', 'file'),
];
const leases: FieldDef[] = [
  field('lea_name', 'Договор', 'text', { ...must, hint: 'Объект и арендатор' }), field('lea_client', 'Арендатор', 'link', { linkBaseId: CLIENTS }), field('lea_place', 'Объект аренды', 'link', { linkBaseId: PLACES }), field('lea_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Действует', 'green'), choice('end', 'Заканчивается', 'gold'), choice('off', 'Закончился', 'slate')] }),
  field('lea_from', 'Начало', 'date'), field('lea_until', 'Договор до', 'date', { hint: 'Пусто, если срока нет' }),
  // Обычно спрашивают за полтора месяца, а у короткого договора, когда осталась четверть срока: иначе вопрос пришёл бы в день въезда.
  field('lea_ask', 'Когда спросить о продлении', 'formula', { resultType: 'date', expr: 'если(пусто({lea_until}); ""; плюсдней({lea_until}; 0 - если(пусто({lea_from}); 45; мин(45; макс(округлить(дней({lea_from}; {lea_until}) / 4; 0); 0)))))' }), field('lea_sum', 'Плата в месяц', 'money'), field('lea_day', 'Следующая оплата', 'date', { hint: 'За пять дней появится счёт, а дата сдвинется на месяц. После последнего месяца станет пустой. Счёт вышел с ошибкой? Отмените его в «Оплатах», верните сюда прежний день, и он выставится снова' }),
  field('lea_first', 'День оплаты считаем от', 'date', { hint: 'Ставит система, чтобы 31 число не стало 28-м' }), field('lea_bill', 'Когда выставить счёт', 'formula', { resultType: 'date', expr: 'плюсдней({lea_day}; -5)' }),
  field('lea_deposit', 'Депозит', 'money'), field('lea_held', 'Где депозит', 'list', { options: [choice('wait', 'Ждём', 'gold'), choice('got', 'У нас', 'blue'), choice('back', 'Закрыт', 'green')], hint: 'Ставят процессы «Заселение» и «Выезд» вместе с записью в финансах' }), field('lea_meter', 'Последние показания', 'long'),
  field('lea_debt', 'Долг', 'rollup', { linkBaseId: PAYMENTS, via: 'rnt_lease', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'late')) }), field('lea_who', 'Кто ведёт', 'user', { owner: true, initial: { ref: 'me' } }), field('lea_act', 'Договор и акт', 'file'), field('lea_docs', 'Документы арендатора', 'file', { personal: true }),
  field('lea_why', 'Почему съехал', 'list', { options: LEFT, showWhen: all(when('lea_status', 'ne', 'on')) }),
];
const fixes: FieldDef[] = [
  field('fix_what', 'Что случилось', 'text', must), field('fix_place', 'Где⟨объект⟩', 'link', { linkBaseId: PLACES }), field('fix_rush', 'Срочность', 'list', { initial: { value: 'day' }, options: RUSH }),
  field('fix_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Новая', 'red'), choice('work', 'В работе', 'blue'), choice('part', 'Ждём деталь', 'gold'), choice('done', 'Сделано', 'green'), choice('off', 'Не нужно', 'slate')] }), field('fix_who', 'Мастер', 'user', { owner: true }),
  field('fix_from', 'Кто сообщил', 'text'), field('fix_phone', 'Телефон на месте', 'phone'), field('fix_client', 'Арендатор', 'link', { linkBaseId: CLIENTS }), field('fix_photo', 'Фото', 'file'), field('fix_note', 'Что сделали', 'long'), field('fix_sum', 'Потратили', 'money'),
  field('fix_pay', 'Кто платит', 'list', { options: [choice('we', 'Мы', 'blue'), choice('owner', 'Собственник', 'violet'), choice('tenant', 'Арендатор', 'orange')] }), field('fix_done', 'Когда сделали', 'date'),
];
const pays = payments(
  field('rnt_lease', 'Договор аренды', 'link', { linkBaseId: LEASES }), field('rnt_place', 'Объект аренды', 'link', { linkBaseId: PLACES }), field('rnt_kind', 'Вид платежа', 'list', { options: [choice('rent', 'Аренда', 'blue'), choice('bills', 'Коммунальные', 'teal'), choice('fix', 'Ремонт', 'orange')] }),
  field('rnt_month', 'С какого дня', 'date', { hint: 'Ставит процесс «Аренда за месяц»: по этой дате второй такой же счёт не появится' }), field('rnt_meter', 'Показания', 'long'),
  field('rnt_owner', 'Чей объект', 'lookup', { via: 'rnt_place', of: 'flt_owner' }), field('rnt_give', 'Отдать собственнику', 'money'), field('rnt_less', 'Вычли за ремонт', 'money'), field('rnt_gave', 'Отдали собственнику', 'bool', { hint: 'Отметьте, когда перевели деньги: расход запишется сам' }), field('rnt_out', 'Выплата записана', 'bool', { hint: 'Ставит процесс «Выплата собственнику». Сами её не меняйте' }),
);
const bases: Record<string, FieldDef[]> = { clients: tenants, rent_places: places, leases, payments: pays, rent_fixes: fixes };

/** По счёту заплатили часть: эти поля у обеих строк одинаковые, а доля собственника делится вместе с суммой. */
const CARRY = ['rnt_lease', 'rnt_place', 'rnt_kind', 'rnt_month'];
const PARTS = ['rnt_give', 'rnt_less'];
/** Что арендатор ещё не оплатил к дню выезда. Месяцы после него не в счёт: их счета отменяются. */
const OWES: Filter = { match: 'all', items: [when('rnt_lease', 'has', { ref: 'data.tou_lease' }), when('pm_status', 'in', ['wait', 'late']), any(when('rnt_kind', 'ne', 'rent'), when('rnt_month', 'lte', { ref: 'data.tou_day' }))] };
const his: Executor = { kind: 'ref', ref: 'row.lea_who', otherwise: { kind: 'role', roleId: 'roles.manager', team: 'any' } };
const place = (id: string, at: string, status: string): Step => record(id, 'update', PLACES, `ref:${at}`, { flt_status: val(status) });
const fix = (id: string, status: string, more: Record<string, Operand> = {}): Step => record(id, 'update', FIXES, 'source', { fix_status: val(status), ...more });

const flows = () => ({
  lease_in: process({
    group: null, name: 'Заселение', about: 'Объект, арендатор, срок и плата в одной форме. Всё, о чём спорят при выезде, записано в день въезда: акт, счётчики, фото, депозит. Дальше счета появляются сами.', icon: 'house', kind: 'jobs',
    def: def({
      title: 'Заселение: {{data.tin_place}}',
      form: [
        field('tin_place', 'Объект аренды', 'link', { ...must, linkBaseId: PLACES, where: all(when('flt_status', 'in', ['free', 'soon'])) }), ...whoIs('tin'), field('tin_from', 'Начало', 'date', { ...must, default: ref('today') }), field('tin_until', 'Договор до', 'date', { hint: 'Пусто, если срока нет' }),
        field('tin_sum', 'Плата в месяц', 'money', must), field('tin_day', 'Первая оплата', 'date', { ...must, default: ref('today'), hint: 'В это число он будет платить каждый месяц' }), field('tin_deposit', 'Депозит', 'money', { hint: 'Пусто, если без депозита' }),
      ],
      steps: [
        condition('tin_free', 'Объект ещё свободен?', branch('tin_free_no', 'Нет', all(when('data.tin_place.flt_status', 'in', ['on', 'fix', 'off'])), end('tin_busy', 'Этот объект уже сдан или закрыт')), branch('tin_free_yes', 'Да', null)),
        condition('tin_dates', 'Срок договора верный?', branch('tin_dates_no', 'Нет', all(when('data.tin_until', 'lte', { ref: 'data.tin_from' })), end('tin_early', 'Договор заканчивается раньше, чем начинается. Проверьте даты')), branch('tin_dates_yes', 'Да', null)),
        place('tin_take', 'data.tin_place', 'on'),
        record('tin_lease', 'create', LEASES, 'source', { lea_name: { expr: 'текст({data.tin_place.flt_name}; ": "; если(пусто({data.tin_name}); {data.tin_client.cl_name}; {data.tin_name}))' }, lea_place: ref('data.tin_place'), lea_status: val('on'), lea_from: ref('data.tin_from'), lea_until: ref('data.tin_until'), lea_sum: ref('data.tin_sum'), lea_deposit: ref('data.tin_deposit') }),
        condition('tin_who', 'Арендатор уже выбран?', branch('tin_chosen', 'Да', all(when('data.tin_client', 'filled')), record('tin_same', 'update', LEASES, 'step:tin_lease', { lea_client: ref('data.tin_client') })), branch('tin_new', 'Нет', null, ...withClient('tin', newOne('tin'), (row, n) => [record(`tin_link${n}`, 'update', LEASES, 'step:tin_lease', { lea_client: ref(row) })]))),
        // С этой минуты за оплатой следит «Аренда за месяц»: арендатор в договоре уже есть.
        record('tin_go', 'update', LEASES, 'step:tin_lease', { lea_day: ref('data.tin_day'), lea_first: ref('data.tin_day') }),
        task('tin_act', starter, 'заселяет: {{step.tin_lease.lea_name}}. Подпишите договор, снимите счётчики, сфотографируйте каждую комнату и передайте ключи', workdays(1), [
          field('tin_file', 'Договор, акт и фото', 'file'), field('tin_docs', 'Документы арендатора', 'file', { personal: true }), field('tin_meter', 'Показания счётчиков', 'long', { hint: 'Пусто, если счётчиков нет' }),
          field('tin_held', 'Депозит', 'list', { ...must, options: [choice('got', 'Получили', 'green'), choice('wait', 'Отдадут позже', 'gold'), choice('none', 'Без депозита', 'slate')] }),
        ], { late: 'lead' }),
        record('tin_save', 'update', LEASES, 'step:tin_lease', { lea_act: ref('data.tin_file'), lea_docs: ref('data.tin_docs'), lea_meter: ref('data.tin_meter') }),
        condition('tin_dep', 'Депозит есть?',
          branch('tin_dep_no', 'Нет', any(when('data.tin_held', 'eq', 'none'), when('data.tin_deposit', 'empty'), when('data.tin_deposit', 'lte', 0))),
          branch('tin_dep_yes', 'Да', null,
            condition('tin_later', 'Отдадут позже?', branch('tin_later_yes', 'Да', all(when('data.tin_held', 'eq', 'wait')), record('tin_wait', 'update', LEASES, 'step:tin_lease', { lea_held: val('wait') }), task('tin_ask', starter, 'получает депозит {{data.tin_deposit}}: {{step.tin_lease.lea_name}}', workdays(5), [field('tin_sure', 'Депозит получен', 'bool', { ...must, onlyYes: true })], { late: 'lead' })), branch('tin_later_no', 'Нет', null)),
            record('tin_got', 'update', LEASES, 'step:tin_lease', { lea_held: val('got') }), money('tin_money', 'income', 'categories.deposit_in', DEPOSITS, ref('data.tin_deposit'), 'Депозит: {{step.tin_lease.lea_name}}'))),
      ],
    }),
  }, bases),
  lease_month: process({
    group: 'money', gain: 'Никто не сверяет вручную, кто заплатил, а кто нет, и ни один месяц не потерян, даже последний.',
    name: 'Аренда за месяц', about: 'За пять дней до оплаты счёт появляется сам, арендатор получает напоминание, а дата сдвигается на месяц. Так до последнего дня договора. Последний месяц неполный? Система посчитает дни, а вы проверите сумму.', icon: 'repeat', kind: 'payments',
    def: def({
      start: { kind: 'date', baseId: LEASES, field: 'lea_bill', shift: { n: 0, unit: 'day', dir: 'after' }, time: '09:00', missed: true, filter: all(when('lea_status', 'in', LIVE), when('lea_sum', 'gt', 0)) }, title: 'Аренда за месяц: {{row.lea_name}}',
      steps: [
        ...nextMonth('tmo', { date: 'row.lea_day', from: 'row.lea_first' }),
        // Сколько дней договора остаётся после этого месяца. Два-три дня отдельным счётом не выставляют.
        count('tmo_tail', 'Дней договора потом', 'number', { expr: 'если(пусто({row.lea_until}); 1000; дней({data.tmo_next}; {row.lea_until}) + 1)' }),
        condition('tmo_last', 'Это последний месяц?', branch('tmo_last_yes', 'Да', all(when('data.tmo_tail', 'lte', 3)), record('tmo_stop', 'update', LEASES, 'source', { lea_day: CLEAR })), branch('tmo_last_no', 'Нет', null, record('tmo_move', 'update', LEASES, 'source', { lea_day: ref('data.tmo_next'), lea_first: ref('data.tmo_from') }))),
        condition('tmo_over', 'Договор уже закончился?', branch('tmo_over_yes', 'Да', all(when('row.lea_until', 'filled'), when('data.tmo_at', 'gt', { ref: 'row.lea_until' })), end('tmo_end', 'Договор закончился, счёта нет', 'ok')), branch('tmo_over_no', 'Нет', null)),
        howMany('tmo_same', 'Счетов за этот месяц', PAYMENTS, all(when('rnt_kind', 'eq', 'rent'), when('rnt_month', 'eq', { ref: 'data.tmo_at' }), when('pm_client', 'has', { ref: 'row.lea_client' }), when('rnt_place', 'has', { ref: 'row.lea_place' }), when('pm_status', 'ne', 'cancel'))),
        condition('tmo_twice', 'Такой счёт уже есть?', branch('tmo_twice_yes', 'Да', all(when('data.tmo_same', 'gt', 0)), end('tmo_known', 'Счёт за этот месяц уже есть', 'ok')), branch('tmo_twice_no', 'Нет', null)),
        count('tmo_sum', 'Сколько заплатить', 'money', { expr: 'если({data.tmo_tail} >= 0; {row.lea_sum}; округлить({row.lea_sum} * (дней({data.tmo_at}; {row.lea_until}) + 1) / дней({data.tmo_at}; {data.tmo_next}); 2))' }),
        condition('tmo_short', 'Месяц неполный?', branch('tmo_short_yes', 'Да', all(when('data.tmo_tail', 'lt', 0)), task('tmo_check', his, 'проверяет сумму за неполный последний месяц: {{row.lea_name}}, договор до {{row.lea_until}}', workdays(1), [field('tmo_sum', 'Сколько заплатить', 'money', { ...must, default: ref('data.tmo_sum'), hint: 'Посчитано по дням. Договорились иначе? Исправьте' })])), branch('tmo_short_no', 'Нет', null)),
        count('tmo_part', 'Доля собственника', 'money', { expr: 'если(пусто({row.lea_place.flt_owner}); 0; округлить({data.tmo_sum} * (100 - {row.lea_place.flt_share}) / 100; 2))' }),
        count('tmo_less', 'Вычли за ремонт', 'money', { expr: 'мин({data.tmo_part}; {row.lea_place.flt_minus} + 0)' }), count('tmo_give', 'Отдать собственнику', 'money', { expr: '{data.tmo_part} - {data.tmo_less}' }),
        condition('tmo_cut', 'Вычитаем за ремонт?', branch('tmo_cut_yes', 'Да', all(when('data.tmo_less', 'gt', 0)), { ...record('tmo_paid', 'update', PLACES, 'ref:row.lea_place', {}), set: [{ fieldId: 'flt_minus', op: 'sub', value: ref('data.tmo_less') }] }), branch('tmo_cut_no', 'Нет', null)),
        bill('tmo_bill', { what: { expr: 'текст("Аренда, "; месяц({data.tmo_at}); ": "; {row.lea_place.flt_name})' }, client: 'row.lea_client', sum: 'data.tmo_sum', until: 'data.tmo_at', more: { rnt_kind: val('rent'), rnt_month: ref('data.tmo_at'), rnt_place: ref('row.lea_place'), rnt_give: ref('data.tmo_give'), rnt_less: ref('data.tmo_less') } }),
        { id: 'tmo_find', kind: 'record', op: 'find', baseId: LEASES, target: 'filter', filter: all(when('lea_client', 'has', { ref: 'row.lea_client' }), when('lea_place', 'has', { ref: 'row.lea_place' }), when('lea_status', 'in', LIVE)), set: [] }, record('tmo_link', 'update', PAYMENTS, 'step:tmo_bill', { rnt_lease: ref('step.tmo_find.rowId') }),
        tell('tmo_say', 'row.lea_client', 'Здравствуйте! До {{data.tmo_at}} нужно оплатить аренду: {{data.tmo_sum}}. Спасибо, что платите вовремя. Если есть трудности, ответьте на это сообщение, лучше сказать сразу.', task('tmo_call', his, 'напоминает об аренде: {{row.lea_name}}, {{data.tmo_sum}} до {{data.tmo_at}}, {{row.lea_client.cl_phone}}', workdays(2))),
      ],
    }),
  }, bases),
  lease_give: process({
    group: null, name: 'Выплата собственнику', about: 'Аренда пришла, и видно, сколько отдать собственнику за вычетом вашего процента. Отметили «Отдали», и расход сам попал в финансы. Один раз.', icon: 'send', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: PAYMENTS, on: 'change', filter: all(when('rnt_gave', 'eq', true), when('rnt_out', 'eq', false), when('rnt_give', 'gt', 0)) }, title: 'Собственнику: {{row.pm_what}}, {{row.rnt_give}}',
      steps: [record('tgv_mark', 'update', PAYMENTS, 'source', { rnt_out: val(true) }), money('tgv_money', 'expense', 'categories.owners_out', ACCOUNT, ref('row.rnt_give'), '{{row.rnt_owner}}: {{row.pm_what}}')],
    }),
  }, bases),
  lease_undo: process({
    group: null, name: 'Счёт отменили: вернуть вычет', about: 'Из доли собственника вычли ремонт, а счёт потом отменили: арендатор уехал раньше или счёт выставили зря. Сумма ремонта снова ждёт следующей выплаты, и никто её не потеряет.', icon: 'rotate-ccw', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: PAYMENTS, on: 'change', filter: all(when('pm_status', 'eq', 'cancel'), when('rnt_less', 'gt', 0), when('rnt_out', 'eq', false), when('rnt_place', 'filled')) }, title: 'Вернуть вычет: {{row.pm_what}}, {{row.rnt_less}}',
      // Сумму запоминают и снимают со счёта до того, как прибавить к объекту: второй раз она уже не вернётся. Счёт оживят, и собственнику по нему положена вся доля.
      steps: [
        count('tun_sum', 'Сколько вернуть', 'money', { expr: '{row.rnt_less}' }), record('tun_mark', 'update', PAYMENTS, 'source', { rnt_less: val(0), rnt_give: { expr: '{row.rnt_give} + {data.tun_sum}' } }),
        { ...record('tun_back', 'update', PLACES, 'ref:row.rnt_place', {}), set: [{ fieldId: 'flt_minus', op: 'add', value: ref('data.tun_sum') }] },
      ],
    }),
  }, bases),
  lease_end: process({
    group: null, name: 'Договор аренды заканчивается', about: 'За полтора месяца, а у короткого договора ближе к концу, менеджер спрашивает, остаётся ли арендатор, и пересматривает цену. Уезжает: объект сразу помечен «Скоро освободится», и он не простоит лишний месяц. Счета идут до самого конца.', icon: 'bell', kind: 'paperwork',
    def: def({
      start: { kind: 'date', baseId: LEASES, field: 'lea_ask', shift: { n: 0, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('lea_status', 'eq', 'on')) }, title: 'Договор заканчивается: {{row.lea_name}}',
      steps: [
        record('ten_mark', 'update', LEASES, 'source', { lea_status: val('end') }), count('ten_old', 'Прежний срок', 'date', { expr: '{row.lea_until}' }),
        task('ten_ask', his, 'спрашивает, остаётся ли арендатор: {{row.lea_name}}, договор до {{row.lea_until}}, {{row.lea_client.cl_phone}}', workdays(5), [
          field('ten_said', 'Что решили', 'list', { ...must, options: [choice('stay', 'Остаётся', 'green'), choice('later', 'Ещё думает', 'gold'), choice('go', 'Уезжает', 'red')] }), field('ten_until', 'Новый срок', 'date', onlyFor('ten_said', 'stay')), field('ten_sum', 'Плата в месяц', 'money', { ...onlyFor('ten_said', 'stay'), default: ref('row.lea_sum'), hint: 'Самое время пересмотреть цену' }),
          field('ten_day', 'Когда спросить снова', 'date', onlyFor('ten_said', 'later')), field('ten_why', 'Почему съезжает', 'list', { ...onlyFor('ten_said', 'go'), options: LEFT }),
        ], { late: 'lead' }),
        condition('ten_what', 'Что решили?',
          branch('ten_later', 'Ещё думает', all(when('data.ten_said', 'eq', 'later')), untilDay('ten_wait', 'data.ten_day'), condition('ten_live', 'Решение ещё нужно?', branch('ten_live_no', 'Нет', all(when('row.lea_status', 'ne', 'end')), end('ten_done', 'Решили раньше', 'ok')), branch('ten_live_yes', 'Да', null, back('ten_again', 'ten_ask')))),
          branch('ten_stay', 'Остаётся', all(when('data.ten_said', 'eq', 'stay')),
            record('ten_next', 'update', LEASES, 'source', { lea_status: val('on'), lea_until: ref('data.ten_until'), lea_sum: ref('data.ten_sum') }),
            // Последний счёт по прежнему сроку уже был: дальше платят со следующего дня.
            condition('ten_paid', 'Следующая оплата назначена?', branch('ten_paid_yes', 'Да', all(when('row.lea_day', 'filled'))), branch('ten_paid_no', 'Нет', null, record('ten_date', 'update', LEASES, 'source', { lea_day: { expr: 'плюсдней({data.ten_old}; 1)' }, lea_first: { expr: 'плюсдней({data.ten_old}; 1)' } })))),
          branch('ten_go', 'Уезжает', null,
            record('ten_why_set', 'update', LEASES, 'source', { lea_why: ref('data.ten_why') }), place('ten_soon', 'row.lea_place', 'soon'), untilDay('ten_last', 'data.ten_old'),
            condition('ten_still', 'Выезд ещё не оформили?', branch('ten_still_yes', 'Да', all(when('row.lea_status', 'eq', 'end')), task('ten_out', his, 'принимает объект: {{row.lea_name}}, сегодня последний день. Запустите «Выезд»', workdays(1), [], { late: 'lead' })), branch('ten_still_no', 'Нет', null)))),
      ],
    }),
  }, bases),
  lease_out: process({
    group: null, name: 'Выезд', about: 'Осмотр по фото из дня въезда, счётчики и ключи. Видно депозит и весь долг, удержание согласует управляющий. Удержали за долг? Эти счета сразу оплачены. Остальное возвращается арендатору с отдельного счёта.', icon: 'truck', kind: 'jobs',
    def: def({
      title: 'Выезд: {{data.tou_lease}}', form: [field('tou_lease', 'Договор аренды', 'link', { ...must, linkBaseId: LEASES, where: all(when('lea_status', 'in', LIVE)) }), field('tou_day', 'Последний день', 'date', { ...must, default: ref('today') })],
      steps: [
        condition('tou_has', 'Депозит у нас?', branch('tou_has_yes', 'Да', all(when('data.tou_lease.lea_held', 'eq', 'got')), count('tou_hold', 'Депозит у нас', 'money', { expr: '{data.tou_lease.lea_deposit} + 0' })), branch('tou_has_no', 'Нет', null, { ...count('tou_hold', 'Депозит у нас', 'money', { expr: '0' }), id: 'tou_zero' })),
        // Долг это всё, что ещё не оплачено, кроме месяцев, которых уже не будет.
        { id: 'tou_owed_step', kind: 'total', baseId: PAYMENTS, filter: OWES, op: 'sum', of: 'pm_sum', field: field('tou_owed', 'Не оплачено', 'money') },
        task('tou_look', starter, 'осматривает объект и принимает ключи: {{data.tou_lease}}. Депозит {{data.tou_hold}}, не оплачено {{data.tou_owed}}. {{data.tou_note}}', workdays(1), [
          field('tou_photo', 'Фото и акт', 'file'), field('tou_meter', 'Показания счётчиков', 'long'), field('tou_state', 'Что с объектом', 'list', { ...must, options: [choice('free', 'Можно сдавать', 'green'), choice('fix', 'Нужен ремонт', 'orange')] }),
          field('tou_debt', 'Удержать за долг', 'money', { default: { expr: 'мин({data.tou_owed} + 0; {data.tou_hold})' }, hint: 'Счета арендатора на эту сумму станут оплаченными' }),
          field('tou_keep', 'Удержать за поломки', 'money', { default: val(0), hint: 'Ноль, если всё в порядке' }), field('tou_why', 'Что сломано', 'text', { showWhen: all(when('tou_keep', 'gt', 0)), requiredWhen: all(when('tou_keep', 'gt', 0)) }),
        ], { late: 'lead' }),
        count('tou_all', 'Удерживаем всего', 'money', { expr: '{data.tou_debt} + {data.tou_keep}' }),
        condition('tou_right', 'Удерживаем не больше депозита и долга?', branch('tou_right_no', 'Нет', any(when('data.tou_all', 'gt', { ref: 'data.tou_hold' }), when('data.tou_debt', 'gt', { ref: 'data.tou_owed' }), when('data.tou_keep', 'lt', 0), when('data.tou_debt', 'lt', 0)), count('tou_note', 'Подсказка', 'text', { expr: '"Удержать можно не больше депозита, а за долг не больше неоплаченного. Остальное останется в «Оплатах»."' }), back('tou_fix', 'tou_owed_step')), branch('tou_right_yes', 'Да', null)),
        condition('tou_ask', 'Удерживаем часть депозита?', branch('tou_ask_yes', 'Да', all(when('data.tou_all', 'gt', 0)), approval('tou_ok', role('owner'), 'согласует удержание {{data.tou_all}} из депозита {{data.tou_hold}}: {{data.tou_lease}}. За долг {{data.tou_debt}}, за поломки {{data.tou_keep}}. {{data.tou_why}}', workdays(1), 'tou_owed_step')), branch('tou_ask_no', 'Нет', null)),
        record('tou_close', 'update', LEASES, 'ref:data.tou_lease', { lea_status: val('off'), lea_until: ref('data.tou_day'), lea_day: CLEAR, lea_meter: ref('data.tou_meter') }),
        condition('tou_ready', 'Можно сдавать?', branch('tou_ready_yes', 'Да', all(when('data.tou_state', 'eq', 'free')), place('tou_place', 'data.tou_lease.lea_place', 'free')), branch('tou_ready_no', 'Нет', null, place('tou_mend', 'data.tou_lease.lea_place', 'fix'))),
        // Уехал раньше срока: счета за месяцы, которых не будет, отменяются.
        { ...record('tou_cancel', 'update', PAYMENTS, 'filter', { pm_status: val('cancel') }), filter: all(when('rnt_lease', 'has', { ref: 'data.tou_lease' }), when('rnt_kind', 'eq', 'rent'), when('pm_status', 'eq', 'wait'), when('rnt_month', 'gt', { ref: 'data.tou_day' })) } as Step,
        condition('tou_known', 'Арендатор указан?', branch('tou_known_yes', 'Да', all(when('data.tou_lease.lea_client', 'filled')), record('tou_last', 'update', CLIENTS, 'ref:data.tou_lease.lea_client', { cl_last: ref('data.tou_day') })), branch('tou_known_no', 'Нет', null)),
        condition('tou_deposit', 'Депозит у нас?',
          branch('tou_dep_yes', 'Да', all(when('data.tou_hold', 'gt', 0)),
            // Счета закрываются по одному, пока хватает удержанного. Доход по каждому запишет «Оплата пришла», поэтому второй раз его не возьмут.
            count('tou_left', 'Осталось зачесть', 'money', { expr: '{data.tou_debt} + 0' }),
            condition('tou_any', 'Есть что зачесть?',
              branch('tou_any_yes', 'Да', all(when('data.tou_left', 'gt', 0)),
                { id: 'tou_bill', kind: 'record', op: 'find', baseId: PAYMENTS, target: 'filter', filter: OWES, set: [] },
                condition('tou_found', 'Счёт нашёлся?',
                  branch('tou_found_whole', 'Да, хватает целиком', all(when('step.tou_bill.rowId', 'filled'), when('step.tou_bill.pm_sum', 'lte', { ref: 'data.tou_left' })),
                    { ...count('tou_left', 'Осталось зачесть', 'money', { expr: '{data.tou_left} - {step.tou_bill.pm_sum}' }), id: 'tou_take' }, record('tou_paid', 'update', PAYMENTS, 'ref:step.tou_bill.rowId', { pm_status: val('paid'), pm_paid: ref('today') }), back('tou_next', 'tou_any')),
                  branch('tou_found_part', 'Да, на часть', all(when('step.tou_bill.rowId', 'filled')), ...partPaid(['tou_got', 'tou_rest'], { at: 'step.tou_bill', part: 'data.tou_left', carry: CARRY, parts: PARTS, rest: { pm_status: val('wait'), pm_until: ref('today') } })),
                  branch('tou_found_no', 'Нет', null))),
              branch('tou_any_no', 'Нет', null)),
            count('tou_back', 'Вернуть', 'money', { expr: '{data.tou_hold} - {data.tou_all}' }),
            condition('tou_some', 'Есть что вернуть?', branch('tou_some_yes', 'Да', all(when('data.tou_back', 'gt', 0)), task('tou_pay', starter, 'возвращает арендатору депозит {{data.tou_back}}: {{data.tou_lease}}', workdays(3), [field('tou_proof', 'Подтверждение перевода', 'file')], { late: 'lead' })), branch('tou_some_no', 'Нет', null)),
            record('tou_free', 'update', LEASES, 'ref:data.tou_lease', { lea_held: val('back') }), money('tou_out', 'expense', 'categories.deposit_out', DEPOSITS, ref('data.tou_hold'), 'Депозит закрыт: {{data.tou_lease}}'),
            condition('tou_kept', 'Удержали за поломки?', branch('tou_kept_yes', 'Да', all(when('data.tou_keep', 'gt', 0)), money('tou_in', 'income', 'categories.rent', ACCOUNT, ref('data.tou_keep'), 'Удержали за поломки: {{data.tou_lease}}. {{data.tou_why}}')), branch('tou_kept_no', 'Нет', null))),
          branch('tou_dep_no', 'Нет', null)),
      ],
    }),
  }, bases),
  lease_meter: process({
    group: null, name: 'Показания счётчиков', about: 'Арендатор присылает показания и фото по ссылке. Менеджер видит прежние, вписывает сумму, и счёт за коммунальные появляется в «Оплатах».', icon: 'clipboard-check', kind: 'payments',
    def: def({
      start: { kind: 'link' }, title: 'Показания: {{data.tme_phone}}', form: [field('tme_phone', 'Ваш телефон', 'phone', { ...must, hint: 'Тот, который записан в договоре' }), field('tme_text', 'Показания', 'long', { ...must, hint: 'Каждый счётчик с новой строки' }), field('tme_photo', 'Фото счётчиков', 'file')],
      steps: [
        { id: 'tme_who', kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(when('cl_phone', 'eq', { ref: 'data.tme_phone' })), set: [] },
        condition('tme_known', 'Арендатор найден?', branch('tme_known_no', 'Нет', all(when('step.tme_who.rowId', 'empty')), end('tme_none', 'Не нашли договор с таким телефоном. Проверьте номер или позвоните нам')), branch('tme_known_yes', 'Да', null)),
        { id: 'tme_lease', kind: 'record', op: 'find', baseId: LEASES, target: 'filter', filter: all(when('lea_client', 'has', { ref: 'step.tme_who.rowId' }), when('lea_status', 'in', LIVE)), set: [] },
        condition('tme_live', 'Договор действует?', branch('tme_live_no', 'Нет', all(when('step.tme_lease.rowId', 'empty')), end('tme_over', 'Не нашли действующего договора. Позвоните нам')), branch('tme_live_yes', 'Да', null)),
        task('tme_sum', someone('step.tme_lease.lea_who', 'manager'), 'считает коммунальные: {{step.tme_lease.lea_name}}. Новые показания: {{data.tme_text}}. Прежние: {{step.tme_lease.lea_meter}}', workdays(2), [field('tme_cost', 'Сколько заплатить', 'money', { ...must, hint: 'Ноль, если счёт не нужен' }), field('tme_until', 'Оплатить до', 'date', { ...must, default: { expr: 'плюсдней(сегодня(); 7)' } })], { late: 'lead' }),
        record('tme_save', 'update', LEASES, 'ref:step.tme_lease.rowId', { lea_meter: ref('data.tme_text') }),
        condition('tme_pay', 'Нужен счёт?',
          branch('tme_pay_yes', 'Да', all(when('data.tme_cost', 'gt', 0)),
            bill('tme_bill', { what: { expr: 'текст("Коммунальные, "; месяц(сегодня()); ": "; {step.tme_lease.lea_name})' }, client: 'step.tme_who.rowId', sum: 'data.tme_cost', until: 'data.tme_until', more: { rnt_kind: val('bills'), rnt_lease: ref('step.tme_lease.rowId'), rnt_place: ref('step.tme_lease.lea_place'), rnt_meter: ref('data.tme_text'), pm_file: ref('data.tme_photo') } }),
            tell('tme_say', 'step.tme_who.rowId', 'Здравствуйте! Получили ваши показания, спасибо. Коммунальные: {{data.tme_cost}}, оплатить нужно до {{data.tme_until}}.', task('tme_call', someone('step.tme_lease.lea_who', 'manager'), 'сообщает арендатору сумму за коммунальные: {{step.tme_lease.lea_name}}, {{data.tme_cost}} до {{data.tme_until}}', workdays(1)))),
          branch('tme_pay_no', 'Нет', null)),
      ],
    }),
  }, bases),
  fault_link: process({
    group: null, name: 'Сообщить о поломке', about: 'Арендатор открывает ссылку с телефона, пишет, что случилось, и прикладывает фото. Адрес система найдёт по его договору.', icon: 'inbox', kind: 'support',
    def: def({
      start: { kind: 'link' }, title: 'Поломка: {{data.tfl_what}}', form: [field('tfl_name', 'Как вас зовут', 'text', must), field('tfl_phone', 'Телефон', 'phone', must), field('tfl_what', 'Что случилось', 'text', must), field('tfl_rush', 'Насколько срочно', 'list', { ...must, options: RUSH }), field('tfl_photo', 'Фото', 'file')],
      steps: [
        { id: 'tfl_who', kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(when('cl_phone', 'eq', { ref: 'data.tfl_phone' })), set: [] },
        record('tfl_card', 'create', FIXES, 'source', { fix_what: ref('data.tfl_what'), fix_rush: ref('data.tfl_rush'), fix_from: ref('data.tfl_name'), fix_phone: ref('data.tfl_phone'), fix_photo: ref('data.tfl_photo'), fix_status: val('new') }),
        condition('tfl_known', 'Арендатор найден?', branch('tfl_yes', 'Да', all(when('step.tfl_who.rowId', 'filled')),
          { id: 'tfl_lease', kind: 'record', op: 'find', baseId: LEASES, target: 'filter', filter: all(when('lea_client', 'has', { ref: 'step.tfl_who.rowId' }), when('lea_status', 'in', LIVE)), set: [] }, record('tfl_link', 'update', FIXES, 'step:tfl_card', { fix_client: ref('step.tfl_who.rowId'), fix_place: ref('step.tfl_lease.lea_place') })), branch('tfl_no', 'Нет', null)),
        end('tfl_thanks', 'Спасибо! Мы уже видим вашу заявку. Если это авария, перекройте воду или свет и позвоните нам', 'ok'),
      ],
    }),
  }, bases),
  fault_fix: process({
    group: 'support', gain: 'Поломки не теряются в личных сообщениях, а расходы видны по каждому объекту.',
    name: 'Ремонт в объекте', about: 'Менеджер назначает мастера и решает, кто платит: на аварию даётся час. Мастер пишет, что сделал и сколько потратил, расход попадает в финансы. Платит арендатор? Счёт появится сам. Платит собственник? Вычтется из его выплаты.', icon: 'wrench', kind: 'support',
    def: def({
      start: { kind: 'row', baseId: FIXES, on: 'create', filter: all(when('fix_status', 'eq', 'new')) }, title: 'Ремонт: {{row.fix_what}}',
      steps: [
        condition('tfx_rush', 'Это авария?',
          branch('tfx_now', 'Да', all(when('row.fix_rush', 'eq', 'now')), notify('tfx_loud', role('manager'), 'АВАРИЯ: {{row.fix_what}}, {{row.fix_place}}'), count('tfx_hours', 'Рабочих часов на назначение', 'number', { expr: '1' })), branch('tfx_calm', 'Нет', null, { ...count('tfx_hours', 'Рабочих часов на назначение', 'number', { expr: '8' }), id: 'tfx_plain' })),
        count('tfx_day', 'Сделать до', 'date', { expr: 'плюсдней(сегодня(); если({data.tfx_hours} = 1; 0; 3))' }),
        task('tfx_give', role('manager'), 'назначает мастера: {{row.fix_what}}, {{row.fix_place}}. {{row.fix_from}}, {{row.fix_phone}}. {{data.tfx_cant}}', { n: 1, unit: 'hour', work: true }, [
          field('tfx_do', 'Что делаем', 'list', { ...must, options: [choice('fix', 'Чиним', 'green'), choice('no', 'Не нужно', 'slate')] }), field('tfx_place', 'Объект аренды', 'link', { ...onlyFor('tfx_do', 'fix'), linkBaseId: PLACES, default: ref('row.fix_place') }), field('tfx_who', 'Мастер', 'user', { ...onlyFor('tfx_do', 'fix'), default: ref('row.fix_who') }),
          field('tfx_pay', 'Кто платит', 'list', { ...onlyFor('tfx_do', 'fix'), options: fixes.find((f) => f.id === 'fix_pay')!.options }), field('tfx_until', 'Сделать до', 'date', { ...onlyFor('tfx_do', 'fix'), default: ref('data.tfx_day') }),
        ], { late: 'lead' }),
        condition('tfx_what', 'Чиним?', branch('tfx_no', 'Нет', all(when('data.tfx_do', 'eq', 'no')), fix('tfx_off', 'off'), end('tfx_end', 'Чинить не нужно', 'ok')), branch('tfx_yes', 'Да', null)),
        fix('tfx_go', 'work', { fix_who: ref('data.tfx_who'), fix_place: ref('data.tfx_place'), fix_pay: ref('data.tfx_pay') }),
        { ...task('tfx_work', someone('row.fix_who', 'master'), 'чинит: {{row.fix_what}}, {{row.fix_place}}. {{row.fix_from}}, {{row.fix_phone}}', workdays(2), [
          field('tfx_said', 'Чем закончилось', 'list', { ...must, options: [choice('done', 'Сделано', 'green'), choice('part', 'Жду деталь', 'gold'), choice('cant', 'Не получилось', 'red')] }), field('tfx_note', 'Что сделали', 'long', onlyFor('tfx_said', 'done')), field('tfx_sum', 'Сколько потратили', 'money', { showWhen: all(when('tfx_said', 'eq', 'done')), hint: 'Материалы и работа. Пусто, если ничего' }), field('tfx_bill', 'Фото и чек', 'file', { showWhen: all(when('tfx_said', 'eq', 'done')) }),
          field('tfx_next', 'Когда вернётесь', 'date', onlyFor('tfx_said', 'part')), field('tfx_cant', 'Почему не получилось', 'text', onlyFor('tfx_said', 'cant')),
        ], { late: 'lead' }), due: { ref: 'data.tfx_until' } } as Step,
        condition('tfx_how', 'Чем закончилось?', branch('tfx_part', 'Ждём деталь', all(when('data.tfx_said', 'eq', 'part')), fix('tfx_wait', 'part'), untilDay('tfx_rest', 'data.tfx_next'), back('tfx_again', 'tfx_go')), branch('tfx_fail', 'Не получилось', all(when('data.tfx_said', 'eq', 'cant')), back('tfx_other', 'tfx_give')), branch('tfx_done', 'Сделано', null)),
        fix('tfx_save', 'done', { fix_note: ref('data.tfx_note'), fix_sum: ref('data.tfx_sum'), fix_done: ref('today') }),
        condition('tfx_cost', 'Были расходы?',
          branch('tfx_cost_yes', 'Да', all(when('data.tfx_sum', 'gt', 0)),
            money('tfx_money', 'expense', 'categories.repairs', ACCOUNT, ref('data.tfx_sum'), '{{row.fix_place}}: {{row.fix_what}}'),
            condition('tfx_payer', 'Кто платит?',
              branch('tfx_tenant', 'Арендатор', all(when('row.fix_pay', 'eq', 'tenant'), when('row.fix_client', 'filled')),
                // Договор нужен счёту, чтобы при выезде ремонт попал в долг.
                { id: 'tfx_lease', kind: 'record', op: 'find', baseId: LEASES, target: 'filter', filter: all(when('lea_client', 'has', { ref: 'row.fix_client' }), when('lea_place', 'has', { ref: 'row.fix_place' }), when('lea_status', 'in', LIVE)), set: [] }, bill('tfx_card', { what: { expr: 'текст("Ремонт: "; {row.fix_what})' }, client: 'row.fix_client', sum: 'data.tfx_sum', days: 5, more: { rnt_kind: val('fix'), rnt_place: ref('row.fix_place'), rnt_lease: ref('step.tfx_lease.rowId') } })),
              branch('tfx_owner', 'Собственник', all(when('row.fix_pay', 'eq', 'owner')), { ...record('tfx_minus', 'update', PLACES, 'ref:row.fix_place', {}), set: [{ fieldId: 'flt_minus', op: 'add', value: ref('data.tfx_sum') }] }), branch('tfx_we', 'Мы', null))),
          branch('tfx_cost_no', 'Нет', null)),
        condition('tfx_known', 'Арендатор известен?', branch('tfx_known_yes', 'Да', all(when('row.fix_client', 'filled')), tell('tfx_say', 'row.fix_client', 'Здравствуйте! Мы закончили: {{row.fix_what}}. {{data.tfx_note}} Всё ли в порядке? Если нет, просто ответьте на это сообщение.', task('tfx_call', role('manager'), 'спрашивает арендатора, всё ли починили: {{row.fix_what}}, {{row.fix_place}}, {{row.fix_phone}}', workdays(1)))), branch('tfx_known_no', 'Нет', null)),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ category: 'categories.rent', carry: CARRY, parts: PARTS }), bases, 'payment_in', 'payment_late', 'payment_some', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const broken = only(is('fix_status', 'in', ['new', 'work', 'part']));

export const rent: Builtin = {
  id: 'rent', icon: 'key', name: 'Сдача в аренду',
  about: 'Каждый месяц система сама выставляет счёт и напоминает арендатору, до последнего дня договора. Видно, что сдано и что пустует, кто должен, когда кончается договор и какой ремонт не сделан. Депозиты лежат на отдельном счёте.',
  group: 'realty', words: 'аренда арендатор арендодатель сдаю сдавать квартиры помесячно управление недвижимостью офисы коворкинг общежитие гаражи кладовые жильцы коммунальные lease landlord tenant',
  fits: ['Управление чужими квартирами', 'Офисы, магазины и склады', 'Коворкинг и кабинеты помесячно', 'Гаражи и кладовые', 'Общежитие и комнаты'],
  lacks: 'Сдаёте по суткам? Для этого есть «Посуточная аренда и гостевой дом». Тарифов на воду и свет система не знает: сумму вписываете вы. Правила о депозите, штрафах и выселении в каждой стране свои.', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Сдано и пустует', about: 'Сколько объектов сейчас сдано, свободно и в ремонте', roles: ['manager', 'owner'], config: report('base', PLACES, { view: 'shares', period: period('all'), groups: [by('flt_status')], measures: [amount('n', 'Объектов')] }) },
        { name: 'Сколько отдать собственникам', about: 'Аренда уже пришла, а собственнику её ещё не перевели', roles: ['owner'], config: report('base', PAYMENTS, { view: 'table', period: period('all'), filter: only(is('pm_status', 'eq', 'paid'), is('rnt_give', 'gt', 0), is('rnt_gave', 'eq', false)), groups: [by('rnt_owner')], limit: 50, measures: [calc('sum', 'Отдать', 'sum', 'rnt_give'), amount('n', 'Платежей')] }) },
        { name: 'Расходы на ремонт по объектам', about: 'Во что обошёлся ремонт каждого объекта за год', roles: ['owner'], config: report('base', FIXES, { view: 'table', period: period('year', 'fix_done'), filter: only(is('fix_status', 'eq', 'done')), groups: [by('fix_place')], limit: 30, measures: [calc('sum', 'Потратили', 'sum', 'fix_sum', undefined, 'down'), amount('n', 'Заявок')] }) },
        { name: 'Почему съезжают', about: 'Причины, по которым арендаторы уехали, за всё время', roles: ['owner'], config: report('base', LEASES, { view: 'shares', period: period('all'), filter: only(is('lea_why', 'filled')), groups: [by('lea_why')], measures: [amount('n', 'Договоров', undefined, 'down')] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Аренда сегодня', icon: 'key', roles: ['manager'],
          blocks: [
            tasks, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.lease_in', 'processes.lease_out'] }, rows('late', 'Не заплатили вовремя', PAYMENTS, 'table', null, ['pm_client', 'pm_what', 'pm_sum', 'pm_until', 'pm_promise'], only(is('pm_status', 'eq', 'late'))),
            rows('week', 'Должны заплатить на этой неделе', PAYMENTS, 'table', null, ['pm_client', 'pm_what', 'pm_sum', 'pm_until'], only(is('pm_status', 'eq', 'wait'), is('pm_until', 'soon', 7))), rows('places', 'Объекты по статусам', PLACES, 'board', 'flt_status', ['flt_name', 'flt_kind', 'flt_price']),
            { id: 'fix', kind: 'form', width: 'half', title: 'Записать поломку', baseId: FIXES, fields: ['fix_what', 'fix_place', 'fix_rush', 'fix_from', 'fix_phone', 'fix_photo'] },
          ],
        },
        { name: 'Мои ремонты', icon: 'wrench', roles: ['master'], blocks: [tasks, rows('mine', 'Что чинить', FIXES, 'table', null, ['fix_what', 'fix_place', 'fix_rush', 'fix_status', 'fix_phone'], broken)] },
        {
          name: 'Аренда в цифрах', icon: 'target', roles: ['owner'],
          blocks: [
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })), show('debt', 'third', 'Просрочено', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'eq', 'late')), measures: [calc('sum', 'Просрочено', 'sum', 'pm_sum', undefined, 'down')] })),
            show('empty', 'third', 'Свободных объектов', report('base', PLACES, { view: 'number', period: period('all'), filter: only(is('flt_status', 'eq', 'free')), measures: [amount('n', 'Объектов', undefined, 'down')] })), tasks,
            rows('ends', 'Договоры кончаются за два месяца', LEASES, 'table', null, ['lea_name', 'lea_until', 'lea_sum', 'lea_status', 'lea_who'], only(is('lea_status', 'in', LIVE), is('lea_until', 'soon', 60))), rows('give', 'Отдать собственникам', PAYMENTS, 'table', null, ['rnt_owner', 'pm_what', 'rnt_give', 'rnt_gave'], only(is('pm_status', 'eq', 'paid'), is('rnt_give', 'gt', 0), is('rnt_gave', 'eq', false))),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, accounts: { ...CORE.accounts, deposits: { name: 'Депозиты арендаторов' } },
      categories: {
        ...CORE.categories, rent: { name: 'Аренда', kind: 'income' }, deposit_in: { name: 'Депозиты получены', kind: 'income' }, deposit_out: { name: 'Депозиты возвращены', kind: 'expense' }, owners_out: { name: 'Выплаты собственникам', kind: 'expense' }, repairs: { name: 'Ремонт и содержание', kind: 'expense' },
      },
      kinds: kinds('jobs', 'payments', 'paperwork', 'support'), roles: { manager: { ...ROLES.manager, about: 'Заселяет, следит за оплатой, отвечает арендаторам и продлевает договоры' }, master: { ...ROLES.master, about: 'Чинит и пишет, что сделал и сколько потратил' }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(tenants, 'Кому вы сдаёте и как с ними связаться'), rent_places: { ...base('Объекты аренды', 'house', 'Что вы сдаёте, что свободно и сколько стоит', places), views: board('flt_status') },
        leases: { ...base('Договоры аренды', 'file-text', 'Кто, что и до какого дня снимает и когда платит', leases), views: { ...board('lea_status'), ...calendar('lea_until') } }, payments: paymentBase(pays),
        rent_fixes: { ...base('Поломки и ремонт', 'wrench', 'Что сломалось, кто чинит и сколько это стоило', fixes), views: board('fix_status') },
      },
      inbox: INBOX, processes: flows(),
      rights: {
        manager: { ...v.rights('manager'), inbox: 'all', caps: ['personal'], bases: { clients: work, rent_places: work, leases: { ...work, readonly: ['lea_held'] }, payments: { ...work, readonly: ['pm_booked', 'rnt_gave', 'rnt_out'] }, rent_fixes: work }, kinds: { jobs: run('all'), payments: run('all'), paperwork: run('all'), support: run('all') } },
        // Мастер видит свои заявки и адрес, но не аренду, долги и арендаторов.
        master: { ...v.rights('master'), bases: { rent_fixes: { ...own, create: false, hidden: ['fix_client', 'fix_pay'] }, rent_places: { ...look, hidden: ['flt_price', 'flt_owner', 'flt_phone', 'flt_share', 'flt_minus', 'flt_files'] } }, kinds: { support: run('own') } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal'],
          bases: { clients: keep, rent_places: keep, leases: keep, payments: keep, rent_fixes: keep, staff: look }, kinds: { jobs: lead, payments: lead, paperwork: lead, support: lead },
        },
      },
    };
  },
};
