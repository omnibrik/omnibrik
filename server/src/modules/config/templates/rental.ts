// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Прокат вещей, велосипедов, машин: бронь на даты без накладок, предоплата, залог, выдача, возврат и просрочка. Выделен из «Мастерской и проката»:
// «Велосипеды» оттуда узнаются по прежнему адресу (WAS в common.ts) и становятся вещами, которые здесь сдают.
import type { FieldDef } from '@crm/shared/fields';
import type { FormField, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, approval, back, branch, choice, CLEAR, condition, end, field, money, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { bookByHand, bookByLink, bookFields, freeFlow, holdFlow, longer, payFor, payFrom, wasHere, type Days } from '../recipes/bookings.ts';
import { tuned } from '../recipes/book.ts';
import { workHours } from '../recipes/fixing.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { cash, count, onlyFor, owes, pause, settle, settleForm, toPay, untilDay } from '../recipes/orders.ts';
import { board, calendar, howMany, onDate, tell } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, payments, REPORTS, ROLES, roles, seen } from './common.ts';
import { BOSS, income, owe, start, tasks } from './front.ts';
import { ACCOUNT, base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const THINGS = 'bases.rent_things';
const RENTALS = 'bases.rentals';
const desk = role('manager');
const D: Days = {
  base: RENTALS, key: 'rnl', turn: false, max: 90, from: 'Когда взять', until: 'Когда вернуть', desk,
  place: { base: THINGS, label: 'Что берут', price: 'rth_price', where: all(when('rth_status', 'ne', 'repair'), when('rth_status', 'ne', 'off')), show: ['rth_price', 'rth_deposit', 'rth_set'], hint: 'Цена стоит за день. Общую сумму назовём, когда подтвердим бронь' },
};
/** Эти брони ещё впереди или вещь уже на руках. */
const live = ['new', 'hold', 'sure', 'give', 'out', 'late'];
const things: FieldDef[] = [
  field('rth_name', 'Название', 'text', must), field('rth_code', 'Номер', 'text', { unique: true, hint: 'Инвентарный или госномер' }), field('rth_price', 'Цена за день', 'money', must), field('rth_deposit', 'Залог⟨прокат⟩', 'money'),
  field('rth_status', 'Статус', 'list', { ...must, initial: { value: 'free' }, options: [choice('free', 'Можно брать', 'green'), choice('rent', 'На руках', 'blue'), choice('repair', 'В ремонте', 'orange'), choice('off', 'Не сдаём', 'slate')], hint: 'В ремонте или не сдаём: забронировать нельзя' }),
  field('rth_set', 'Что в комплекте', 'long', { hint: 'Шлем, насадки, зарядка: по этому списку выдают и принимают' }), field('rth_photo', 'Фото', 'file'), field('rth_broken', 'Что сломалось', 'long'),
  field('rth_check', 'Проверить до', 'date', { hint: 'Обслуживание, страховка, осмотр: напомним за две недели' }), field('rth_todo', 'Что проверить', 'text'),
  field('rth_earned', 'Заработано', 'rollup', { linkBaseId: RENTALS, via: 'rnl_place', op: 'sum', of: 'rnl_sum', where: all(when('rnl_status', 'eq', 'back')) }), field('rth_spent', 'Потрачено на ремонт', 'money', { hint: 'Складывает процесс «Починить вещь из проката»' }),
];
const [thing, from, until, sum, pre, hold, paid, left, was, note] = bookFields(D, 'За прокат');
const rentals: FieldDef[] = [
  field('rnl_name', 'Прокат', 'text', must), field('rnl_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), thing, from, until,
  field('rnl_status', 'Статус', 'list', {
    initial: { value: 'new' }, options: [
      choice('new', 'Нужно подтвердить', 'red'), choice('hold', 'Ждём предоплату', 'gold'), choice('sure', 'Подтверждён', 'teal'), choice('give', 'Выдать⟨прокат⟩', 'violet'), choice('out', 'На руках', 'blue'), choice('late', 'Не вернули вовремя', 'orange'),
      choice('back', 'Вернули⟨прокат⟩', 'green'), choice('cancel', 'Отменён', 'slate'),
    ],
  }),
  sum, pre, hold, paid, left, field('rnl_deposit', 'Залог взяли', 'money'), field('rnl_kept', 'Залог⟨прокат⟩', 'list', { options: [choice('here', 'У нас', 'gold'), choice('back', 'Вернули⟨прокат⟩', 'green'), choice('part', 'Удержали', 'red')] }),
  field('rnl_start', 'Выдали⟨прокат⟩', 'date'), field('rnl_end', 'Вернули⟨прокат⟩', 'date'), field('rnl_given', 'Фото при выдаче', 'file'), field('rnl_taken', 'Фото при возврате', 'file'), was, note,
];
const bases: Record<string, FieldDef[]> = {
  clients: clients(
    client.from, client.agree, client.last, field('rcl_doc', 'Документ', 'secret', { personal: true, hint: 'Номер документа, если без него не выдаёте. Кто открывал, видно в журнале' }),
    field('rcl_ok', 'Выдаём этому клиенту', 'list', { options: [choice('yes', 'Да', 'green'), choice('no', 'Только с согласия управляющего', 'red')] }),
  ),
  rent_things: things, rentals, payments: payments(payFor(D, 'Прокат')),
};
const set = (id: string, more: Parameters<typeof record>[4]) => record(id, 'update', RENTALS, 'source', more);
const item = (id: string, more: Parameters<typeof record>[4]) => record(id, 'update', THINGS, 'ref:row.rnl_place', more);
/** Подпись в задаче только там, где есть что подписать: пустых «Залог» и «Комплект» не бывает. */
const words = (id: string, by: { expr: string }): Step => count(id, 'Подсказка', 'text', by);
const extend = (said: string): FormField[] => [field('rno_day', 'До какого дня', 'date', onlyFor(said, 'more'))];
const flows = () => ({
  rent_link: process({
    group: 'visits', gain: 'Клиент видит, что свободно, и бронирует сам. Одну вещь двоим система не отдаст.',
    name: 'Забронировать вещь по ссылке', about: 'Клиент выбирает вещь и свободные дни. Менеджер перезванивает в течение рабочего часа, подтверждает и договаривается о предоплате.', icon: 'key', kind: 'visits',
    def: bookByLink('rnk', D, {
      title: 'Бронь: {{data.rnk_place}}, {{data.rnk_from}}', ask: [], set: {}, action: 'звонит и подтверждает бронь: {{data.rnk_place}}, с {{data.rnk_from}} по {{data.rnk_until}}, {{step.rnk_card.rnl_sum}}, {{data.rnk_name}}, {{data.rnk_phone}}',
      silent: 'решает, держать ли бронь: клиент не отвечает. {{data.rnk_place}}, с {{data.rnk_from}} по {{data.rnk_until}}, {{data.rnk_name}}, {{data.rnk_phone}}',
    }),
  }, bases),
  rent_desk: process({
    group: null, name: 'Выдать или забронировать', about: 'Берут сейчас или на другие дни: система показывает только свободное и считает сумму. Постоянный клиент второй раз не заводится.', icon: 'key', kind: 'visits',
    def: bookByHand('rnd', D, { title: 'Прокат: {{data.rnd_place}}, {{data.rnd_from}}', ask: [], set: {}, now: { label: 'Берут прямо сейчас', status: 'give' } }),
  }, bases),
  rent_hold: process({
    group: 'money', gain: 'Вещь не держат для того, кто не заплатит: срок вышел, и вы сразу решаете, что с бронью.',
    name: 'Предоплата за прокат', about: 'Клиент узнаёт, сколько внести и до какого дня. Деньги пришли: бронь подтверждена. Не пришли: менеджер решает, подождать или снять бронь.', icon: 'wallet', kind: 'payments',
    def: holdFlow('rnh', D, {
      title: 'Предоплата: {{row.rnl_name}}', text: 'Здравствуйте! Держим для вас: {{row.rnl_place}}, с {{row.rnl_from}} по {{row.rnl_until}}. Чтобы бронь осталась за вами, внесите предоплату {{row.rnl_pre}} до {{row.rnl_hold}}.', what: { expr: 'текст("Предоплата: "; {row.rnl_name})' },
      ask: 'просит предоплату {{row.rnl_pre}} до {{row.rnl_hold}}: {{row.rnl_name}}', late: 'решает, что с бронью: предоплата не пришла. {{row.rnl_name}}, с {{row.rnl_from}}', news: 'Предоплата пришла, бронь подтверждена: {{row.rnl_name}}, с {{row.rnl_from}}',
    }),
  }, bases),
  rent_soon: process({
    group: null, name: 'Завтра выдача', about: 'Накануне клиенту напоминают о брони, а в сам день она встаёт в «Выдать».', icon: 'bell', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: RENTALS, field: 'rnl_from', shift: { n: 1, unit: 'day', dir: 'before' }, time: '12:00', missed: true, filter: all(when('rnl_status', 'eq', 'sure')) }, title: 'Скоро выдача: {{row.rnl_name}}, {{row.rnl_from}}',
      steps: [
        condition('rns_far', 'До выдачи ещё есть время?',
          branch('rns_far_yes', 'Да', all(when('row.rnl_from', 'gt', { ref: 'today' })),
            tell('rns_say', 'row.rnl_client', 'Здравствуйте! Напоминаем о брони: {{row.rnl_place}}, ждём вас {{row.rnl_from}}. Планы изменились? Ответьте на это сообщение.',
              task('rns_call', desk, 'напоминает о брони: {{row.rnl_name}}, {{row.rnl_from}}', workHours(4), [field('rns_said', 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Придёт', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('no', 'Не придёт', 'red')], hint: 'Переносит? Поставьте новые дни в карточке проката и закройте словом «Придёт»' })]),
              condition('rns_what', 'Клиент придёт?', branch('rns_no', 'Нет', all(when('data.rns_said', 'eq', 'no')), set('rns_off', { rnl_status: val('cancel') }), end('rns_end', 'Клиент не придёт', 'ok')), branch('rns_yes', 'Да', null))),
            untilDay('rns_wait', 'row.rnl_from')),
          branch('rns_far_no', 'Нет', null)),
        condition('rns_today', 'Выдаём сегодня?', branch('rns_go', 'Да', all(when('row.rnl_status', 'eq', 'sure'), when('row.rnl_from', 'lte', { ref: 'today' })), set('rns_give', { rnl_status: val('give') })), branch('rns_moved', 'Нет', null)),
      ],
    }),
  }, bases),
  rent_out: process({
    group: 'visits', gain: 'Залог, фото и срок записаны при выдаче: при возврате спорить не о чем.',
    name: 'Выдача и возврат', about: 'При выдаче записаны комплект, залог, фото и оплата. При возврате вещь сверяют, залог отдают или удерживают часть с причиной. Захотели продлить: система проверит, не ждёт ли вещь другой клиент.', icon: 'arrow-left-right', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: RENTALS, on: 'change', filter: all(when('rnl_status', 'eq', 'give')) }, title: 'Прокат: {{row.rnl_name}}',
      steps: [
        condition('rno_ban', 'Нужно согласие управляющего?',
          branch('rno_ban_yes', 'Да', all(when('row.rnl_client.rcl_ok', 'eq', 'no')), { ...approval('rno_ok', role('owner'), 'решает, выдавать ли: {{row.rnl_name}}', workHours(1)), branches: [branch('rno_may', 'Подтверждено', null), branch('rno_not', 'Отказ', null, set('rno_ban_off', { rnl_status: val('cancel') }))] } as Step),
          branch('rno_ban_no', 'Нет', null)),
        words('rno_set', { expr: 'если(пусто({row.rnl_place.rth_set}); ""; текст("Комплект: "; {row.rnl_place.rth_set}; "."))' }), words('rno_ask', { expr: 'если({row.rnl_place.rth_deposit} > 0; "Залог:"; "")' }), owes('rnp', 'row.rnl_left'),
        task('rno_give', desk, 'выдаёт: {{row.rnl_name}}, вернуть {{row.rnl_until}}. {{data.rno_set}} {{data.rno_ask}} {{row.rnl_place.rth_deposit}}', workdays(1), [
          field('rno_went', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Выдали⟨прокат⟩', 'green'), choice('no', 'Не пришли или передумали', 'red')], hint: 'Переносят на другой день? Поменяйте дни в карточке и поставьте статус «Подтверждён»' }),
          field('rno_deposit', 'Залог взяли', 'money', { showWhen: all(when('rno_went', 'eq', 'yes')), hint: 'Залог это не доход: в финансы он не попадает' }), ...settleForm('rnp', 'row.rnl_left', { only: when('rno_went', 'eq', 'yes') }), field('rno_shot', 'Фото при выдаче', 'file', { showWhen: all(when('rno_went', 'eq', 'yes')) }),
        ], { late: 'lead' }),
        condition('rno_gone', 'Выдали?',
          branch('rno_gone_no', 'Нет', all(when('data.rno_went', 'eq', 'no')), condition('rno_still', 'Бронь ещё ждёт выдачи?', branch('rno_still_yes', 'Да', all(when('row.rnl_status', 'eq', 'give')), set('rno_off', { rnl_status: val('cancel') })), branch('rno_still_no', 'Нет', null)), end('rno_end', 'Не выдали', 'ok')),
          branch('rno_gone_yes', 'Да', null)),
        set('rno_row', { rnl_status: val('out'), rnl_start: ref('today'), rnl_deposit: ref('data.rno_deposit'), rnl_given: ref('data.rno_shot') }), item('rno_item', { rth_status: val('rent') }),
        condition('rno_pledge', 'Залог взяли?', branch('rno_pledge_yes', 'Да', all(when('data.rno_deposit', 'gt', 0)), set('rno_here', { rnl_kept: val('here') })), branch('rno_pledge_no', 'Нет', null)), ...settle('rnp', payFrom(D, 'rno_row')),
        words('rno_has', { expr: 'если({row.rnl_deposit} > 0; "Залог:"; "")' }),
        // Вернуть могут и раньше срока, поэтому задача ждёт с самой выдачи.
        owes('rnr', 'row.rnl_left'), ...toPay('rnr', 'row.rnl_left'),
        { ...task('rno_back', desk, 'принимает: {{row.rnl_name}}, вернуть {{row.rnl_until}}. {{data.rno_set}} {{data.rno_has}} {{row.rnl_deposit}} {{data.rnr_word}} {{data.rnr_topay}} Цена за день: {{row.rnl_place.rth_price}}. {{data.rno_note}}', workdays(1), [
          field('rno_said', 'Чем закончилось', 'list', { ...must, options: [choice('back', 'Вернули⟨прокат⟩', 'green'), choice('more', 'Продлевают', 'blue')] }), ...extend('rno_said'),
          field('rno_state', 'В каком виде', 'list', { ...onlyFor('rno_said', 'back'), options: [choice('good', 'Всё в порядке', 'green'), choice('broken', 'Нужен ремонт', 'red')] }), field('rno_broken', 'Что сломалось', 'long', onlyFor('rno_state', 'broken')),
          ...settleForm('rnr', 'row.rnl_left', { only: when('rno_said', 'eq', 'back'), always: true, hint: 'Остаток, лишние дни, топливо, мойка' }), field('rno_keep', 'Удержали из залога', 'money', { showWhen: all(when('rno_said', 'eq', 'back')), hint: 'Остальное вернули. Пусто: вернули весь залог' }),
          field('rno_after', 'Фото при возврате', 'file', { showWhen: all(when('rno_said', 'eq', 'back')) }),
        ], { late: 'lead' }), due: { ref: 'row.rnl_until' } } as Step,
        condition('rno_what', 'Вернули?',
          branch('rno_more', 'Продлевают', all(when('data.rno_said', 'eq', 'more')), ...longer('rno', D, 'rnr_left_step'), set('rno_on', { rnl_status: val('out') }), back('rno_again', 'rnr_left_step')),
          branch('rno_yes', 'Вернули⟨прокат⟩', null)),
        // Вещь снова на месте: дни брони свободны сразу, в том числе сегодняшний. Когда брали и вернули, остаётся в «Выдали» и «Вернули».
        set('rno_done', { rnl_status: val('back'), rnl_taken: ref('data.rno_after'), rnl_end: ref('today'), rnl_from: CLEAR, rnl_until: CLEAR }),
        ...settle('rnr', payFrom(D, 'rno_done')),
        condition('rno_held', 'Что с залогом?',
          branch('rno_held_part', 'Удержали часть', all(when('data.rno_keep', 'gt', 0)), cash('rno_keep_in', { what: { expr: 'текст("Удержано из залога: "; {row.rnl_name})' }, client: 'row.rnl_client', sum: 'data.rno_keep' }), set('rno_kept', { rnl_kept: val('part') })),
          branch('rno_held_back', 'Вернули весь', all(when('row.rnl_kept', 'eq', 'here')), set('rno_free', { rnl_kept: val('back') })), branch('rno_held_no', 'Залога не было', null)),
        condition('rno_fine', 'Нужен ремонт?', branch('rno_fine_no', 'Да', all(when('data.rno_state', 'eq', 'broken')), item('rno_bad', { rth_status: val('repair'), rth_broken: ref('data.rno_broken') })), branch('rno_fine_yes', 'Нет', null, item('rno_good', { rth_status: val('free') }))),
        wasHere('rno_seen', 'row.rnl_client'),
      ],
    }),
  }, bases),
  rent_back: process({
    group: 'visits', gain: 'О возврате помнит система: напоминает клиенту утром, а о просрочке вы узнаёте на следующий день, а не через неделю.',
    name: 'Пора вернуть', about: 'Утром в день возврата клиент получает напоминание. Не вернули: на следующий день менеджер звонит, а если клиент молчит, об этом узнаёт управляющий.', icon: 'bell', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: RENTALS, field: 'rnl_until', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('rnl_status', 'eq', 'out')) }, title: 'Возврат: {{row.rnl_name}}, {{row.rnl_until}}',
      steps: [
        tell('rnb_say', 'row.rnl_client', 'Здравствуйте! Сегодня ждём возврат: {{row.rnl_place}}. Хотите продлить? Ответьте на это сообщение.', notify('rnb_today', desk, 'Сегодня должны вернуть: {{row.rnl_name}}')),
        count('rnb_next', 'На следующий день', 'date', { expr: 'плюсдней({row.rnl_until}; 1)' }), untilDay('rnb_wait', 'data.rnb_next'), pause('rnb_morning', { n: 9, unit: 'hour' }),
        condition('rnb_late', 'Всё ещё не вернули?',
          branch('rnb_late_yes', 'Да', all(when('row.rnl_status', 'eq', 'out'), when('row.rnl_until', 'lt', { ref: 'today' })),
            set('rnb_mark', { rnl_status: val('late') }),
            task('rnb_call', desk, 'узнаёт, когда вернут: {{row.rnl_name}}, срок был {{row.rnl_until}}. Залог {{row.rnl_deposit}}, каждый лишний день {{row.rnl_place.rth_price}}', workHours(3), [
              field('rnb_said', 'Что ответил клиент', 'list', { ...must, options: [choice('soon', 'Скоро вернёт', 'green'), choice('none', 'Не отвечает', 'red')], hint: 'Продлевает? Откройте задачу «принимает» и выберите там «Продлевают»' }), field('rnb_note', 'Подробности', 'text'),
            ], { late: 'lead' }),
            condition('rnb_what', 'Клиент ответил?', branch('rnb_none', 'Нет', all(when('data.rnb_said', 'eq', 'none')), notify('rnb_boss', role('owner'), 'Не вернули и не отвечают: {{row.rnl_name}}, срок был {{row.rnl_until}}. Залог {{row.rnl_deposit}}')), branch('rnb_ok', 'Да', null))),
          branch('rnb_late_no', 'Нет', null)),
      ],
    }),
  }, bases),
  rent_fix: process({
    group: 'support', gain: 'Сломанную вещь не выдадут следующему клиенту, а сколько на неё потратили, видно в её карточке.',
    name: 'Починить вещь из проката', about: 'Вещь вернулась сломанной: бронировать её нельзя, пока мастер не починит. Расход попадает в финансы. На неё уже есть брони? Менеджер узнает сразу.', icon: 'wrench', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: THINGS, on: 'change', filter: all(when('rth_status', 'eq', 'repair'), when('rth_broken', 'filled')) }, title: 'Починить: {{row.rth_name}}',
      steps: [
        record('rnf_self', 'update', THINGS, 'source', { rth_status: val('repair') }), howMany('rnf_ahead', 'Броней впереди', RENTALS, all(when('rnl_place', 'eq', { ref: 'step.rnf_self.rowId' }), when('rnl_status', 'in', ['new', 'hold', 'sure', 'give']))),
        condition('rnf_wait', 'На неё уже есть брони?', branch('rnf_wait_yes', 'Да', all(when('data.rnf_ahead', 'gt', 0)), notify('rnf_tell', desk, 'В ремонте: {{row.rth_name}}. На неё есть брони, проверьте, успеете ли, или предложите замену')), branch('rnf_wait_no', 'Нет', null)),
        task('rnf_do', role('master'), 'чинит: {{row.rth_name}}. {{row.rth_broken}}', workdays(2), [
          field('rnf_said', 'Чем закончилось', 'list', { ...must, options: [choice('ok', 'Починили, можно выдавать', 'green'), choice('off', 'Починить нельзя', 'red')] }), field('rnf_cost', 'Потратили на детали', 'money', { hint: 'Пусто, если ничего' }),
        ], { late: 'lead' }),
        condition('rnf_what', 'Починили?', branch('rnf_off', 'Нет', all(when('data.rnf_said', 'eq', 'off')), record('rnf_stop', 'update', THINGS, 'source', { rth_status: val('off') }), notify('rnf_boss', role('owner'), 'Починить нельзя: {{row.rth_name}}. {{row.rth_broken}}')), branch('rnf_ok', 'Да', null, record('rnf_free', 'update', THINGS, 'source', { rth_status: val('free'), rth_broken: CLEAR }))),
        condition('rnf_paid', 'Были расходы?',
          branch('rnf_paid_yes', 'Да', all(when('data.rnf_cost', 'gt', 0)), { ...record('rnf_add', 'update', THINGS, 'source', {}), set: [{ fieldId: 'rth_spent', op: 'add', value: ref('data.rnf_cost') }] } as Step, money('rnf_out', 'expense', 'categories.materials', ACCOUNT, ref('data.rnf_cost'), 'Ремонт: {{row.rth_name}}')),
          branch('rnf_paid_no', 'Нет', null)),
      ],
    }),
  }, bases),
  rent_check: process({
    group: 'quality', gain: 'Вещь не сломается у клиента и не поедет с просроченной страховкой: о сроке напомнят заранее.',
    name: 'Проверить вещь к сроку', about: 'За две недели до даты менеджер узнаёт, что проверить или продлить, и ставит следующую дату.', icon: 'shield', kind: 'jobs',
    asks: { days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 90 } },
    def: onDate('rne', {
      base: THINGS, field: 'rth_check', shift: { n: 14, unit: 'day', dir: 'before' }, open: [when('rth_status', 'ne', 'off')], title: 'Проверить: {{row.rth_name}}, {{row.rth_check}}', who: desk, ask: 'проверяет до {{row.rth_check}}: {{row.rth_name}}. {{row.rth_todo}}', due: workdays(5), question: ['Что сделали', 'Сделали?'],
      next: { id: 'next', label: 'Сделали, есть новая дата', color: 'green', day: 'Когда проверить снова' }, ends: [{ id: 'off', label: 'Больше не нужно', color: 'slate', set: { rth_check: CLEAR } }],
    }),
  }, bases),
  rent_cancel: process({
    group: null, name: 'Отмена проката', about: 'Поставили «Отменён», и дни снова свободны. Неоплаченную предоплату больше не ждут, а если клиент уже заплатил, менеджер решает, вернуть ли деньги.', icon: 'circle-x', kind: 'visits',
    def: freeFlow('rnc', D, { title: 'Отмена: {{row.rnl_name}}, {{row.rnl_from}}', ask: 'решает, вернуть ли деньги за отменённый прокат: {{row.rnl_name}}, заплатили {{row.rnl_paid}}', back: 'Возврат: {{row.rnl_name}}' }),
  }, bases),
  ...tuned(moneyRecipes(), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const list = (id: string, title: string, baseId: string, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter });
