// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Автосервис, шиномонтаж, автомойка: запись на пост, заказ-наряд, согласие на цену, запчасти, история машины и процент мастеру.
// Запись идёт к посту, а не к человеку. Мойке осмотр не нужен: «Цена уже известна», и машина сразу в работе.
import type { FieldDef } from '@crm/shared/fields';
import type { FormField, Operand, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot } from '@crm/shared/slots';
import { all, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { accepted, advance, fixFields, fixFlow, intake, paidFor, partFields, partFlow, workHours, type Intake } from '../recipes/fixing.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { onlyFor, REFUSED } from '../recipes/orders.ts';
import { callMe } from '../recipes/pipeline.ts';
import { board, calendar, tell, withClient } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, payments, REPORTS, ROLES, roles, seen, service, serviceBase, SERVICES, services } from './common.ts';
import { BOSS, except, income, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const CARS = 'bases.cars';
const BAYS = 'bases.bays';
const ORDERS = 'bases.car_orders';
const PARTS = 'bases.car_parts';
/** Машина ещё не отдана: на обслуживание её не зовут. */
const open = ['wait', 'new', 'ask', 'part', 'work', 'ready'];
const cars: FieldDef[] = [
  field('crs_name', 'Машина', 'text', { ...must, hint: 'Марка, модель и номер: так её видно в календаре' }), field('crs_plate', 'Госномер', 'text', { hint: 'Без пробелов: по нему машину узнают, когда она приедет снова' }), field('crs_owner', 'Владелец', 'link', { linkBaseId: CLIENTS }),
  field('crs_vin', 'VIN или номер кузова', 'text'), field('crs_miles', 'Пробег', 'number'),
  field('crs_plan', 'Что сделать в следующий раз', 'long', { hint: 'Сюда попадает и то, от чего клиент пока отказался' }), field('crs_next', 'Когда позвать', 'date', { hint: 'В этот день клиенту напишут или позвонят' }),
  field('crs_open', 'Заказов в работе', 'rollup', { linkBaseId: ORDERS, via: 'aor_car', op: 'count', where: all(when('aor_status', 'in', open)) }), field('crs_times', 'Сколько раз были', 'rollup', { linkBaseId: ORDERS, via: 'aor_car', op: 'count', where: all(when('aor_status', 'eq', 'out')) }),
  field('crs_spent', 'Заплатили всего', 'rollup', { linkBaseId: ORDERS, via: 'aor_car', op: 'sum', of: 'aor_sum', where: all(when('aor_status', 'eq', 'out')) }),
];
const bays: FieldDef[] = [field('bay_name', 'Пост', 'text', { ...must, hint: 'Подъёмник, яма, бокс мойки' }), field('bay_on', 'Работает', 'bool', { hint: 'Снимите, если пост сломан: записать на него будет нельзя' }), field('bay_note', 'Заметка', 'text')];
const orders: FieldDef[] = [
  field('aor_name', 'Заказ', 'text', must), field('aor_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('aor_car', 'Машина', 'link', { linkBaseId: CARS }), field('aor_service', 'Услуга', 'link', { linkBaseId: SERVICES, hint: 'От неё зависит, сколько времени занять' }),
  field('aor_bay', 'Пост', 'link', { linkBaseId: BAYS }),
  field('aor_at', 'Время заезда', 'datetime', { slot: { ...newSlot(), by: 'aor_bay', where: all(when('bay_on', 'eq', true)), service: 'aor_service', serviceMinutes: 'sv_minutes', serviceWho: ['aus_bay'], step: 30, hours: [{ days: [1, 2, 3, 4, 5, 6], from: '09:00', to: '19:00' }], notice: 1, ahead: 45, choose: false } }),
  field('aor_need', 'Что беспокоит', 'long'),
  field('aor_status', 'Статус', 'list', {
    initial: { value: 'wait' }, options: [
      choice('wait', 'Записан', 'slate'), choice('new', 'Машина здесь', 'violet'), choice('ask', 'Ждём согласия', 'gold'), choice('part', 'Ждём запчасть', 'orange'), choice('work', 'В работе', 'blue'), choice('ready', 'Готово', 'green'), choice('out', 'Отдали', 'teal'),
      choice('refused', 'Отказ', 'red'), choice('missed', 'Не приехал', 'brown'), choice('cancel', 'Отменён', 'slate'),
    ],
  }),
  ...fixFields('aor', { base: ORDERS, until: 'datetime', sum: field('aor_sum', 'Итого', 'money', { hint: 'Работа и запчасти вместе. Ставит процесс' }) }),
  field('aor_miles', 'Пробег при заезде', 'number'), field('aor_ready', 'Готово с', 'date'), field('aor_why', 'Почему отказ', 'list', { options: REFUSED }), field('aor_was', 'На какое время было', 'datetime', { hint: 'Ставит отмена: само время снова свободно' }),
  field('aor_cost', 'Закупка запчастей', 'rollup', { linkBaseId: PARTS, via: 'apt_order', op: 'sum', of: 'apt_cost', where: all(when('apt_status', 'eq', 'here')) }),
];
const parts = partFields('apt', { base: ORDERS, name: 'Заказ-наряд' });
const bases: Record<string, FieldDef[]> = {
  clients: clients(client.from, client.agree, client.last), cars, bays, car_orders: orders, car_parts: parts, payments: payments(paidFor('aor', ORDERS, 'За какую машину')),
  price_list: services(service.open, field('aus_bay', 'На каких постах', 'link', { linkBaseId: BAYS, hint: 'Пусто: подойдёт любой' })),
};

const desk = role('receiver');
/** Отмена отпускает время поста, а когда была запись, остаётся в карточке. */
const freed = { aor_was: ref('row.aor_at'), aor_at: CLEAR } as const;
const AUTO: Intake = { base: ORDERS, key: 'aor', sum: 'aor_sum', until: 'datetime' };
const looked = (id: string): FormField[] => [field(`${id}_miles`, 'Пробег', 'number'), field(`${id}_photo`, 'Фото кузова и салона', 'file', { hint: 'Пригодится, если потом возникнет спор о царапине' })];
const noted = (id: string) => ({ aor_miles: ref(`data.${id}_miles`), aor_photo: ref(`data.${id}_photo`) });
const plate = (id: string, need: Partial<FormField>): FormField[] => [field(`${id}_car`, 'Марка и модель', 'text', need), field(`${id}_plate`, 'Госномер', 'text', { ...need, hint: 'Без пробелов' })];
const slot = (id: string, need: Partial<FormField>): FormField => field(`${id}_at`, 'Когда приехать', 'datetime', { ...need, slot: { ...newSlot(), same: `${ORDERS}.aor_at`, by: `${id}_bay`, service: `${id}_service` } });
/** Карточка заказа. Клиента и машину в ней называет following: сначала их нужно найти. */
const card = (id: string, name: Operand, more: Record<string, Operand> = {}): Step =>
  record(`${id}_card`, 'create', ORDERS, 'source', { aor_name: name, ...more, aor_service: ref(`data.${id}_service`), aor_bay: ref(`data.${id}_bay`), aor_at: ref(`data.${id}_at`), aor_need: ref(`data.${id}_need`), aor_status: val('wait') });
/** Клиента узнают по телефону, машину по номеру. Впервые: оба появятся в базах, машина вместе с владельцем. */
const following = (id: string, email?: string): Step[] => [
  ...withClient(id, { name: `data.${id}_name`, phone: `data.${id}_phone`, ...(email ? { email } : {}) }, (who, n) => [record(`${id}_who${n}`, 'update', ORDERS, `step:${id}_card`, { aor_client: ref(who) })]),
  { id: `${id}_seek`, kind: 'record', op: 'find', baseId: CARS, target: 'filter', filter: all(when('crs_plate', 'eq', { ref: `data.${id}_plate` })), set: [] },
  condition(`${id}_met`, 'Машина уже была у нас?',
    branch(`${id}_met_yes`, 'Да', all(when(`step.${id}_seek.rowId`, 'filled')), record(`${id}_same`, 'update', ORDERS, `step:${id}_card`, { aor_car: ref(`step.${id}_seek.rowId`), aor_name: ref(`step.${id}_seek.crs_name`) })),
    branch(`${id}_met_no`, 'Нет', null,
      record(`${id}_made`, 'create', CARS, 'source', { crs_name: { expr: `текст({data.${id}_car}; ", "; {data.${id}_plate})` }, crs_plate: ref(`data.${id}_plate`), crs_owner: ref(`step.${id}_card.aor_client`) }),
      record(`${id}_put`, 'update', ORDERS, `step:${id}_card`, { aor_car: ref(`step.${id}_made.rowId`) }))),
];
const known = { showWhen: all(when('crd_pick', 'empty')), requiredWhen: all(when('crd_pick', 'empty')) };
const service_ = (id: string, outside: boolean): FormField => field(`${id}_service`, 'Что нужно сделать', 'link', { ...must, linkBaseId: SERVICES, ...(outside ? { where: all(when('sv_open', 'eq', true)), outside: { show: ['sv_price', 'sv_minutes'] } } : {}) });
const flows = () => ({
  car_link: process({
    group: 'visits', gain: 'Клиент сам выбирает работу и свободное время, а машина и её история узнаются по номеру.',
    name: 'Записаться в сервис по ссылке', about: 'Клиент пишет номер машины, выбирает, что сделать, и видит только свободное время. Двое на один пост не запишутся, а знакомую машину система узнает по номеру.', icon: 'car', kind: 'visits',
    def: def({
      start: { kind: 'link' }, title: 'Запись: {{data.crl_car}}, {{data.crl_at}}',
      form: [...callMe('crl'), ...plate('crl', must), service_('crl', true), field('crl_bay', 'Пост', 'link', { linkBaseId: BAYS }), slot('crl', must), field('crl_need', 'Что беспокоит', 'long', { hint: 'Стук, запах, лампочка на панели' })],
      steps: [
        card('crl', { expr: 'текст({data.crl_car}; ", "; {data.crl_plate})' }), ...following('crl', 'data.crl_email'), notify('crl_tell', desk, 'Новая запись: {{data.crl_car}}, {{data.crl_service}}, {{data.crl_at}}'),
        end('crl_end', 'Вы записаны. Ждём вас и вашу машину', 'ok'),
      ],
    }),
  }, bases),
  car_desk: process({
    group: null, name: 'Записать или принять машину', about: 'Позвонили: выберите пост и время. Приехали без записи: примите сразу, время не нужно. Знакомая машина и клиент второй раз не заводятся.', icon: 'car', kind: 'visits',
    def: def({
      title: 'Заезд: {{data.crd_pick}}{{data.crd_car}}, {{data.crd_service}}',
      form: [
        field('crd_pick', 'Машина', 'link', { linkBaseId: CARS, hint: 'Ищите по номеру. Приехала впервые? Оставьте пустым' }), field('crd_name', 'Как зовут клиента', 'text', known), field('crd_phone', 'Телефон', 'phone', known), ...plate('crd', known),
        service_('crd', false), field('crd_need', 'Что беспокоит', 'long'), field('crd_when', 'Когда', 'list', { ...must, options: [choice('now', 'Машина уже здесь', 'green'), choice('later', 'Записать на время', 'blue')] }),
        field('crd_bay', 'Пост', 'link', { linkBaseId: BAYS, where: all(when('bay_on', 'eq', true)), showWhen: all(when('crd_when', 'eq', 'later')), hint: 'Пусто: подойдёт любой свободный' }), slot('crd', onlyFor('crd_when', 'later')),
        ...intake('crd', AUTO, looked('crd'), { said: 'crd_when', is: 'now' }),
      ],
      steps: [
        card('crd', { expr: 'если(пусто({data.crd_pick.crs_name}); текст({data.crd_car}; ", "; {data.crd_plate}); {data.crd_pick.crs_name})' }, { aor_car: ref('data.crd_pick'), aor_client: ref('data.crd_pick.crs_owner') }),
        condition('crd_who', 'Машина уже выбрана?', branch('crd_who_yes', 'Да', all(when('data.crd_pick', 'filled'))), branch('crd_who_no', 'Нет', null, ...following('crd'))),
        condition('crd_here', 'Машина уже здесь?', branch('crd_here_yes', 'Да', all(when('data.crd_when', 'eq', 'now')), ...accepted('crd', AUTO, 'step:crd_card', noted('crd'), 'data.crd_service.sv_price')), branch('crd_here_no', 'Нет', null)),
      ],
    }),
  }, bases),
  car_remind: process({
    group: null, name: 'Завтра заезд', about: 'За сутки клиент получает сообщение. Писать некуда? Приёмщик звонит. Планы изменились, и пост снова свободен.', icon: 'bell', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: ORDERS, field: 'aor_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: null, filter: all(when('aor_status', 'eq', 'wait'), when('aor_at', 'gt', { ref: 'now' })) }, title: 'Завтра заезд: {{row.aor_name}}, {{row.aor_at}}',
      steps: [tell('crr_say', 'row.aor_client', 'Здравствуйте! Напоминаем: ждём вашу машину {{row.aor_name}}, {{row.aor_at}}. Если планы изменились, ответьте на это сообщение.',
        task('crr_call', desk, 'напоминает клиенту о заезде: {{row.aor_name}}, {{row.aor_at}}', workHours(3), [
          field('crr_said', 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Приедет', 'green'), choice('move', 'Перенесли на другое время', 'blue'), choice('no', 'Не приедет', 'red'), choice('none', 'Не дозвонились', 'slate')], hint: 'Переносите? Поставьте новое время в карточке заказа, и о нём тоже напомнят' }),
        ]),
        condition('crr_what', 'Клиент приедет?', branch('crr_no', 'Нет', all(when('data.crr_said', 'eq', 'no')), record('crr_off', 'update', ORDERS, 'source', { aor_status: val('cancel') })), branch('crr_yes', 'Да', null)))],
    }),
  }, bases),
  car_meet: process({
    group: null, name: 'Машина приехала?', about: 'В назначенный час приёмщик встречает машину: пробег, фото, как договорились о цене. Не приехала? Клиенту перезванивают и предлагают другое время.', icon: 'clipboard-check', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: ORDERS, field: 'aor_at', shift: { n: 0, unit: 'min', dir: 'after' }, time: null, missed: true, filter: all(when('aor_status', 'eq', 'wait')) }, title: 'Заезд: {{row.aor_name}}, {{row.aor_at}}',
      steps: [
        task('crm_meet', desk, 'встречает машину: {{row.aor_name}}, {{row.aor_at}}, {{row.aor_service}}', workHours(2), [
          field('crm_said', 'Машина приехала?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет', 'red'), choice('off', 'Отменили', 'slate')], hint: 'Опаздывает? Не закрывайте задачу. Перенесли? Поменяйте время в карточке заказа и закройте словом «Нет»' }),
          ...intake('crm', AUTO, looked('crm'), { said: 'crm_said', is: 'yes' }),
        ], { late: 'lead' }),
        condition('crm_what', 'Машина приехала?',
          branch('crm_yes', 'Да', all(when('data.crm_said', 'eq', 'yes')), ...accepted('crm', AUTO, 'source', noted('crm'), 'row.aor_service.sv_price')),
          branch('crm_off', 'Отменили', all(when('data.crm_said', 'eq', 'off')), record('crm_free', 'update', ORDERS, 'source', { aor_status: val('cancel') })),
          branch('crm_no', 'Нет', null,
            condition('crm_moved', 'Заезд перенесли?', branch('crm_moved_yes', 'Да', all(when('row.aor_at', 'gt', { ref: 'now' }))),
              branch('crm_moved_no', 'Нет', null, record('crm_miss', 'update', ORDERS, 'source', { aor_status: val('missed') }),
                // План машины здесь не трогают: там может лежать работа, которую клиент отложил в прошлый раз.
                task('crm_ring', desk, 'перезванивает тому, кто не приехал: {{row.aor_name}}, {{row.aor_service}}', workdays(1), [field('crm_note', 'Что ответил клиент', 'text', { hint: 'Записываете снова? Нажмите «Записать или принять машину»' })], { late: 'lead' }))))),
      ],
    }),
  }, bases),
  car_order: process({
    group: 'quality', gain: 'Клиент согласен с ценой до начала работы, а отложенное не забыто: его позовут снова.',
    name: 'Заказ-наряд', about: 'Мастер осматривает, приёмщик называет цену, клиент отвечает по ссылке или по телефону. Нашли ещё работу: спрашивают снова. Машину отдают, оплату берут, мастеру начисляется процент, а машине ставится день следующего визита.', icon: 'wrench', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('aor_status', 'eq', 'new')) }, title: 'Заказ-наряд: {{row.aor_name}}',
      steps: fixFlow('cro', {
        ...AUTO, desk, client: 'row.aor_client', name: 'row.aor_name',
        see: 'осматривает машину: {{row.aor_name}}. {{row.aor_service}}. {{row.aor_need}}', price: 'считает цену: {{row.aor_name}}. {{row.aor_todo}}. {{data.cro_note}}',
        work: 'делает: {{row.aor_name}}. {{row.aor_service}}. {{row.aor_todo}}', call: 'звонит клиенту, что машина готова: {{row.aor_name}}', hand: 'отдаёт машину и берёт оплату: {{row.aor_name}}. {{data.cro_word}} {{data.cro_topay}} {{data.cro_note}}',
        refund: 'возвращает машину без ремонта: {{row.aor_name}}', stop: 'Клиент отказался от дополнительной работы: {{row.aor_name}}. Делаем то, о чём договорились',
        off: { statuses: ['refused', 'cancel'], news: 'Не делаем, клиент передумал: {{row.aor_name}}', ask: 'решает, вернуть ли предоплату за машину: {{row.aor_name}}, заплатили {{data.crod_paid}}', back: 'Возврат: {{row.aor_name}}' },
        offer: {
          text: 'Здравствуйте! Осмотрели вашу машину {{row.aor_name}}. Нужно сделать: {{row.aor_todo}}. Цена {{data.cro_cost}}, готово будет {{data.cro_until}}. Согласны? Ответьте на это сообщение: без вашего согласия не начнём.',
          page: '{{row.aor_name}}. Нужно сделать: {{row.aor_todo}}. Цена вместе с запчастями {{data.cro_cost}}, готово будет {{data.cro_until}}', ask: 'узнаёт, согласен ли клиент на {{data.cro_cost}}: {{row.aor_name}}. Позвоните или отправьте ему ссылку из заявки',
          news: 'Клиент ответил о цене: {{row.aor_name}}', alone: 'Клиенту написать некуда. Позвоните или отправьте ему ссылку из заявки: {{row.aor_name}}',
        },
        ready: 'Здравствуйте! Ваша машина {{row.aor_name}} готова, можно забирать. {{data.cro_word}} {{data.cro_topay}}', part: { process: 'processes.car_part', order: 'crp_for', what: 'crp_what' },
        out: {
          form: [field('cro_next', 'Когда позвать снова', 'date', { hint: 'Замена масла, сезон шин, проверка' }), field('cro_plan', 'Что сделать в следующий раз', 'long', { showWhen: all(when('cro_next', 'filled')) })],
          steps: [
            condition('cro_car', 'Машина указана?', branch('cro_car_yes', 'Да', all(when('row.aor_car', 'filled')),
              record('cro_seen_car', 'update', CARS, 'ref:row.aor_car', { crs_miles: { expr: 'если(пусто({row.aor_miles}); {row.aor_car.crs_miles}; {row.aor_miles})' } }),
              condition('cro_ring', 'Позвать снова?', branch('cro_ring_yes', 'Да', all(when('data.cro_next', 'filled')), record('cro_soon', 'update', CARS, 'ref:row.aor_car', { crs_next: ref('data.cro_next'), crs_plan: { expr: 'если(пусто({data.cro_plan}); {row.aor_car.crs_plan}; {data.cro_plan})' } })), branch('cro_ring_no', 'Нет', null))), branch('cro_car_no', 'Нет', null)),
            condition('cro_who', 'Клиент указан?', branch('cro_who_yes', 'Да', all(when('row.aor_client', 'filled')), record('cro_last', 'update', CLIENTS, 'ref:row.aor_client', { cl_last: ref('today') })), branch('cro_who_no', 'Нет', null)),
          ],
        },
        no: {
          form: [field('cro_day', 'Когда напомнить об этой работе', 'date', { hint: 'Пусто: не напоминать' })],
          steps: [condition('cro_keep', 'Напомнить об этой работе?', branch('cro_keep_yes', 'Да', all(when('data.cro_day', 'filled'), when('row.aor_car', 'filled')), record('cro_kept', 'update', CARS, 'ref:row.aor_car', { crs_next: ref('data.cro_day'), crs_plan: ref('row.aor_todo') })), branch('cro_keep_no', 'Нет', null))],
        },
        // Отложенное пишется машине сразу, а позвать решают через месяц: день приёмщик поправит при выдаче.
        later: [condition('cro_put', 'Машина указана?', branch('cro_put_yes', 'Да', all(when('row.aor_car', 'filled')), record('cro_puts', 'update', CARS, 'ref:row.aor_car', { crs_plan: ref('data.cro_ok_rest'), crs_next: { expr: 'плюсдней(сегодня(); 30)' } })), branch('cro_put_no', 'Нет', null))],
      }),
    }),
  }, bases),
  car_advance: process({
    group: null, name: 'Взять предоплату за машину', about: 'Дорогую запчасть не покупают на свои: предоплата сразу в доходе, а при выдаче система предложит взять только остаток.', icon: 'wallet', kind: 'jobs',
    def: advance('cra', { base: ORDERS, key: 'aor', sum: 'aor_sum', label: 'К какому заказу', open: ['new', 'ask', 'part', 'work', 'ready'], client: 'aor_client', title: 'Предоплата: {{data.cra_for}}, {{data.cra_sum}}' }),
  }, bases),
  car_part: process({
    group: 'stock', gain: 'Машина не стоит из-за детали, о которой забыли: у заказа есть ответственный, день и ответ клиенту.',
    name: 'Нужна запчасть к машине', about: 'Приёмщик заказывает и вписывает день. Приехала: мастер узнаёт, что можно продолжать. Срок сдвинулся: клиента предупредят. Закупка попадает в расходы.', icon: 'package', kind: 'supply',
    def: partFlow('crp', {
      base: PARTS, key: 'apt', order: { base: ORDERS, key: 'aor', label: 'К какому заказу', client: 'data.crp_for.aor_client', until: 'datetime' }, desk, title: 'Запчасть: {{data.crp_what}}, {{data.crp_for}}',
      buy: 'заказывает запчасть: {{data.crp_what}} для {{data.crp_for}}', take: 'принимает запчасть: {{data.crp_what}} для {{data.crp_for}}', text: 'Здравствуйте! Ждём запчасть для вашей машины {{data.crp_for}}. Новый срок: {{data.crp_new}}. Сообщим, когда всё будет готово.',
      call: 'предупреждает клиента о новом сроке: {{data.crp_for}}, {{data.crp_new}}', news: 'Запчасть на месте, можно продолжать: {{data.crp_for}}', lost: 'Запчасти не будет: {{data.crp_what}}, {{data.crp_for}}. Решите с приёмщиком, что делать', comment: 'Запчасть: {{data.crp_what}}, {{data.crp_for}}',
    }),
  }, bases),
  car_next: process({
    group: 'clients', gain: 'Работа, которую клиент отложил, и плановое обслуживание возвращаются к вам, а не в другой сервис.',
    name: 'Пора на обслуживание', about: 'В названный день клиенту пишут, что пора сделать. За три дня не записался? Ему звонят. Машина уже у вас? Никого не тревожат.', icon: 'rotate-ccw', kind: 'clients',
    def: def({
      start: { kind: 'date', baseId: CARS, field: 'crs_next', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('crs_owner', 'filled'), when('crs_open', 'eq', 0)) }, title: 'Пора на обслуживание: {{row.crs_name}}',
      steps: [
        condition('crn_may', 'Клиент разрешил писать?',
          branch('crn_may_yes', 'Да', all(when('row.crs_owner.cl_agree', 'eq', true)), {
            id: 'crn_say', kind: 'message', to: 'row.crs_owner', text: 'Здравствуйте! Пора заняться вашей машиной {{row.crs_name}}. {{row.crs_plan}} Ответьте на это сообщение, и мы подберём удобное время.', files: [], wait: false, reply: null, due: null,
            branches: [branch('crn_sent', 'Отправлено', null, { id: 'crn_wait', kind: 'wait', mode: 'time', due: { n: 3, unit: 'day' }, until: null, filter: all() }), branch('crn_mute', 'Не вышло', null, notify('crn_ring', desk, 'Клиенту написать некуда, поэтому звоним: {{row.crs_name}}'))],
          }),
          branch('crn_may_no', 'Нет', null)),
        condition('crn_came', 'Машина уже у нас или записана?', branch('crn_came_yes', 'Да', all(when('row.crs_open', 'gt', 0)), record('crn_clear', 'update', CARS, 'source', { crs_next: CLEAR }), end('crn_fine', 'Клиент уже записался', 'ok')), branch('crn_came_no', 'Нет', null)),
        task('crn_call', desk, 'зовёт на обслуживание: {{row.crs_name}}. {{row.crs_plan}}', workdays(1), [
          field('crn_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записали', 'green'), choice('later', 'Позже', 'gold'), choice('no', 'Не нужно или машину продали', 'slate')], hint: 'Записывайте кнопкой «Записать или принять машину»' }), field('crn_day', 'Когда напомнить', 'date', onlyFor('crn_said', 'later')),
        ], { late: 'lead' }),
        condition('crn_what', 'Напомнить позже?', branch('crn_later', 'Да', all(when('data.crn_said', 'eq', 'later')), record('crn_move', 'update', CARS, 'source', { crs_next: { expr: 'если(дней(сегодня(); {data.crn_day}) < 1; плюсдней(сегодня(); 1); {data.crn_day})' } })), branch('crn_done', 'Нет', null, record('crn_off', 'update', CARS, 'source', { crs_next: CLEAR }))),
      ],
    }),
  }, bases),
  car_cancel: process({
    group: null, name: 'Отмена освобождает пост', about: 'Поставили «Отменён», и время сразу снова свободно: на него может записаться другой. Когда была запись, остаётся в карточке.', icon: 'circle-x', kind: 'visits',
    def: def({ start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('aor_status', 'eq', 'cancel'), when('aor_at', 'filled')) }, title: 'Отмена: {{row.aor_name}}, {{row.aor_at}}', steps: [record('crc_free', 'update', ORDERS, 'source', freed)] }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'receiver' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const list = (id: string, title: string, baseId: string, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter });
