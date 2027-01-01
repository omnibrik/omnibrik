// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Сервисный центр: принять, осмотреть, согласовать цену, починить, отдать и напомнить тем, кто не забирает. Выделен из «Мастерской и проката»,
// поэтому база «Ремонты» и её прежние поля стоят по тем же адресам: у кого «Мастерская» уже есть, вторых «Ремонтов» не появится.
import type { FieldDef } from '@crm/shared/fields';
import type { FormField, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { accepted, advance, fixFields, fixFlow, intake, paidFor, partFields, partFlow, type Intake } from '../recipes/fixing.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { onlyFor, REFUSED, toPay } from '../recipes/orders.ts';
import { calling, callMe, newOne, whoIs } from '../recipes/pipeline.ts';
import { board, tell, withClient } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, payments, REPORTS, ROLES, roles, seen } from './common.ts';
import { BOSS, except, income, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const REPAIRS = 'bases.ws_repairs';
const PARTS = 'bases.fix_parts';
/** Вещь у нас, а клиент ещё не получил её обратно. */
const inside = ['new', 'ask', 'part', 'work', 'ready'];
const repairs: FieldDef[] = [
  field('wr_name', 'Ремонт', 'text', { ...must, hint: 'Номер и устройство' }), field('wr_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('wr_device', 'Что чиним', 'text', { hint: 'Вид, марка, модель' }), field('wr_serial', 'Серийный номер', 'text'),
  field('wr_broken', 'Что сломалось', 'long'), field('wr_looks', 'Внешний вид и что сдали вместе', 'long', { hint: 'Царапины, чехол, зарядка' }), field('wr_code', 'Код для включения', 'secret', { hint: 'Мастер открывает его кнопкой, и это видно в журнале. Когда вещь отдали, код стирается' }),
  field('wr_status', 'Статус', 'list', {
    initial: { value: 'wait' }, options: [
      choice('wait', 'Ждём, когда принесут', 'slate'), choice('new', 'Принят', 'violet'), choice('ask', 'Ждёт согласия', 'gold'), choice('part', 'Ждём запчасть', 'orange'), choice('work', 'В работе', 'blue'), choice('ready', 'Готов', 'green'), choice('out', 'Выдан', 'teal'),
      choice('refused', 'Клиент отказался', 'red'),
    ],
  }),
  ...fixFields('wr', { base: REPAIRS, until: 'date', sum: field('wr_price', 'Цена', 'money', { hint: 'Работа и запчасти вместе. Ставит процесс' }) }),
  field('wr_ready', 'Готов с', 'date'), field('wr_warranty', 'Гарантия до', 'date'), field('wr_again', 'По гарантии к ремонту', 'link', { linkBaseId: REPAIRS, hint: 'Если вещь вернулась' }), field('wr_why', 'Почему отказ', 'list', { options: REFUSED }),
  field('wr_cost', 'Закупка запчастей', 'rollup', { linkBaseId: PARTS, via: 'fpt_order', op: 'sum', of: 'fpt_cost', where: all(when('fpt_status', 'eq', 'here')) }),
];
const parts = partFields('fpt', { base: REPAIRS, name: 'К какому ремонту' });
const bases: Record<string, FieldDef[]> = { clients: clients(client.from, client.agree, client.last), ws_repairs: repairs, fix_parts: parts, payments: payments(paidFor('wr', REPAIRS, 'За какой ремонт')) };

const desk = role('receiver');
const FIX: Intake = { base: REPAIRS, key: 'wr', sum: 'wr_price', until: 'date' };
const thing = (id: string): FormField[] => [field(`${id}_device`, 'Что принесли', 'text', { ...must, hint: 'Вид, марка, модель' }), field(`${id}_broken`, 'Что сломалось', 'long', must)];
const looked = (id: string): FormField[] => [
  field(`${id}_serial`, 'Серийный номер', 'text'), field(`${id}_looks`, 'Внешний вид и что сдали вместе', 'long', { hint: 'Царапины, чехол, зарядка' }), field(`${id}_photo`, 'Фото', 'file', { hint: 'Пригодится, если потом возникнет спор о царапине' }), field(`${id}_code`, 'Код для включения', 'secret', { hint: 'Если без него не проверить' }),
];
const noted = (id: string) => ({ wr_serial: ref(`data.${id}_serial`), wr_looks: ref(`data.${id}_looks`), wr_photo: ref(`data.${id}_photo`), wr_code: ref(`data.${id}_code`) });
const numbered = (device: string) => ({ expr: `текст("№ "; {req.no}; ", "; {${device}})` });
const card = (id: string, more: Parameters<typeof record>[4] = {}): Step => record(`${id}_card`, 'create', REPAIRS, 'source', { wr_name: numbered(`data.${id}_device`), wr_device: ref(`data.${id}_device`), wr_broken: ref(`data.${id}_broken`), wr_status: val('wait'), ...more });
const found = (id: string, byMail = false): Step[] => withClient(`${id}n`, { ...newOne(id), byMail }, (who, n) => [record(`${id}_who${n}`, 'update', REPAIRS, `step:${id}_card`, { wr_client: ref(who) })]);
const flows = () => ({
  fix_take: process({
    group: null, name: 'Принять в ремонт', about: 'Устройство, внешний вид, фото и как договорились о цене: спорить потом не о чем. Постоянный клиент второй раз не заводится.', icon: 'smartphone', kind: 'jobs',
    def: def({
      title: 'Приём: {{data.fxt_device}}', form: [...whoIs('fxt'), ...thing('fxt'), ...intake('fxt', FIX, looked('fxt'))],
      steps: [
        card('fxt', { wr_client: ref('data.fxt_client') }), condition('fxt_who', 'Клиент уже выбран?', branch('fxt_who_yes', 'Да', all(when('data.fxt_client', 'filled'))), branch('fxt_who_no', 'Нет', null, ...found('fxt', true))),
        ...accepted('fxt', FIX, 'step:fxt_card', noted('fxt')),
      ],
    }),
  }, bases),
  fix_link: process({
    group: 'sales', gain: 'Кто спросил цену на сайте или в соцсети, тому перезвонят за час, а не когда вспомнят.',
    name: 'Спросить о ремонте по ссылке', about: 'Клиент пишет, что сломалось. Приёмщик звонит, называет примерную цену и день. Принёс: техника принята, и ремонт начинается.', icon: 'smartphone', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Вопрос о ремонте: {{data.fxk_device}}', form: [...callMe('fxk'), ...thing('fxk').map((f) => (f.id === 'fxk_device' ? { ...f, name: 'Что нужно починить' } : f)), field('fxk_shot', 'Фото', 'file')],
      steps: [
        card('fxk'), ...found('fxk'),
        ...calling('fxk', {
          base: REPAIRS, card: 'step:fxk_card', who: desk, action: 'отвечает о ремонте: {{data.fxk_device}}, {{data.fxk_broken}}, {{data.fxk_name}}, {{data.fxk_phone}}',
          talk: { label: 'Принесут', form: [field('fxk_day', 'Когда принесут', 'date', must)], set: { wr_until: ref('data.fxk_day') } }, lost: { options: REFUSED, silent: 'quiet', set: (why) => ({ wr_status: val('refused'), wr_why: why }) },
        }),
        { ...task('fxk_come', desk, 'принимает в ремонт: {{data.fxk_device}}, {{data.fxk_name}}', workdays(1), [
          field('fxk_came', 'Принесли?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('later', 'Позже', 'gold'), choice('no', 'Не принесут', 'red')] }), field('fxk_moved', 'Когда принесут', 'date', onlyFor('fxk_came', 'later')),
          ...intake('fxi', FIX, looked('fxi'), { said: 'fxk_came', is: 'yes' }),
        ]), due: { ref: 'data.fxk_day' } } as Step,
        condition('fxk_there', 'Принесли?',
          branch('fxk_wait', 'Позже', all(when('data.fxk_came', 'eq', 'later')), { id: 'fxk_move', kind: 'calc', field: field('fxk_day', 'Когда принесут', 'date'), expr: '{data.fxk_moved}' }, back('fxk_retry_in', 'fxk_come')),
          branch('fxk_gone', 'Не принесут', all(when('data.fxk_came', 'eq', 'no')), record('fxk_off', 'update', REPAIRS, 'step:fxk_card', { wr_status: val('refused'), wr_why: val('later') }), end('fxk_over', 'Не принесли')),
          branch('fxk_took', 'Да', null, ...accepted('fxi', FIX, 'step:fxk_card', noted('fxi')))),
      ],
    }),
  }, bases),
  fix_order: process({
    group: 'quality', gain: 'Без согласия на цену мастер не начнёт, а клиент узнаёт о готовности сам, без лишних звонков.',
    name: 'Ремонт: от осмотра до выдачи', about: 'Мастер смотрит, приёмщик называет цену, клиент отвечает по ссылке или по телефону. Нет запчасти: её заказывают, а мастер ждёт. Готово: клиенту пишут, вещь отдают, оплата записана, гарантия и процент мастеру посчитаны.', icon: 'wrench', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: REPAIRS, on: 'change', filter: all(when('wr_status', 'eq', 'new'), when('wr_how', 'filled')) }, title: 'Ремонт {{row.wr_name}}',
      steps: fixFlow('fxo', {
        ...FIX, desk, client: 'row.wr_client', name: 'row.wr_name',
        see: 'осматривает: {{row.wr_name}}. {{row.wr_broken}}', price: 'считает цену ремонта: {{row.wr_name}}. {{row.wr_todo}}. {{data.fxo_note}}',
        work: 'чинит: {{row.wr_name}}. {{row.wr_broken}}. {{row.wr_todo}}', call: 'звонит клиенту, что ремонт готов: {{row.wr_name}}', hand: 'проверяет при клиенте, берёт оплату и отдаёт: {{row.wr_name}}. {{data.fxo_word}} {{data.fxo_topay}} {{data.fxo_note}}',
        refund: 'возвращает без ремонта: {{row.wr_name}}. Клиент отказался', stop: 'Клиент отказался от дополнительной работы: {{row.wr_name}}. Делаем то, о чём договорились',
        off: { statuses: ['refused'], news: 'Не чиним, клиент передумал: {{row.wr_name}}', ask: 'решает, вернуть ли предоплату за ремонт: {{row.wr_name}}, заплатили {{data.fxod_paid}}', back: 'Возврат: {{row.wr_name}}' },
        offer: {
          text: 'Здравствуйте! Осмотрели: {{row.wr_name}}. Нужно сделать: {{row.wr_todo}}. Цена {{data.fxo_cost}}, готово будет {{data.fxo_until}}. Согласны? Ответьте на это сообщение: без вашего согласия не начнём.',
          page: 'Ремонт {{row.wr_name}}. Нужно сделать: {{row.wr_todo}}. Цена вместе с запчастями {{data.fxo_cost}}, готово будет {{data.fxo_until}}', ask: 'узнаёт, согласен ли клиент на {{data.fxo_cost}}: {{row.wr_name}}. Позвоните или отправьте ему ссылку из заявки',
          news: 'Клиент ответил о цене: {{row.wr_name}}', alone: 'Клиенту написать некуда. Позвоните или отправьте ему ссылку из заявки: {{row.wr_name}}',
        },
        ready: 'Здравствуйте! Ремонт готов: {{row.wr_name}}. Можно забирать. {{data.fxo_word}} {{data.fxo_topay}}', part: { process: 'processes.fix_part', order: 'fxp_for', what: 'fxp_what' },
        out: {
          form: [field('fxo_warranty', 'Гарантия до', 'date', { hint: 'Пусто: без гарантии' })], set: { wr_warranty: ref('data.fxo_warranty'), wr_code: CLEAR },
          steps: [condition('fxo_who', 'Клиент указан?', branch('fxo_who_yes', 'Да', all(when('row.wr_client', 'filled')), record('fxo_last', 'update', CLIENTS, 'ref:row.wr_client', { cl_last: ref('today') })), branch('fxo_who_no', 'Нет', null))],
        },
        no: { form: [], steps: [], set: { wr_code: CLEAR } }, later: [],
      }),
    }),
  }, bases),
  fix_advance: process({
    group: null, name: 'Взять предоплату за ремонт', about: 'Дорогую запчасть не покупают на свои: предоплата сразу в доходе, а при выдаче система предложит взять только остаток.', icon: 'wallet', kind: 'jobs',
    def: advance('fxa', { base: REPAIRS, key: 'wr', sum: 'wr_price', label: 'К какому ремонту', open: ['new', 'ask', 'part', 'work', 'ready'], client: 'wr_client', title: 'Предоплата: {{data.fxa_for}}, {{data.fxa_sum}}' }),
  }, bases),
  fix_part: process({
    group: 'stock', gain: 'Ремонт не стоит из-за детали, о которой забыли, а клиент знает новый срок.',
    name: 'Нужна запчасть для ремонта', about: 'Приёмщик заказывает и вписывает день. Приехала: мастер узнаёт, что можно продолжать. Срок сдвинулся: клиента предупредят. Закупка попадает в расходы.', icon: 'package', kind: 'supply',
    def: partFlow('fxp', {
      base: PARTS, key: 'fpt', order: { base: REPAIRS, key: 'wr', label: 'К какому ремонту', client: 'data.fxp_for.wr_client', until: 'date' }, desk, title: 'Запчасть: {{data.fxp_what}}, {{data.fxp_for}}',
      buy: 'заказывает запчасть для ремонта: {{data.fxp_what}}, {{data.fxp_for}}', take: 'принимает запчасть для ремонта: {{data.fxp_what}}, {{data.fxp_for}}', text: 'Здравствуйте! Ждём запчасть для вашего ремонта {{data.fxp_for}}. Новый срок: {{data.fxp_new}}. Сообщим, когда всё будет готово.',
      call: 'предупреждает клиента о новом сроке ремонта: {{data.fxp_for}}, {{data.fxp_new}}', news: 'Запчасть на месте, можно продолжать ремонт: {{data.fxp_for}}', lost: 'Запчасти для ремонта не будет: {{data.fxp_what}}, {{data.fxp_for}}. Решите с приёмщиком, что делать', comment: 'Запчасть: {{data.fxp_what}}, {{data.fxp_for}}',
    }),
  }, bases),
  fix_late: process({
    group: 'quality', gain: 'О задержке клиент узнаёт от вас, а не после своего звонка.',
    name: 'Ремонт задерживается', about: 'Обещанный день пришёл, а ремонт не готов: приёмщик узнаёт у мастера новый срок и предупреждает клиента.', icon: 'clock', kind: 'jobs',
    def: def({
      start: { kind: 'date', baseId: REPAIRS, field: 'wr_until', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', filter: all(when('wr_status', 'in', ['new', 'ask', 'part', 'work'])) }, title: 'Срок ремонта: {{row.wr_name}}',
      steps: [
        task('fxl_ask', desk, 'узнаёт у мастера, будет ли готово сегодня, и предупреждает клиента: {{row.wr_name}}', { n: 4, unit: 'hour', work: true }, [
          field('fxl_said', 'Когда будет готово', 'list', { ...must, options: [choice('today', 'Сегодня', 'green'), choice('later', 'Позже, клиента предупредили', 'gold')] }), field('fxl_day', 'Новый срок', 'date', onlyFor('fxl_said', 'later')),
        ], { late: 'lead' }),
        condition('fxl_what', 'Срок сдвинулся?', branch('fxl_yes', 'Да', all(when('data.fxl_said', 'eq', 'later')), record('fxl_move', 'update', REPAIRS, 'source', { wr_until: ref('data.fxl_day') })), branch('fxl_no', 'Нет', null)),
      ],
    }),
  }, bases),
  fix_wait: process({
    group: 'clients', gain: 'Готовая техника не лежит неделями: о ней напомнят, пока её не заберут.',
    name: 'Не забирают из ремонта', about: 'Через несколько дней после готовности клиенту пишут или звонят. Прошло ещё десять дней: что делать дальше, решает управляющий.', icon: 'bell', kind: 'clients',
    asks: { days: { name: 'Через сколько дней после готовности напомнить', at: 'start.shift.n', min: 1, max: 90 } },
    def: def({
      start: { kind: 'date', baseId: REPAIRS, field: 'wr_ready', shift: { n: 3, unit: 'day', dir: 'after' }, time: '11:00', missed: true, filter: all(when('wr_status', 'eq', 'ready')) }, title: 'Не забирают: {{row.wr_name}}',
      steps: [
        ...toPay('fxw', 'row.wr_left'), tell('fxw_say', 'row.wr_client', 'Здравствуйте! Ваш ремонт готов и ждёт вас: {{row.wr_name}}. Когда вам удобно забрать? {{data.fxw_word}} {{data.fxw_topay}}', task('fxw_call', desk, 'звонит: готово, но не забирают: {{row.wr_name}}, готов с {{row.wr_ready}}', workdays(1), [field('fxw_note', 'Что ответил клиент', 'text')])),
        {
          id: 'fxw_wait', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('wr_status', 'ne', 'ready')), within: { n: 10, unit: 'day' },
          branches: [branch('fxw_gone', 'Забрали', null), branch('fxw_still', 'Не забрали', null, task('fxw_boss', role('owner'), 'решает, что делать: не забирают {{row.wr_name}}, готов с {{row.wr_ready}}', workdays(3), [field('fxw_plan', 'Что решили', 'long', must)]))],
        },
      ],
    }),
  }, bases),
  fix_back: process({
    group: 'support', gain: 'Видно, что переделывали бесплатно, кто чинил в первый раз и сколько таких случаев.',
    name: 'Вернулось по гарантии', about: 'Выберите прежний ремонт: клиент, устройство и мастер уже известны. Гарантия действует: чинит тот же мастер, без оплаты, и управляющий об этом знает. Не действует: обычный ремонт с ценой.', icon: 'shield', kind: 'support',
    def: def({
      title: 'Вернулось: {{data.fxb_was}}',
      form: [
        field('fxb_was', 'Какой ремонт', 'link', { ...must, linkBaseId: REPAIRS, where: all(when('wr_status', 'eq', 'out')) }), field('fxb_broken', 'Что случилось', 'long', must), field('fxb_photo', 'Фото', 'file'),
        field('fxb_free', 'Гарантия действует?', 'list', { ...must, options: [choice('yes', 'Да, чиним бесплатно', 'green'), choice('no', 'Нет, случай не гарантийный', 'red')], hint: 'Срок стоит в карточке прежнего ремонта' }), field('fxb_until', 'Когда обещаете отдать', 'date'),
      ],
      steps: [
        record('fxb_card', 'create', REPAIRS, 'source', {
          wr_name: numbered('data.fxb_was.wr_device'), wr_client: ref('data.fxb_was.wr_client'), wr_device: ref('data.fxb_was.wr_device'), wr_serial: ref('data.fxb_was.wr_serial'), wr_broken: ref('data.fxb_broken'), wr_photo: ref('data.fxb_photo'), wr_again: ref('data.fxb_was'),
          wr_master: ref('data.fxb_was.wr_master'), wr_until: ref('data.fxb_until'), wr_status: val('wait'),
        }),
        condition('fxb_what', 'Гарантия действует?',
          branch('fxb_yes', 'Да', all(when('data.fxb_free', 'eq', 'yes')), record('fxb_zero', 'update', REPAIRS, 'step:fxb_card', { wr_how: val('known'), wr_work: val(0), wr_price: val(0), wr_status: val('new') }), notify('fxb_tell', role('owner'), 'Переделываем бесплатно: {{data.fxb_was}}. {{data.fxb_broken}}. Чинил: {{data.fxb_was.wr_master}}')),
          branch('fxb_no', 'Нет', null, record('fxb_paid', 'update', REPAIRS, 'step:fxb_card', { wr_how: val('look'), wr_status: val('new') }))),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'receiver' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const list = (id: string, title: string, baseId: string, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter });
const now = (title: string): Block => ({ id: 'board', kind: 'base', width: 'full', title, baseId: REPAIRS, view: 'board', field: 'wr_status', columns: ['wr_name', 'wr_broken', 'wr_master', 'wr_until', 'wr_price'], filter: only(is('wr_status', 'in', inside)) });
const waited = list('parts', 'Запчасти: что заказать и что ждём', PARTS, ['fpt_name', 'fpt_order', 'fpt_status', 'fpt_until', 'fpt_from'], only(is('fpt_status', 'in', ['need', 'way'])));
const month = (id: string, title: string, more: object) => show(id, 'third', title, report('base', REPAIRS, { view: 'number', compare: 'prev', period: period('month', 'wr_ready'), filter: only(is('wr_status', 'eq', 'out')), measures: [amount('n', 'Ремонтов')], ...more }));

export const serviceCenter: Builtin = {
  id: 'service_center', icon: 'smartphone', name: 'Сервисный центр: ремонт телефонов и техники',
  about: 'Каждое устройство принято с фото и номером, цена согласована до работы, а о готовности клиент узнаёт сам. Видно, что ждёт запчасть, что не забирают и что вернулось по гарантии. Процент мастеру посчитается сам, если вы его назначите.',
  group: 'craft', words: 'сервис мастерская починка починить смартфон айфон планшет ноутбук компьютер принтер приставка телевизор экран аккумулятор стиральная холодильник кофемашина часовщик ювелир сапожник',
  fits: ['Ремонт телефонов и ноутбуков', 'Ремонт бытовой техники в мастерской', 'Ремонт часов и украшений', 'Ремонт обуви и сумок', 'Ремонт инструмента', 'Ремонт велосипедов и самокатов'],
  lacks: 'Остатков запчастей здесь нет: для них есть шаблон «Склад». Квитанцию и акт по правилам своей страны вы добавляете сами, чеков нет. О вещи, которую не забирают, система напоминает, но сама её не списывает.',
  later: ['telegram', 'mail', 'site'], was: ['bases.ws_clients', 'roles.ws_master', 'roles.ws_desk'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'from'), ...seen(['owner', 'receiver'], 'debts'),
        { name: 'Ремонты по мастерам', about: 'Сколько вещей починил каждый в этом месяце и на какую сумму, без запчастей', roles: ['owner'], config: report('base', REPAIRS, { view: 'rating', compare: 'prev', period: period('month', 'wr_ready'), filter: only(is('wr_status', 'eq', 'out')), groups: [by('wr_master')], measures: [calc('work', 'Работа', 'sum', 'wr_work'), amount('n', 'Ремонтов')] }) },
        { name: 'Возвраты по гарантии', about: 'Сколько ремонтов вернулось за последние 90 дней и у кого из мастеров', roles: ['owner'], config: report('base', REPAIRS, { view: 'table', period: period('days90'), filter: only(is('wr_again', 'filled')), groups: [by('wr_master')], measures: [amount('n', 'Вернулось', undefined, 'down')] }) },
        { name: 'Почему отказываются от починки', about: 'Что смутило клиентов, которые забрали вещь без ремонта или не принесли её, за последние 90 дней', roles: ['owner'], config: report('base', REPAIRS, { view: 'shares', period: period('days90'), filter: only(is('wr_status', 'eq', 'refused')), groups: [by('wr_why')], measures: [amount('n', 'Отказов')] }) },
      ],
      sections: [
        {
          name: 'Приёмка техники', icon: 'smartphone', roles: ['receiver', 'owner'],
          blocks: [
            tasks, start('Начать', 'fix_take', 'fix_part', 'fix_advance', 'fix_back'), now('Что сейчас в мастерской'), list('ready', 'Готово и ждёт клиента', REPAIRS, ['wr_name', 'wr_client', 'wr_ready', 'wr_price'], only(is('wr_status', 'eq', 'ready'))),
            list('asked', 'Обещали принести', REPAIRS, ['wr_name', 'wr_client', 'wr_broken', 'wr_until'], only(is('wr_status', 'eq', 'wait'))), waited, owe,
          ],
        },
        { name: 'Вещи в ремонте', icon: 'wrench', roles: ['master'], blocks: [tasks, start('Начать', 'fix_part'), now('Что в работе'), waited] },
        {
          name: 'Ремонт в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Люди.** На странице «Сотрудники» дайте роли «Приёмщик» и «Мастер». Сотрудников пока нет? Возьмите обе себе.\n- **Первый ремонт.** Нажмите «Принять в ремонт»: дальше каждому придёт своя задача.\n- **Процент мастеру.** Пока никому ничего не начисляется. Платите процент? «Мотивация», «Правила комиссий», правило «Процент мастеру с ремонта»: впишите процент и включите. Он считается от работы, без запчастей.\n- **Ссылка для клиентов.** Откройте процесс «Спросить о ремонте по ссылке», шаг «Старт», и поставьте ссылку в соцсети и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('out', 'Выдали за месяц', {}), month('mean', 'Средний ремонт', { measures: [calc('avg', 'В среднем', 'avg', 'wr_price')] }),
            show('shelf', 'half', 'Готово, но не забрали, на сумму', report('base', REPAIRS, { view: 'number', period: period('all'), filter: only(is('wr_status', 'eq', 'ready')), measures: [calc('sum', 'На сумму', 'sum', 'wr_price', undefined, 'down')] })), show('debts', 'half', 'Кто должен', REPORTS.debts.config),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, inbox: INBOX, processes: flows(), categories: { ...CORE.categories, ...categories('service', 'purchases', 'refunds') }, kinds: kinds('sales', 'jobs', 'supply', 'clients', 'support', 'payments'),
      roles: { ...roles('receiver', 'owner'), master: { ...ROLES.master, about: 'Осматривает, чинит и отмечает, что сделано. Телефонов клиентов не видит' } },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Чьи вещи вы чините'), ws_repairs: { ...base('Ремонты', 'wrench', 'Каждый ремонт от приёма до выдачи', repairs), views: board('wr_status') },
        fix_parts: base('Запчасти к ремонтам', 'package', 'Что заказать, что в пути и сколько стоило', parts), payments: paymentBase(bases.payments),
      },
      commissionRules: { fix_share: { name: 'Процент мастеру с ремонта', active: false, processes: ['processes.fix_order'], who: 'step', steps: ['fxo_fix'], how: 'percent', of: ['data.fxo_share'] } },
      rights: {
        receiver: {
          ...v.rights('receiver'), inbox: 'all', bases: { clients: work, ws_repairs: work, fix_parts: work, payments: { ...work, readonly: ['pm_booked'] } },
          kinds: { sales: run('all'), jobs: run('all'), supply: run('all'), support: run('all'), clients: run('all'), payments: { ...run('all'), start: false } },
        },
        // Телефонов и закупочных цен мастер не видит.
        master: {
          ...v.rights('master'), kinds: { jobs: { ...run('own'), start: false }, supply: run('own') },
          bases: { clients: nameOnly, ws_repairs: { ...own, create: false, hidden: ['wr_cost'], readonly: except(repairs, 'wr_did', 'wr_photo', 'wr_serial', 'wr_cost') }, fix_parts: { ...look, hidden: ['fpt_cost'] } },
        },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: [...BOSS, 'motivation'], bases: { clients: keep, ws_repairs: keep, fix_parts: keep, payments: keep, staff: work }, kinds: { sales: lead, jobs: lead, supply: lead, support: lead, clients: lead, payments: lead } },
      },
    };
  },
};