const COLUMNS = ['rnl_name', 'rnl_client', 'rnl_from', 'rnl_until', 'rnl_left', 'rnl_status'];
const number = (id: string, title: string, statuses: string[], measure: object) => show(id, 'third', title, report('base', RENTALS, { view: 'number', period: period('all'), filter: only(is('rnl_status', 'in', statuses)), measures: [measure as ReturnType<typeof amount>] }));

export const rental: Builtin = {
  id: 'rental', icon: 'key', name: 'Прокат вещей, велосипедов, машин',
  about: 'Видно, что свободно, что на руках и когда вернётся. Клиент бронирует дни сам, одну вещь двоим система не отдаст. Залог, фото и оплата записаны, о возврате напомнят, а просрочку вы заметите сразу.',
  group: 'trade', words: 'аренда напрокат велопрокат автопрокат каршеринг самокаты мопеды квадроциклы лодки сап лыжи сноуборд коньки перфоратор леса бензопила камера объектив платье костюм прицеп палатка коляска',
  fits: ['Прокат машин', 'Прокат велосипедов и самокатов', 'Аренда инструмента и техники', 'Прокат лыж и снаряжения', 'Аренда фото- и видеотехники', 'Прокат платьев и костюмов', 'Детские товары и всё для праздника'],
  lacks: 'Цена считается за день: почасовой аренды и скидок за срок нет, сумму поправите сами. На странице брони клиент видит цену, залог и комплект, но не фото. Залог только записывают, банк его не держит. Договора, страховки и слежения за машиной нет: правила своей страны добавляете вы.',
  later: ['telegram', 'site', 'mail'], was: ['bases.ws_clients', 'bases.ws_bikes', 'roles.ws_master'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'from'), ...seen(['owner', 'manager'], 'debts'),
        { name: 'Какие вещи зарабатывают', about: 'Сколько раз каждую вещь брали за последние 90 дней и на какую сумму', roles: ['owner'], config: report('base', RENTALS, { view: 'table', period: period('days90', 'rnl_start'), filter: only(is('rnl_status', 'in', ['out', 'late', 'back'])), groups: [by('rnl_place')], limit: 50, measures: [amount('n', 'Прокатов'), calc('sum', 'На сумму', 'sum', 'rnl_sum')] }) },
        { name: 'Чем закончились брони вещей', about: 'Сколько броней дошло до выдачи, а сколько отменили: за последние 90 дней', roles: ['owner', 'manager'], config: report('base', RENTALS, { view: 'shares', period: period('days90'), groups: [by('rnl_status')], measures: [amount('n', 'Броней')] }) },
      ],
      sections: [
        {
          name: 'Выдача и возврат вещей', icon: 'key', roles: ['manager', 'owner'],
          blocks: [
            tasks, start('Начать', 'rent_desk'), list('give', 'Выдать сегодня', RENTALS, COLUMNS, only(is('rnl_status', 'eq', 'give'))), list('return', 'Вернут сегодня и кто опаздывает', RENTALS, COLUMNS, { match: 'all', items: [when('rnl_status', 'in', ['out', 'late']), when('rnl_until', 'lte', { ref: 'today' })] }),
            { id: 'days', kind: 'base', width: 'full', title: 'Брони по дням', baseId: RENTALS, view: 'calendar', calendar: 'plan', processId: 'processes.rent_desk', field: 'rnl_from', columns: ['rnl_name', 'rnl_until', 'rnl_status'], filter: only(is('rnl_status', 'in', live)) },
            list('things', 'Вещи', THINGS, ['rth_name', 'rth_code', 'rth_price', 'rth_deposit', 'rth_status']), owe,
          ],
        },
        { name: 'Что починить', icon: 'wrench', roles: ['master'], blocks: [tasks, list('broken', 'В ремонте', THINGS, ['rth_name', 'rth_code', 'rth_broken'], only(is('rth_status', 'eq', 'repair')))] },
        {
          name: 'Прокат в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Вещи.** Впишите в базу «Что сдаём» всё, что даёте напрокат: название, номер, цену за день и залог. Пока их нет, бронировать нечего.\n- **Люди.** На странице «Сотрудники» дайте роль «Менеджер» тем, кто выдаёт, и «Мастер» тому, кто чинит. Мастера нет? Возьмите эту роль себе.\n- **Первый прокат.** Нажмите «Выдать или забронировать».\n- **Ссылка для клиентов.** Откройте процесс «Забронировать вещь по ссылке», шаг «Старт», и поставьте ссылку в соцсети и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, number('away', 'Сейчас на руках', ['out', 'late'], amount('n', 'Прокатов')), number('late', 'Не вернули вовремя', ['late'], amount('n', 'Не вернули', undefined, 'down')),
            show('pledge', 'half', 'Залоги у нас', report('base', RENTALS, { view: 'number', period: period('all'), filter: only(is('rnl_kept', 'eq', 'here')), measures: [calc('sum', 'Залоги', 'sum', 'rnl_deposit')] })), show('debts', 'half', 'Кто должен', REPORTS.debts.config),
            list('worth', 'Сколько вещи заработали и сколько на них потратили', THINGS, ['rth_name', 'rth_earned', 'rth_spent', 'rth_status', 'rth_check']),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, inbox: INBOX, processes: flows(), categories: { ...CORE.categories, ...categories('service', 'refunds', 'materials') }, kinds: kinds('visits', 'jobs', 'payments'),
      roles: { manager: { ...ROLES.manager, about: 'Бронирует, выдаёт и принимает вещи, берёт залог и оплату' }, master: { ...ROLES.master, about: 'Чинит вещи после возврата. Клиентов и денег не видит' }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Кто берёт у вас напрокат'), rent_things: { ...base('Что сдаём', 'tag', 'Каждая вещь: цена за день, залог, комплект и в каком она виде', things), views: board('rth_status') },
        rentals: { ...base('Прокаты', 'key', 'Кто, что и на какие дни взял', rentals), views: { ...calendar('rnl_from', 'plan'), ...board('rnl_status') } }, payments: paymentBase(bases.payments),
      },
      rights: {
        // Документ клиента записывает тот, кто выдаёт.
        manager: { ...v.rights('manager'), inbox: 'all', caps: ['personal'], bases: { clients: work, rent_things: { ...work, hidden: ['rth_earned', 'rth_spent'] }, rentals: work, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { visits: run('all'), jobs: run('all'), payments: { ...run('all'), start: false } } },
        master: { ...v.rights('master'), bases: { rent_things: { ...look, hidden: ['rth_earned', 'rth_price', 'rth_deposit'] } }, processes: { rent_fix: { ...run('own'), start: false } } },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: BOSS, bases: { clients: keep, rent_things: keep, rentals: keep, payments: keep, staff: work }, kinds: { visits: lead, jobs: lead, payments: lead } },
      },
    };
  },
};