const inWork = (title: string): Block => ({ id: 'board', kind: 'base', width: 'full', title, baseId: ORDERS, view: 'board', field: 'aor_status', columns: ['aor_name', 'aor_service', 'aor_master', 'aor_until', 'aor_sum'], filter: only(is('aor_status', 'in', open)) });
const waited = list('parts', 'Запчасти: что заказать и что ждём', PARTS, ['apt_name', 'apt_order', 'apt_status', 'apt_until', 'apt_from'], only(is('apt_status', 'in', ['need', 'way'])));
const month = (id: string, title: string, name: string, more: object) => show(id, 'third', title, report('base', ORDERS, { view: 'number', compare: 'prev', period: period('month', 'aor_ready'), filter: only(is('aor_status', 'eq', 'out')), measures: [amount('n', name)], ...more }));

export const auto: Builtin = {
  id: 'auto', icon: 'car', name: 'Автосервис, шиномонтаж, автомойка',
  about: 'Клиент записывается на свободный пост сам. Цену он подтверждает до начала работы, по каждой машине видна история, а запчасти и обещанный срок никто не забывает. Процент мастеру посчитается сам, если вы его назначите, а когда пора на обслуживание, система напомнит.',
  group: 'auto', words: 'сто станция техобслуживания автомастерская автомеханик слесарь шины колёса балансировка развал схождение мойка полировка химчистка салона кузов покраска малярка автоэлектрик диагностика масло тюнинг мотосервис',
  fits: ['СТО и частный мастер в гараже', 'Шиномонтаж и хранение колёс', 'Автомойка и детейлинг', 'Кузовной ремонт и покраска', 'Автоэлектрик и диагностика', 'Ремонт мотоциклов и спецтехники'],
  lacks: 'Склада с остатками здесь нет: для него есть шаблон «Склад». Подбора деталей по VIN, норм времени и печати чеков тоже нет. Процент получает один мастер, тот, кто закончил работу. Запчасти, купленные под заказ, не списываются со склада сами. Если машина осталась на ночь, пост в календаре занимаете сами.',
  later: ['telegram', 'site', 'mail'],
  examples: {
    bays: [{ bay_name: 'Пост 1', bay_on: true }, { bay_name: 'Пост 2', bay_on: true }, { bay_name: 'Шиномонтаж', bay_on: true }, { bay_name: 'Мойка', bay_on: true }],
    price_list: [
      { sv_name: 'Диагностика', sv_minutes: 60, aus_bay: ['Пост 1', 'Пост 2'] }, { sv_name: 'Замена масла и фильтров', sv_minutes: 60, aus_bay: ['Пост 1', 'Пост 2'] }, { sv_name: 'Замена тормозных колодок', sv_minutes: 90, aus_bay: ['Пост 1', 'Пост 2'] },
      { sv_name: 'Ремонт ходовой', sv_minutes: 180, aus_bay: ['Пост 1', 'Пост 2'] }, { sv_name: 'Сезонная замена колёс', sv_minutes: 60, aus_bay: ['Шиномонтаж'] }, { sv_name: 'Ремонт прокола', sv_minutes: 30, aus_bay: ['Шиномонтаж'] },
      { sv_name: 'Мойка кузова', sv_minutes: 30, aus_bay: ['Мойка'] }, { sv_name: 'Мойка кузова и салона', sv_minutes: 60, aus_bay: ['Мойка'] }, { sv_name: 'Химчистка салона', sv_minutes: 300, aus_bay: ['Мойка'] },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'from'), ...seen(['owner', 'receiver'], 'debts'),
        { name: 'Машины по мастерам', about: 'Сколько машин сделал каждый мастер в этом месяце и на какую сумму, без запчастей', roles: ['owner'], config: report('base', ORDERS, { view: 'rating', compare: 'prev', period: period('month', 'aor_ready'), filter: only(is('aor_status', 'eq', 'out')), groups: [by('aor_master')], measures: [calc('work', 'Работа', 'sum', 'aor_work'), amount('n', 'Машин')] }) },
        { name: 'Что приносят работы в сервисе', about: 'Какие услуги берут за последние 90 дней, сколько заплатили и сколько из этого запчасти', roles: ['owner'], config: report('base', ORDERS, { view: 'table', period: period('days90', 'aor_ready'), filter: only(is('aor_status', 'eq', 'out')), groups: [by('aor_service')], limit: 20, measures: [amount('n', 'Заказов'), calc('sum', 'На сумму', 'sum', 'aor_sum'), calc('parts', 'Запчасти', 'sum', 'aor_parts')] }) },
        { name: 'Почему отказываются от ремонта машины', about: 'Что смутило клиентов, которые забрали машину без ремонта, за последние 90 дней', roles: ['owner'], config: report('base', ORDERS, { view: 'shares', period: period('days90'), filter: only(is('aor_status', 'eq', 'refused')), groups: [by('aor_why')], measures: [amount('n', 'Отказов')] }) },
      ],
      sections: [
        {
          name: 'Приём машин', icon: 'car', roles: ['receiver', 'owner'],
          blocks: [tasks, start('Начать', 'car_desk', 'car_part', 'car_advance'), { id: 'day', kind: 'base', width: 'full', title: 'Кто и когда приедет', baseId: ORDERS, view: 'calendar', calendar: 'day', processId: 'processes.car_desk', field: 'aor_at', columns: ['aor_name', 'aor_service', 'aor_bay', 'aor_status'], filter: only(is('aor_status', 'ne', 'cancel')) }, inWork('Машины сейчас'), waited, owe],
        },
        { name: 'Мои машины', icon: 'wrench', roles: ['master'], blocks: [tasks, start('Начать', 'car_part'), inWork('Что в работе'), waited] },
        {
          name: 'Сервис в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Посты.** Удалите лишние и впишите свои подъёмники и боксы в базу «Посты». Записаться можно только на тот, у которого стоит «Работает».\n- **Услуги.** В списке примеры для разных сервисов. Удалите лишние, остальным впишите цены, минуты и посты. Отметьте «Показывать клиентам» у тех, на которые можно записаться самим.\n- **Люди.** На странице «Сотрудники» дайте роли «Приёмщик» и «Мастер». Сотрудников пока нет? Возьмите обе себе.\n- **Процент мастеру.** Пока никому ничего не начисляется. Платите процент? «Мотивация», «Правила комиссий», правило «Процент мастеру с машины»: впишите процент и включите. Он считается от работы, без запчастей.\n- **Часы.** Записаться можно с понедельника по субботу, с 9:00 до 19:00. Поменять: база «Заказ-наряды», поле «Время заезда».\n- **Ссылка для клиентов.** Откройте процесс «Записаться в сервис по ссылке», шаг «Старт», и поставьте ссылку в соцсети и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('out', 'Машин отдали за месяц', 'Машин', {}), month('mean', 'Средний заказ', 'В среднем', { measures: [calc('avg', 'В среднем', 'avg', 'aor_sum')] }),
            show('debts', 'half', 'Кто должен', REPORTS.debts.config), show('missed', 'half', 'Записались и не приехали за месяц', report('base', ORDERS, { view: 'number', compare: 'prev', period: period('month', 'aor_at'), filter: only(is('aor_status', 'eq', 'missed')), measures: [amount('n', 'Не приехали', undefined, 'down')] })),
            list('prices', 'Услуги: цены и посты', SERVICES, ['sv_name', 'sv_price', 'sv_minutes', 'aus_bay', 'sv_open']),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, inbox: INBOX, processes: flows(), categories: { ...CORE.categories, ...categories('service', 'purchases', 'refunds') }, kinds: kinds('visits', 'jobs', 'supply', 'clients', 'payments'),
      roles: { ...roles('receiver', 'owner'), master: { ...ROLES.master, about: 'Осматривает, делает и отмечает, что сделано. Телефонов клиентов не видит' } },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Чьи машины вы обслуживаете'), cars: base('Машины', 'car', 'Каждая машина: чья, сколько раз была, на какую сумму и когда её позвать', cars), bays: base('Посты', 'map-pin', 'Подъёмники и боксы: на каждый своя очередь', bays),
        price_list: serviceBase(bases.price_list, 'Что вы делаете, сколько это длится, стоит и на каких постах'),
        car_orders: { ...base('Заказ-наряды', 'wrench', 'Каждый заезд от записи до выдачи', orders), views: { ...calendar('aor_at', 'day'), ...board('aor_status') } }, car_parts: base('Запчасти к машинам', 'package', 'Что заказать, что в пути и сколько стоило', parts), payments: paymentBase(bases.payments),
      },
      commissionRules: { car_share: { name: 'Процент мастеру с машины', active: false, processes: ['processes.car_order'], who: 'step', steps: ['cro_fix'], how: 'percent', of: ['data.cro_share'] } },
      rights: {
        receiver: {
          ...v.rights('receiver'), inbox: 'all', bases: { clients: work, cars: work, bays: look, price_list: look, car_orders: work, car_parts: work, payments: { ...work, readonly: ['pm_booked'] } },
          kinds: { visits: run('all'), jobs: run('all'), supply: run('all'), clients: run('all'), payments: { ...run('all'), start: false } },
        },
        // Телефонов и закупочных цен мастер не видит.
        master: {
          ...v.rights('master'), kinds: { jobs: { ...run('own'), start: false }, supply: run('own') },
          bases: { clients: nameOnly, cars: { ...look, hidden: ['crs_spent'] }, bays: look, price_list: look, car_orders: { ...own, create: false, hidden: ['aor_cost'], readonly: except(orders, 'aor_did', 'aor_photo', 'aor_miles', 'aor_cost') }, car_parts: { ...look, hidden: ['apt_cost'] } },
        },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: [...BOSS, 'motivation'], bases: { clients: keep, cars: keep, bays: keep, price_list: keep, car_orders: keep, car_parts: keep, payments: keep, staff: work },
          kinds: { visits: lead, jobs: lead, supply: lead, clients: lead, payments: lead },
        },
      },
    };
  },
};
