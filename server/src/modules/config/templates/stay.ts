// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Посуточная аренда и гостевой дом: бронь по дням без накладок, предоплата, заезд, выезд и уборка. В день выезда заезжает следующий гость.
// Уборка это отдельный процесс от карточки жилья: кто убирает, тот не видит ни имён, ни денег.
import type { FieldDef } from '@crm/shared/fields';
import type { Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, branch, choice, CLEAR, condition, end, field, money, must, notify, record, ref, task, val, when } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { bookByHand, bookByLink, bookFields, freeFlow, holdFlow, longer, payFor, payFrom, wasHere, type Days } from '../recipes/bookings.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { onlyFor, owes, settle, settleForm, untilDay } from '../recipes/orders.ts';
import { board, calendar, howMany, tell } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, payments, REPORTS, ROLES, roles, seen } from './common.ts';
import { BOSS, except, income, owe, start, tasks } from './front.ts';
import { ACCOUNT, base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const ROOMS = 'bases.rooms';
const STAYS = 'bases.stays';
const desk = role('desk');
const D: Days = { base: STAYS, key: 'sty', turn: true, max: 60, from: 'Заезд', until: 'Выезд', desk, place: { base: ROOMS, label: 'Жильё⟨бронь⟩', price: 'rmm_price', where: all(when('rmm_on', 'eq', 'on')), show: ['rmm_price', 'rmm_guests', 'rmm_has'], hint: 'Цена стоит за сутки. Общую сумму назовём, когда подтвердим бронь' } };
const live = ['new', 'hold', 'sure', 'due', 'in'];
/** Гости приезжают и в выходные, поэтому сроки здесь в обычных часах, а не в рабочих. */
const hours = (n: number) => ({ n, unit: 'hour' as const });
const rooms: FieldDef[] = [
  field('rmm_name', 'Название', 'text', { ...must, hint: 'Квартира на Садовой, домик 3, номер 12' }), field('rmm_price', 'Цена за сутки', 'money', must), field('rmm_guests', 'Сколько гостей', 'number'),
  field('rmm_on', 'Сдаём', 'list', { ...must, initial: { value: 'on' }, options: [choice('on', 'Сдаём', 'green'), choice('fix', 'Ремонт', 'orange'), choice('off', 'Закрыто', 'slate')], hint: 'Ремонт или закрыто: забронировать нельзя' }),
  field('rmm_clean', 'Уборка', 'list', { initial: { value: 'clean' }, options: [choice('clean', 'Убрано⟨жильё⟩', 'green'), choice('dirty', 'Нужно убрать', 'red')] }), field('rmm_broken', 'Что сломалось', 'long'),
  field('rmm_how', 'Адрес и как попасть', 'long', { hint: 'Гость получит это накануне заезда: адрес, код, где ключ' }), field('rmm_has', 'Что есть', 'long', { hint: 'Кровати, кухня, парковка, можно ли с животными' }), field('rmm_photo', 'Фото', 'file'),
];
const [place, from, until, sum, pre, hold, paid, left, was, note] = bookFields(D, 'За проживание');
const stays: FieldDef[] = [
  field('sty_name', 'Бронь⟨жильё⟩', 'text', must), field('sty_client', 'Гость', 'link', { linkBaseId: CLIENTS }), place, from, until, field('sty_nights', 'Суток', 'formula', { resultType: 'number', expr: 'если(пусто({sty_from}); 0; дней({sty_from}; {sty_until}))' }), field('sty_guests', 'Гостей', 'number'),
  field('sty_status', 'Статус', 'list', {
    initial: { value: 'new' }, options: [
      choice('new', 'Нужно подтвердить', 'red'), choice('hold', 'Ждём предоплату', 'gold'), choice('sure', 'Подтверждена', 'teal'), choice('due', 'Заезд сегодня', 'violet'), choice('in', 'Живут', 'blue'), choice('out', 'Выехали', 'green'), choice('missed', 'Не приехали', 'brown'), choice('cancel', 'Отменена', 'slate'),
    ],
  }),
  sum, pre, hold, paid, left, field('sty_source', 'Откуда бронь', 'list', { options: [choice('call', 'Позвонили или написали', 'blue'), choice('link', 'По нашей ссылке', 'green'), choice('area', 'Площадка бронирования', 'gold'), choice('again', 'Уже были у нас', 'violet')] }), was, note,
];
const bases: Record<string, FieldDef[]> = { clients: clients(client.agree, client.last), rooms, stays, payments: payments(payFor(D, 'Бронь жилья')) };

const set = (id: string, more: Parameters<typeof record>[4]) => record(id, 'update', STAYS, 'source', more);
const guests = (id: string) => field(`${id}_guests`, 'Сколько гостей', 'number');
const flows = () => ({
  stay_link: process({
    group: 'visits', gain: 'Гость видит свободные дни и бронирует напрямую, без площадки и без переписки.',
    name: 'Забронировать жильё по ссылке', about: 'Гость выбирает жильё и свободные дни. Ресепшен перезванивает в течение рабочего часа, подтверждает и договаривается о предоплате.', icon: 'house', kind: 'visits',
    def: bookByLink('syl', D, {
      title: 'Бронь: {{data.syl_place}}, {{data.syl_from}}', ask: [guests('syl')], set: { sty_guests: ref('data.syl_guests'), sty_source: val('link') },
      action: 'звонит гостю и подтверждает бронь: {{data.syl_place}}, с {{data.syl_from}} по {{data.syl_until}}, {{step.syl_card.sty_sum}}, {{data.syl_name}}, {{data.syl_phone}}',
      silent: 'решает, держать ли дни: гость не отвечает. {{data.syl_place}}, с {{data.syl_from}} по {{data.syl_until}}, {{data.syl_name}}, {{data.syl_phone}}',
    }),
  }, bases),
  stay_desk: process({
    group: null, name: 'Новая бронь жилья', about: 'Позвонили, написали или пришла бронь с площадки: система показывает только свободные дни и считает сумму. Гости уже приехали? Их можно заселить сразу.', icon: 'house', kind: 'visits',
    def: bookByHand('syd', D, {
      title: 'Бронь: {{data.syd_place}}, {{data.syd_from}}', ask: [guests('syd'), field('syd_source', 'Откуда бронь', 'list', { options: stays.find((f) => f.id === 'sty_source')!.options })], set: { sty_guests: ref('data.syd_guests'), sty_source: ref('data.syd_source') },
      now: { label: 'Гости уже здесь', status: 'due' },
    }),
  }, bases),
  stay_hold: process({
    group: 'money', gain: 'Дни не держат для того, кто не заплатит: срок вышел, и вы сразу решаете, что с бронью.',
    name: 'Предоплата за бронь жилья', about: 'Гость узнаёт, сколько внести и до какого дня. Деньги пришли: бронь подтверждена. Не пришли: ресепшен решает, подождать или снять бронь.', icon: 'wallet', kind: 'payments',
    def: holdFlow('syh', D, {
      title: 'Предоплата: {{row.sty_name}}', text: 'Здравствуйте! Держим для вас: {{row.sty_place}}, заезд {{row.sty_from}}, выезд {{row.sty_until}}. Чтобы бронь осталась за вами, внесите предоплату {{row.sty_pre}} до {{row.sty_hold}}.', what: { expr: 'текст("Предоплата: "; {row.sty_name})' },
      ask: 'просит у гостя предоплату {{row.sty_pre}} до {{row.sty_hold}}: {{row.sty_name}}', late: 'решает, что с бронью: гость не внёс предоплату. {{row.sty_name}}, заезд {{row.sty_from}}', news: 'Предоплата пришла, бронь подтверждена: {{row.sty_name}}, заезд {{row.sty_from}}',
    }),
  }, bases),
  stay_soon: process({
    group: 'visits', gain: 'Гость накануне знает адрес и как попасть, а вы знаете, приедет ли он.',
    name: 'Завтра заезд гостей', about: 'Накануне гость получает адрес и инструкцию, как попасть. Писать некуда? Ему звонят. В сам день бронь встаёт в «Заезд сегодня».', icon: 'bell', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: STAYS, field: 'sty_from', shift: { n: 1, unit: 'day', dir: 'before' }, time: '12:00', missed: true, filter: all(when('sty_status', 'eq', 'sure')) }, title: 'Скоро заезд: {{row.sty_name}}, {{row.sty_from}}',
      steps: [
        condition('sys_far', 'До заезда ещё есть время?',
          branch('sys_far_yes', 'Да', all(when('row.sty_from', 'gt', { ref: 'today' })),
            tell('sys_say', 'row.sty_client', 'Здравствуйте! Ждём вас {{row.sty_from}}: {{row.sty_place}}. {{row.sty_place.rmm_how}} Во сколько приедете? Просто ответьте на это сообщение.',
              task('sys_call', desk, 'звонит гостю перед заездом: {{row.sty_name}}, {{row.sty_from}}. Рассказывает, как попасть', hours(8), [field('sys_said', 'Что ответил гость', 'list', { ...must, options: [choice('yes', 'Приедет', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('no', 'Не приедет', 'red')], hint: 'Переносит? Поставьте новые дни в карточке брони и закройте словом «Приедет»' })]),
              condition('sys_what', 'Гость приедет?', branch('sys_no', 'Нет', all(when('data.sys_said', 'eq', 'no')), set('sys_off', { sty_status: val('cancel') }), end('sys_end', 'Гость не приедет', 'ok')), branch('sys_yes', 'Да', null))),
            untilDay('sys_wait', 'row.sty_from')),
          branch('sys_far_no', 'Нет', null)),
        condition('sys_today', 'Заезд сегодня?', branch('sys_go', 'Да', all(when('row.sty_status', 'eq', 'sure'), when('row.sty_from', 'lte', { ref: 'today' })), set('sys_due', { sty_status: val('due') })), branch('sys_moved', 'Нет', null)),
      ],
    }),
  }, bases),
  stay_in: process({
    group: null, name: 'Заезд', about: 'Ресепшен встречает гостей и берёт остаток. Жильё ещё не убрано? Об этом сразу узнаёт тот, кто убирает.', icon: 'key', kind: 'visits',
    def: def({
      start: { kind: 'row', baseId: STAYS, on: 'change', filter: all(when('sty_status', 'eq', 'due')) }, title: 'Заезд: {{row.sty_name}}',
      steps: [
        condition('syi_ready', 'Жильё убрано?', branch('syi_dirty', 'Нет', all(when('row.sty_place.rmm_clean', 'eq', 'dirty')), notify('syi_rush', role('cleaner'), 'Сегодня заезд, а ещё не убрано: {{row.sty_place}}')), branch('syi_clean', 'Да', null)),
        owes('syi', 'row.sty_left'), task('syi_meet', desk, 'заселяет: {{row.sty_name}}, выезд {{row.sty_until}}. Осталось заплатить {{data.syi_left}}. {{row.sty_note}}', hours(24), [
          field('syi_said', 'Чем закончилось', 'list', { ...must, options: [choice('in', 'Заехали', 'green'), choice('missed', 'Не приехали', 'red'), choice('cancel', 'Отменили', 'slate')], hint: 'Переносят? Поменяйте дни в карточке и поставьте статус «Подтверждена»' }), ...settleForm('syi', 'row.sty_left', { only: when('syi_said', 'eq', 'in') }),
        ], { late: 'lead' }),
        condition('syi_what', 'Гости заехали?',
          branch('syi_yes', 'Да', all(when('data.syi_said', 'eq', 'in')), set('syi_row', { sty_status: val('in') }), ...settle('syi', payFrom(D, 'syi_row'))),
          branch('syi_no', 'Нет', null, condition('syi_still', 'Бронь ещё ждёт заезда?',
            branch('syi_miss', 'Не приехали', all(when('row.sty_status', 'eq', 'due'), when('data.syi_said', 'eq', 'missed')), set('syi_lost', { sty_status: val('missed') })), branch('syi_off', 'Отменили', all(when('row.sty_status', 'eq', 'due')), set('syi_drop', { sty_status: val('cancel') })), branch('syi_moved', 'Перенесли', null)))),
      ],
    }),
  }, bases),
  stay_out: process({
    group: 'visits', gain: 'Остаток и услуги не забудут взять, а уборка начнётся в ту же минуту.',
    name: 'Выезд и расчёт', about: 'Утром в день выезда ресепшен получает задачу: взять остаток, принять ключ. Гости остаются? Система проверит, свободны ли дни дальше. Выехали: жильё уходит в уборку.', icon: 'arrow-left-right', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: STAYS, field: 'sty_until', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', missed: true, filter: all(when('sty_status', 'eq', 'in')) }, title: 'Выезд: {{row.sty_name}}, {{row.sty_until}}',
      steps: [
        owes('syo', 'row.sty_left'), task('syo_ask', desk, 'провожает гостей: {{row.sty_name}}. Осталось заплатить {{data.syo_left}}. {{data.syo_note}}', hours(8), [
          field('syo_said', 'Чем закончилось', 'list', { ...must, options: [choice('out', 'Выехали', 'green'), choice('more', 'Остаются ещё', 'blue')] }), field('syo_day', 'До какого дня', 'date', onlyFor('syo_said', 'more')), ...settleForm('syo', 'row.sty_left', { only: when('syo_said', 'eq', 'out'), always: true, hint: 'Вместе с завтраком, баней, поздним выездом' }),
        ], { late: 'lead' }),
        condition('syo_what', 'Гости выехали?', branch('syo_more', 'Нет', all(when('data.syo_said', 'eq', 'more')), ...longer('syo', D, 'syo_left_step'), end('syo_stay', 'Гости остались', 'ok')), branch('syo_out', 'Да', null)),
        set('syo_row', { sty_status: val('out'), sty_until: { expr: 'если(дней({row.sty_until}; сегодня()) < 0; если(дней({row.sty_from}; сегодня()) > 0; сегодня(); {row.sty_until}); {row.sty_until})' } }), ...settle('syo', payFrom(D, 'syo_row')),
        record('syo_dirty', 'update', ROOMS, 'ref:row.sty_place', { rmm_clean: val('dirty') }), wasHere('syo_seen', 'row.sty_client'),
      ],
    }),
  }, bases),
  stay_clean: process({
    group: 'quality', gain: 'В неубранное жильё никого не заселят, а поломку найдёт свой человек, а не гость.',
    name: 'Уборка жилья', about: 'Гости выехали: тому, кто убирает, приходит задача, без имён и денег. Нашли поломку: ресепшен решает, закрыть ли жильё, и видит, есть ли на него брони. Починили: расход записан, жильё снова сдаётся.', icon: 'list-checks', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: ROOMS, on: 'change', filter: all(when('rmm_clean', 'eq', 'dirty')) }, title: 'Уборка: {{row.rmm_name}}',
      steps: [
        {
          ...task('syc_do', role('cleaner'), 'убирает: {{row.rmm_name}}', hours(4), [
            field('syc_said', 'Чем закончилось', 'list', { ...must, options: [choice('ok', 'Убрано, всё в порядке', 'green'), choice('broken', 'Убрано, но есть поломка', 'gold')] }), field('syc_broken', 'Что сломалось', 'long', onlyFor('syc_said', 'broken')), field('syc_photo', 'Фото', 'file'), field('syc_lost', 'Забытые вещи', 'text', { hint: 'Пусто, если их нет' }),
          ], { late: 'lead' }),
          guide: { show: true, blocks: [], checks: ['Бельё и полотенца чистые', 'Ванная и кухня вымыты', 'Мусор вынесен', 'Свет, вода и техника работают', 'Забытых вещей нет'], must: false, rev: 1 },
        } as Step,
        record('syc_clean', 'update', ROOMS, 'source', { rmm_clean: val('clean') }),
        condition('syc_find', 'Гости что-то забыли?', branch('syc_find_yes', 'Да', all(when('data.syc_lost', 'filled')), notify('syc_tell', desk, 'Гости забыли вещи: {{row.rmm_name}}, {{data.syc_lost}}')), branch('syc_find_no', 'Нет', null)),
        condition('syc_what', 'Есть поломка?',
          branch('syc_yes', 'Да', all(when('data.syc_said', 'eq', 'broken')),
            record('syc_note', 'update', ROOMS, 'source', { rmm_broken: ref('data.syc_broken') }), howMany('syc_ahead', 'Броней впереди', STAYS, all(when('sty_place', 'eq', { ref: 'step.syc_note.rowId' }), when('sty_status', 'in', ['new', 'hold', 'sure', 'due']))),
            task('syc_decide', desk, 'решает, что с поломкой: {{row.rmm_name}}. {{data.syc_broken}}. Броней впереди: {{data.syc_ahead}}', hours(4), [field('syc_plan', 'Жить можно?', 'list', { ...must, options: [choice('live', 'Да, починим позже', 'green'), choice('close', 'Нет, закрыть до ремонта', 'red')] })], { late: 'lead' }),
            condition('syc_shut', 'Закрыть до ремонта?', branch('syc_shut_yes', 'Да', all(when('data.syc_plan', 'eq', 'close')), record('syc_close', 'update', ROOMS, 'source', { rmm_on: val('fix') })), branch('syc_shut_no', 'Нет', null)),
            task('syc_fix', desk, 'отмечает, что починили: {{row.rmm_name}}. {{data.syc_broken}}', { n: 3, unit: 'day' }, [field('syc_cost', 'Сколько потратили', 'money', { hint: 'Пусто, если ничего' })], { late: 'lead' }),
            record('syc_open', 'update', ROOMS, 'source', { rmm_broken: CLEAR, rmm_on: val('on') }),
            condition('syc_paid', 'Были расходы?', branch('syc_paid_yes', 'Да', all(when('data.syc_cost', 'gt', 0)), money('syc_out', 'expense', 'categories.materials', ACCOUNT, ref('data.syc_cost'), 'Ремонт: {{row.rmm_name}}')), branch('syc_paid_no', 'Нет', null))),
          branch('syc_no', 'Нет', null)),
      ],
    }),
  }, bases),
  stay_cancel: process({
    group: null, name: 'Отмена брони жилья', about: 'Отменили или не приехали: дни снова свободны, неоплаченную предоплату больше не ждут. Гость уже заплатил? Ресепшен решает, вернуть ли деньги.', icon: 'circle-x', kind: 'visits',
    def: freeFlow('syx', D, { title: 'Отмена: {{row.sty_name}}, {{row.sty_from}}', ask: 'решает, вернуть ли деньги гостю: {{row.sty_name}}, заплатили {{row.sty_paid}}', back: 'Возврат: {{row.sty_name}}', statuses: ['missed'] }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const list = (id: string, title: string, baseId: string, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter });
const COLUMNS = ['sty_name', 'sty_from', 'sty_until', 'sty_guests', 'sty_left', 'sty_status'];
const month = (id: string, title: string, measure: ReturnType<typeof amount>) => show(id, 'third', title, report('base', STAYS, { view: 'number', compare: 'prev', period: period('month', 'sty_from'), filter: only(is('sty_status', 'in', ['in', 'out'])), measures: [measure] }));

export const stay: Builtin = {
  id: 'stay', icon: 'house', name: 'Посуточная аренда и гостевой дом',
  about: 'Все брони в одном календаре, и двоих на одни дни система не поставит. Гость бронирует сам, вносит предоплату и накануне получает адрес. После выезда уборка начинается сама, а поломку видно до приезда следующего гостя.',
  group: 'realty', words: 'гостиница отель хостел мини-отель апартаменты посуточно квартира на сутки база отдыха глэмпинг домик коттедж турбаза баня беседка бронирование номеров заселение airbnb booking',
  fits: ['Квартиры посуточно', 'Гостевой дом и мини-отель', 'База отдыха и глэмпинг', 'Хостел', 'Дом, баня или беседка на день'],
  lacks: 'Обмена занятостью с площадками бронирования нет: брони оттуда вносите руками. Цена за сутки одна, сезонных цен нет, сумму поправите сами. На странице брони гость видит цену и описание, но не фото. Документы гостей и регистрацию по правилам своей страны система не ведёт.',
  later: ['telegram', 'site', 'mail'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid'), ...seen(['owner', 'desk'], 'debts'),
        { name: 'Загрузка жилья', about: 'Сколько суток занято в каждом месте в этом месяце и на какую сумму', roles: ['owner'], config: report('base', STAYS, { view: 'table', compare: 'prev', period: period('month', 'sty_from'), filter: only(is('sty_status', 'in', ['in', 'out'])), groups: [by('sty_place')], limit: 50, measures: [calc('nights', 'Суток', 'sum', 'sty_nights'), amount('n', 'Броней'), calc('sum', 'На сумму', 'sum', 'sty_sum')] }) },
        { name: 'Откуда приходят брони жилья', about: 'Сколько броней пришло напрямую, а сколько с площадок, за последние 90 дней', roles: ['owner'], config: report('base', STAYS, { view: 'shares', period: period('days90'), filter: only(is('sty_status', 'ne', 'cancel')), groups: [by('sty_source')], measures: [amount('n', 'Броней')] }) },
        { name: 'Чем закончились брони жилья', about: 'Сколько броней дошло до заезда, сколько отменили и сколько гостей не приехало, за последние 90 дней', roles: ['owner'], config: report('base', STAYS, { view: 'shares', period: period('days90'), groups: [by('sty_status')], measures: [amount('n', 'Броней')] }) },
      ],
      sections: [
        {
          name: 'Заезды и выезды', icon: 'house', roles: ['desk', 'owner'],
          blocks: [
            tasks, start('Начать', 'stay_desk'), list('due', 'Заезжают сегодня', STAYS, COLUMNS, only(is('sty_status', 'eq', 'due'))), list('leave', 'Выезжают сегодня', STAYS, COLUMNS, { match: 'all', items: [when('sty_status', 'eq', 'in'), when('sty_until', 'lte', { ref: 'today' })] }),
            { id: 'days', kind: 'base', width: 'full', title: 'Брони по дням', baseId: STAYS, view: 'calendar', calendar: 'plan', processId: 'processes.stay_desk', field: 'sty_from', columns: ['sty_name', 'sty_until', 'sty_status'], filter: only(is('sty_status', 'in', live)) },
            list('rooms', 'Жильё⟨посуточно⟩', ROOMS, ['rmm_name', 'rmm_guests', 'rmm_price', 'rmm_on', 'rmm_clean', 'rmm_broken']), owe,
          ],
        },
        { name: 'Что убрать', icon: 'list-checks', roles: ['cleaner'], blocks: [tasks, list('dirty', 'Нужно убрать', ROOMS, ['rmm_name', 'rmm_how'], only(is('rmm_clean', 'eq', 'dirty')))] },
        {
          name: 'Жильё в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Жильё.** Впишите в базу «Жильё» каждую квартиру, номер или домик: цену за сутки и как попасть. Пока их нет, бронировать нечего.\n- **Брони, которые уже есть.** Внесите их кнопкой «Новая бронь жилья»: тогда занятые дни никому не достанутся.\n- **Люди.** На странице «Сотрудники» дайте роли «Ресепшен» и «Уборка». Делаете всё сами? Возьмите обе себе.\n- **Ссылка для гостей.** Откройте процесс «Забронировать жильё по ссылке», шаг «Старт», и поставьте ссылку в соцсети и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('nights', 'Занято суток за месяц', calc('n', 'Суток', 'sum', 'sty_nights')), month('mean', 'Средняя бронь', calc('n', 'В среднем', 'avg', 'sty_sum')),
            show('busy', 'half', 'Загрузка за месяц', report('base', STAYS, { view: 'table', period: period('month', 'sty_from'), filter: only(is('sty_status', 'in', ['in', 'out'])), groups: [by('sty_place')], limit: 20, measures: [calc('nights', 'Суток', 'sum', 'sty_nights')] })), show('debts', 'half', 'Кто должен', REPORTS.debts.config),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, inbox: INBOX, processes: flows(), categories: { ...CORE.categories, ...categories('service', 'refunds', 'materials') }, kinds: kinds('visits', 'jobs', 'payments'),
      roles: { desk: { ...ROLES.desk, about: 'Бронирует, встречает и провожает гостей, берёт оплату' }, cleaner: { name: 'Уборка', color: 'teal', about: 'Убирает после гостей и сообщает о поломках. Имён и денег не видит', hireable: true }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Кто у вас останавливался и как с ним связаться'), rooms: { ...base('Жильё⟨посуточно⟩', 'house', 'Квартиры, номера и домики: цена, убрано ли и можно ли сдавать', rooms), views: board('rmm_clean') },
        stays: { ...base('Брони', 'calendar', 'Кто, где и на какие дни остановится', stays), views: { ...calendar('sty_from', 'plan'), ...board('sty_status') } }, payments: paymentBase(bases.payments),
      },
      rights: {
        desk: { ...v.rights('desk'), inbox: 'all', bases: { clients: work, rooms: work, stays: work, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { visits: run('all'), jobs: run('all'), payments: { ...run('all'), start: false } } },
        cleaner: { ...v.rights('cleaner'), bases: { rooms: { ...look, edit: 'all', hidden: ['rmm_price'], readonly: except(rooms, 'rmm_clean', 'rmm_broken', 'rmm_photo', 'rmm_price') } }, processes: { stay_clean: { ...run('own'), start: false } } },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: BOSS, bases: { clients: keep, rooms: keep, stays: keep, payments: keep, staff: work }, kinds: { visits: lead, jobs: lead, payments: lead } },
      },
    };
  },
};
