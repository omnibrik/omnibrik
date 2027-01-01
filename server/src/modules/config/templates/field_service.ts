// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Мастера на выезд и уборка: адрес, время, кто едет, фото до и после, оплата и повтор по графику. Мастер видит только свои выезды, код домофона открывает кнопкой.
import type { FieldDef } from '@crm/shared/fields';
import type { FormField, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot } from '@crm/shared/slots';
import { all, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { bill, cash, onlyFor, showFor, someone } from '../recipes/orders.ts';
import { callMe, newOne, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, tell, unless, withClient } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, payments, REPORTS, ROLES, roles, seen, service, serviceBase, SERVICES, services } from './common.ts';
import { BOSS, income, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const JOBS = 'bases.field_jobs';
const REGULAR = 'bases.regular_jobs';
const ahead = ['wait', 'sure', 'more'];
const jobs: FieldDef[] = [
  field('job_name', 'Что сделать', 'text', must), field('job_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('job_service', 'Услуга', 'link', { linkBaseId: SERVICES, hint: 'От неё зависит, сколько займёт выезд' }),
  field('job_place', 'Адрес', 'text'), field('job_phone', 'Телефон на месте', 'phone'), field('job_entry', 'Как попасть', 'secret', { hint: 'Код, где ключ. Мастер открывает его кнопкой, и это видно в журнале' }), field('job_need', 'Что случилось и что важно', 'long'),
  field('job_who', 'Кто едет', 'user', { owner: true }),
  field('job_at', 'Когда', 'datetime', { slot: { ...newSlot(), by: 'job_who', roles: ['roles.master'], service: 'job_service', serviceMinutes: 'sv_minutes', gap: 30, step: 30, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '08:00', to: '20:00' }], notice: 3, ahead: 60, choose: false } }),
  field('job_status', 'Статус', 'list', {
    initial: { value: 'wait' }, options: [choice('wait', 'Назначен', 'gold'), choice('sure', 'Клиент ждёт', 'blue'), choice('done', 'Сделано', 'green'), choice('more', 'Нужен ещё выезд', 'orange'), choice('cancel', 'Отменён', 'slate')],
  }),
  field('job_before', 'Фото до', 'file'), field('job_after', 'Фото после', 'file'), field('job_did', 'Что сделано', 'long'), field('job_sum', 'Сумма', 'money', { hint: 'Ставит процесс, когда выезд закончен' }),
  field('job_cash', 'Деньги у мастера', 'list', { options: [choice('his', 'Взял у клиента', 'gold'), choice('in', 'Сдал вам', 'green')], hint: 'Мастер взял оплату на месте. Передал её вам? Поставьте «Сдал вам»' }), field('job_plan', 'По графику', 'link', { linkBaseId: REGULAR, hint: 'Если это выезд к постоянному клиенту' }), field('job_was', 'На какое время было', 'datetime', { hint: 'Ставит отмена: само время снова свободно' }),
];
const regular: FieldDef[] = [
  field('reg_name', 'Что делаем', 'text', { ...must, hint: 'Уборка офиса, обслуживание кондиционеров' }), field('reg_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('reg_service', 'Услуга', 'link', { linkBaseId: SERVICES }), field('reg_place', 'Адрес', 'text', must),
  field('reg_phone', 'Телефон на месте', 'phone'), field('reg_entry', 'Как попасть', 'secret'), field('reg_need', 'Что важно', 'long', { hint: 'Животные, аллергия, хрупкое, какие комнаты' }), field('reg_who', 'Кто обычно ездит', 'user'), field('reg_time', 'Обычное время', 'text', { hint: 'Например, в 10 утра' }),
  field('reg_every', 'Раз в сколько дней', 'number', { ...must, hint: '7: каждую неделю, 14: раз в две недели, 180: раз в полгода' }), field('reg_next', 'Следующий выезд', 'date', { hint: 'Дальше дату двигает процесс' }),
  field('reg_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Действует', 'green'), choice('pause', 'Пауза', 'gold'), choice('off', 'Ушёл', 'slate')] }),
];
const bases: Record<string, FieldDef[]> = {
  clients: clients(client.address, client.from, client.agree, client.last, field('job_ahead', 'Выездов впереди', 'rollup', { linkBaseId: JOBS, via: 'job_client', op: 'count', where: all(when('job_status', 'in', ahead)) })),
  price_list: services(service.open), field_jobs: jobs, regular_jobs: regular, payments: payments(),
};

const desk = role('dispatcher');
const doer = someone('row.job_who', 'dispatcher');
/** Отмена и неудачный выезд отпускают время мастера, а когда он был назначен, остаётся в карточке. */
const freed = { job_was: ref('row.job_at'), job_at: CLEAR } as const;
const slot = (id: string): Partial<FormField> => ({ slot: { ...newSlot(), same: `${JOBS}.job_at`, by: `${id}_who`, service: `${id}_service` } });
/** Кто и когда поедет: замена мастера, второй выезд, выезд по графику. Услуга подставлена из карточки: по ней видно, сколько времени занять. */
const trip = (id: string, from: { who: string; service: string }, need: Partial<FormField>): FormField[] => [
  field(`${id}_service`, 'Услуга', 'link', { linkBaseId: SERVICES, default: ref(from.service), ...(need.showWhen ? { showWhen: need.showWhen } : {}) }), field(`${id}_who`, 'Кто едет', 'user', { ...need, default: ref(from.who) }), field(`${id}_at`, 'Когда', 'datetime', { ...need, ...slot(id) }),
];
const CARD = { who: 'row.job_who', service: 'row.job_service' };
/** Строка в «Выездах» и уведомление мастеру и диспетчеру. */
const booked = (id: 'jln' | 'jnw', phone: string) => (row: string, n: 1 | 2 | 3): Step[] => [
  record(`${id}_card${n}`, 'create', JOBS, 'source', {
    job_name: ref(`data.${id}_service.sv_name`), job_client: ref(row), job_service: ref(`data.${id}_service`), job_place: ref(`data.${id}_place`), job_phone: ref(phone), job_need: ref(`data.${id}_need`), job_who: ref(`data.${id}_who`), job_at: ref(`data.${id}_at`), job_status: val('wait'),
    job_before: ref(`data.${id}_photo`), ...(id === 'jnw' ? { job_entry: ref('data.jnw_entry') } : {}),
  }),
  notify(`${id}_tell${n}`, { kind: 'ref', ref: `data.${id}_who`, otherwise: { kind: 'role', roleId: 'roles.dispatcher', team: 'any' } }, id === 'jln' ? 'Новый выезд: {{data.jln_service}}, {{data.jln_place}}, {{data.jln_at}}' : 'Новый выезд: {{data.jnw_service}}, {{data.jnw_place}}, {{data.jnw_at}}'),
];
const order = (id: 'jln' | 'jnw', outside: boolean): FormField[] => [
  field(`${id}_service`, 'Что нужно сделать', 'link', { ...must, linkBaseId: SERVICES, ...(outside ? { where: all(when('sv_open', 'eq', true)), outside: { show: ['sv_price', 'sv_minutes'] } } : {}) }), field(`${id}_who`, 'Кто едет', 'user', outside ? {} : { hint: 'Пусто: поедет любой свободный мастер' }),
  field(`${id}_at`, 'Когда приехать', 'datetime', { ...must, ...slot(id) }), field(`${id}_place`, 'Адрес', 'text', must), field(`${id}_need`, 'Что случилось и что важно', 'long', { hint: 'Марка и модель, животные, парковка' }), field(`${id}_photo`, 'Фото', 'file'),
];
/** Выезд отменили в карточке: напоминать и отчитываться больше не о чем, и отменённый выезд сам не оживёт. */
const alive = (id: string, ...steps: Step[]): Step => unless(`${id}_alive`, 'Выезд отменили', all(when('job_status', 'eq', 'cancel')), steps, { then: [end(`${id}_over`, 'Выезд отменили', 'ok')] });
const parallel = (id: string, ...branches: ReturnType<typeof branch>[]): Step => ({ id, kind: 'parallel', branches, join: 'all' });
const flows = () => ({
  crew_link: process({
    group: 'visits', gain: 'Клиент сам выбирает услугу и время, а выезд сразу попадает свободному мастеру.',
    name: 'Вызвать мастера по ссылке', about: 'Клиент выбирает, что сделать, пишет адрес и видит только свободное время. Мастера система находит сама, двоих на одно время не поставит.', icon: 'calendar', kind: 'visits',
    def: def({
      start: { kind: 'link' }, title: 'Выезд: {{data.jln_service}}, {{data.jln_place}}', form: [...callMe('jln'), ...order('jln', true)],
      steps: [...withClient('jln', { name: 'data.jln_name', phone: 'data.jln_phone', email: 'data.jln_email' }, booked('jln', 'data.jln_phone')), notify('jln_desk', desk, 'Клиент вызвал мастера: {{data.jln_service}}, {{data.jln_place}}, {{data.jln_at}}'), end('jln_end', 'Мастер приедет в выбранное время. Накануне напомним', 'ok')],
    }),
  }, bases),
  crew_new: process({
    group: null, name: 'Назначить выезд', about: 'Позвонили: впишите адрес, услугу и время, и выезд стоит в календаре мастера. Постоянный клиент второй раз не заводится.', icon: 'map-pin', kind: 'visits',
    def: def({
      title: 'Выезд: {{data.jnw_service}}, {{data.jnw_place}}', form: [...whoIs('jnw'), ...order('jnw', false), field('jnw_entry', 'Как попасть', 'secret', { hint: 'Код домофона, где ключ' })],
      steps: [condition('jnw_known_yet', 'Клиент уже выбран?',
        branch('jnw_chosen', 'Да', all(when('data.jnw_client', 'filled')), ...booked('jnw', 'data.jnw_client.cl_phone')('data.jnw_client', 3)),
        branch('jnw_new', 'Нет', null, ...withClient('jnw', newOne('jnw'), booked('jnw', 'data.jnw_phone'))))],
    }),
  }, bases),
  crew_remind: process({
    group: 'visits', gain: 'О том, что мастер не выйдет, вы узнаете накануне, а не от клиента.',
    name: 'Завтра выезд', about: 'За сутки клиент получает сообщение, а мастер подтверждает, что приедет. Не может: диспетчер сразу ищет замену. Писать клиенту некуда: ему звонят.', icon: 'bell', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: JOBS, field: 'job_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: null, filter: all(when('job_status', 'eq', 'wait'), when('job_at', 'gt', { ref: 'now' })) }, title: 'Завтра выезд: {{row.job_name}}, {{row.job_place}}',
      steps: [alive('jrm',
        parallel('jrm_both',
          branch('jrm_client', 'Клиент', null, tell('jrm_say', 'row.job_client', 'Здравствуйте! Напоминаем: мастер приедет {{row.job_at}}, {{row.job_place}}. Если планы изменились, ответьте на это сообщение.',
            task('jrm_call', desk, 'напоминает клиенту о выезде: {{row.job_place}}, {{row.job_at}}, {{row.job_phone}}', { n: 3, unit: 'hour', work: true }, [
              field('jrm_said', 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Ждёт', 'green'), choice('move', 'Перенесли на другое время', 'blue'), choice('no', 'Отменил', 'red'), choice('none', 'Не дозвонились', 'slate')], hint: 'Переносите? Поставьте новое время в карточке выезда, и о нём тоже напомнят' }),
            ]),
            condition('jrm_what', 'Что ответил клиент?',
              branch('jrm_yes', 'Ждёт', all(when('data.jrm_said', 'eq', 'yes')), record('jrm_sure', 'update', JOBS, 'source', { job_status: val('sure') })),
              branch('jrm_no', 'Отменил', all(when('data.jrm_said', 'eq', 'no')), record('jrm_off', 'update', JOBS, 'source', { job_status: val('cancel') })),
              branch('jrm_rest', 'Остальное', null)))),
          branch('jrm_master', 'Мастер', null,
            task('jrm_ok', doer, 'подтверждает выезд: {{row.job_name}}, {{row.job_place}}, {{row.job_at}}', { n: 4, unit: 'hour', work: true }, [
              field('jrm_can', 'Приедете?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Не смогу', 'red')] }), field('jrm_why', 'Почему', 'text', onlyFor('jrm_can', 'no')),
            ], { late: 'lead', view: [] }),
            condition('jrm_swap', 'Мастер приедет?',
              branch('jrm_swap_no', 'Нет', all(when('data.jrm_can', 'eq', 'no')),
                task('jrm_find', desk, 'ищет замену: {{row.job_name}}, {{row.job_place}}, {{row.job_at}}. Причина: {{data.jrm_why}}', { n: 2, unit: 'hour', work: true }, trip('jrm_new', CARD, must), { late: 'lead' }),
                record('jrm_change', 'update', JOBS, 'source', { job_service: ref('data.jrm_new_service'), job_who: ref('data.jrm_new_who'), job_at: ref('data.jrm_new_at') }), notify('jrm_tell', { kind: 'ref', ref: 'data.jrm_new_who' }, 'Новый выезд: {{row.job_name}}, {{row.job_place}}, {{row.job_at}}')),
              branch('jrm_swap_yes', 'Да', null)))),
      )],
    }),
  }, bases),
  crew_done: process({
    group: 'quality', gain: 'По каждому выезду есть фото, отчёт и оплата, а второй выезд не забывают назначить.',
    name: 'Отчёт о выезде и оплата', about: 'Когда подошло время, мастер получает задачу: что сделано, фото до и после, заплатил ли клиент. Не получилось или нужна деталь: диспетчер договаривается о новом дне.', icon: 'camera', kind: 'jobs',
    def: def({
      start: { kind: 'date', baseId: JOBS, field: 'job_at', shift: { n: 0, unit: 'min', dir: 'after' }, time: null, missed: true, filter: all(when('job_status', 'in', ['wait', 'sure'])) }, title: 'Выезд: {{row.job_name}}, {{row.job_place}}',
      steps: [alive('jdn',
        task('jdn_go', doer, 'едет и отмечает, что сделано: {{row.job_name}}, {{row.job_place}}, {{row.job_at}}, {{row.job_phone}}', workdays(1), [
          field('jdn_said', 'Чем закончилось', 'list', { ...must, options: [choice('done', 'Сделано', 'green'), choice('more', 'Нужно приехать ещё раз', 'gold'), choice('fail', 'Не попали: никого нет или отказались', 'red')] }),
          field('jdn_did', 'Что сделано', 'long', { ...showFor('jdn_said', 'done', 'more'), requiredWhen: all(when('jdn_said', 'in', ['done', 'more'])) }), field('jdn_rest', 'Что ещё нужно: деталь, время', 'long', onlyFor('jdn_said', 'more')), field('jdn_why', 'Что случилось', 'text', onlyFor('jdn_said', 'fail')),
          field('jdn_before', 'Фото до', 'file', { ...showFor('jdn_said', 'done', 'more'), hint: 'Пригодится, если возникнет спор' }), field('jdn_after', 'Фото после', 'file', showFor('jdn_said', 'done', 'more')),
          field('jdn_paid', 'Оплата', 'list', { ...onlyFor('jdn_said', 'done'), options: [choice('now', 'Клиент заплатил мастеру', 'green'), choice('office', 'Заплатит компании', 'gold'), choice('none', 'Платить не нужно', 'slate')] }),
          field('jdn_sum', 'Сколько взяли', 'money', { showWhen: all(when('jdn_paid', 'eq', 'now')), requiredWhen: all(when('jdn_paid', 'eq', 'now')), hint: 'Вместе с материалами' }),
        ], { late: 'lead', view: ['row.job_need', 'row.job_entry', 'row.job_before'] }),
        condition('jdn_what', 'Работа сделана?',
          branch('jdn_yes', 'Да', all(when('data.jdn_said', 'eq', 'done')),
            record('jdn_done', 'update', JOBS, 'source', { job_status: val('done'), job_did: ref('data.jdn_did'), job_after: ref('data.jdn_after'), job_sum: ref('data.jdn_sum') }),
            condition('jdn_shot', 'Есть фото до работы?', branch('jdn_shot_yes', 'Да', all(when('data.jdn_before', 'filled')), record('jdn_keep', 'update', JOBS, 'source', { job_before: ref('data.jdn_before') })), branch('jdn_shot_no', 'Нет', null)),
            condition('jdn_known', 'Клиент указан?', branch('jdn_known_yes', 'Да', all(when('row.job_client', 'filled')), record('jdn_last', 'update', CLIENTS, 'ref:row.job_client', { cl_last: ref('today') })), branch('jdn_known_no', 'Нет', null)),
            condition('jdn_money', 'Как с оплатой?',
              branch('jdn_now', 'Заплатил мастеру', all(when('data.jdn_paid', 'eq', 'now'), when('data.jdn_sum', 'gt', 0)), cash('jdn_cash', { what: ref('row.job_name'), client: 'row.job_client', sum: 'data.jdn_sum' }), record('jdn_purse', 'update', JOBS, 'source', { job_cash: val('his') })),
              branch('jdn_office', 'Заплатит компании', all(when('data.jdn_paid', 'eq', 'office')),
                task('jdn_price', desk, 'выставляет оплату: {{row.job_name}}, {{row.job_client}}', workdays(1), [field('jdn_total', 'Сумма', 'money', { ...must, default: ref('row.job_service.sv_price') }), field('jdn_until', 'Оплатить до', 'date', must)], { late: 'lead' }),
                record('jdn_worth', 'update', JOBS, 'source', { job_sum: ref('data.jdn_total') }), bill('jdn_bill', { what: ref('row.job_name'), client: 'row.job_client', sum: 'data.jdn_total', until: 'data.jdn_until' })),
              branch('jdn_free', 'Остальное', null))),
          branch('jdn_no', 'Нет', null,
            record('jdn_more', 'update', JOBS, 'source', { job_status: val('more'), job_did: ref('data.jdn_did'), ...freed }),
            task('jdn_next', desk, 'договаривается о новом дне: {{row.job_name}}, {{row.job_place}}, {{row.job_phone}}. {{data.jdn_rest}}{{data.jdn_why}}', workdays(1), [
              field('jdn_plan', 'Что решили', 'list', { ...must, options: [choice('go', 'Едем снова', 'green'), choice('stop', 'Больше не нужно', 'slate')] }), ...trip('jdn_new', CARD, onlyFor('jdn_plan', 'go')),
            ], { late: 'lead' }),
            condition('jdn_again', 'Едем снова?',
              branch('jdn_go_yes', 'Да', all(when('data.jdn_plan', 'eq', 'go')), record('jdn_back', 'update', JOBS, 'source', { job_status: val('wait'), job_service: ref('data.jdn_new_service'), job_who: ref('data.jdn_new_who'), job_at: ref('data.jdn_new_at') }), notify('jdn_tell', { kind: 'ref', ref: 'data.jdn_new_who' }, 'Новый выезд: {{row.job_name}}, {{row.job_place}}, {{row.job_at}}')),
              branch('jdn_go_no', 'Нет', null, record('jdn_off', 'update', JOBS, 'source', { job_status: val('cancel') }))))),
      )],
    }),
  }, bases),
  crew_cancel: process({
    group: null, name: 'Отмена выезда', about: 'Поставили «Отменён», и время мастера сразу свободно, а сам он об этом узнаёт. Когда был выезд, остаётся в карточке.', icon: 'circle-x', kind: 'visits',
    def: def({ start: { kind: 'row', baseId: JOBS, on: 'change', filter: all(when('job_status', 'eq', 'cancel'), when('job_at', 'filled')) }, title: 'Отмена: {{row.job_name}}, {{row.job_place}}', steps: [notify('jcn_tell', doer, 'Выезд отменили: {{row.job_name}}, {{row.job_place}}, {{row.job_at}}'), record('jcn_free', 'update', JOBS, 'source', freed)] }),
  }, bases),
  crew_plan: process({
    group: 'visits', gain: 'Постоянных клиентов никто не забывает: следующий выезд система предлагает сама.',
    name: 'Выезды по графику', about: 'За три дня до следующего выезда к постоянному клиенту диспетчер подтверждает время одной задачей: адрес, услуга и мастер уже подставлены. Дальше дата сдвигается сама.', icon: 'repeat', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: REGULAR, field: 'reg_next', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('reg_status', 'eq', 'on')) }, title: 'По графику: {{row.reg_name}}, {{row.reg_place}}',
      steps: [
        task('jpl_ask', desk, 'назначает выезд по графику: {{row.reg_name}}, {{row.reg_place}}, {{row.reg_phone}}. День {{row.reg_next}}, время обычно: {{row.reg_time}}', workdays(1), [
          field('jpl_said', 'Что решили', 'list', { ...must, options: [choice('go', 'Едем', 'green'), choice('skip', 'В этот раз пропускаем', 'gold'), choice('pause', 'Пауза', 'blue'), choice('off', 'Больше не нужно', 'slate')] }),
          ...trip('jpl', { who: 'row.reg_who', service: 'row.reg_service' }, onlyFor('jpl_said', 'go')),
        ], { late: 'lead' }),
        condition('jpl_what', 'Что решили?',
          branch('jpl_go', 'Едем', all(when('data.jpl_said', 'eq', 'go')),
            record('jpl_move', 'update', REGULAR, 'source', { reg_next: { expr: 'плюсдней({data.jpl_at}; {row.reg_every})' }, reg_who: ref('data.jpl_who') }),
            record('jpl_card', 'create', JOBS, 'source', {
              job_name: ref('row.reg_name'), job_client: ref('row.reg_client'), job_service: ref('data.jpl_service'), job_place: ref('row.reg_place'), job_phone: ref('row.reg_phone'), job_entry: ref('row.reg_entry'), job_need: ref('row.reg_need'), job_who: ref('data.jpl_who'), job_at: ref('data.jpl_at'),
              job_status: val('sure'), job_plan: ref('step.jpl_move.rowId'),
            }),
            notify('jpl_tell', { kind: 'ref', ref: 'data.jpl_who' }, 'Новый выезд: {{row.reg_name}}, {{row.reg_place}}, {{data.jpl_at}}')),
          branch('jpl_skip', 'В этот раз пропускаем', all(when('data.jpl_said', 'eq', 'skip')), record('jpl_next', 'update', REGULAR, 'source', { reg_next: { expr: 'если(плюсдней({row.reg_next}; {row.reg_every}) > сегодня(); плюсдней({row.reg_next}; {row.reg_every}); плюсдней(сегодня(); {row.reg_every}))' } })),
          branch('jpl_pause', 'Пауза', all(when('data.jpl_said', 'eq', 'pause')), record('jpl_wait', 'update', REGULAR, 'source', { reg_status: val('pause'), reg_next: CLEAR })),
          branch('jpl_off', 'Больше не нужно', null, record('jpl_stop', 'update', REGULAR, 'source', { reg_status: val('off'), reg_next: CLEAR }))),
      ],
    }),
  }, bases),
  ...tuned(clientRecipes({ asks: 'dispatcher', after: 120, next: false, busy: 'job_ahead', text: 'Здравствуйте! Давно у вас не были. Если нужна наша помощь, ответьте на это сообщение, и мы подберём удобное время.' }), bases, 'client_back'),
  ...tuned(moneyRecipes({ asks: 'dispatcher' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const trips = (id: string, title: string, columns: string[], calendar: 'day' | 'week' = 'day'): Block => ({ id, kind: 'base', width: 'full', title, baseId: JOBS, view: 'calendar', calendar, processId: 'processes.crew_new', field: 'job_at', columns, filter: only(is('job_status', 'ne', 'cancel')) });
const list = (id: string, title: string, baseId: string, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter });

export const fieldService: Builtin = {
  id: 'field_service', icon: 'map-pin', name: 'Мастера на выезд и уборка',
  about: 'Все выезды в одном календаре: адрес, время, кто едет. Клиент вызывает мастера сам по ссылке, накануне получает напоминание, а мастер прикладывает фото до и после. Постоянные выезды система предлагает по графику.',
  group: 'craft', words: 'сантехник электрик кондиционер котёл сплит клининг уборщица горничная химчистка окна мытьё дезинсекция тараканы домофон видеонаблюдение муж на час бытовая техника установка обслуживание вызов',
  fits: ['Сантехники и электрики', 'Мастер на час', 'Уборка квартир и офисов', 'Химчистка мебели', 'Кондиционеры и котлы', 'Обработка от насекомых', 'Установка и обслуживание техники'],
  lacks: 'Места мастера на карте, маршрутов и работы без интернета здесь нет. Материалы со склада сами не списываются. Допуски на газ, лифты и сигнализацию у каждой страны свои: их проверяете вы.', later: ['telegram', 'site', 'mail'],
  examples: {
    price_list: [
      { sv_name: 'Вызов мастера и осмотр', sv_minutes: 60 }, { sv_name: 'Мелкий ремонт по дому', sv_minutes: 120 }, { sv_name: 'Сантехника: течь, засор, смеситель', sv_minutes: 90 }, { sv_name: 'Электрика: розетка, свет, щиток', sv_minutes: 60 },
      { sv_name: 'Чистка кондиционера', sv_minutes: 90 }, { sv_name: 'Уборка квартиры', sv_minutes: 180 }, { sv_name: 'Генеральная уборка', sv_minutes: 360 }, { sv_name: 'Мытьё окон', sv_minutes: 120 }, { sv_name: 'Химчистка дивана', sv_minutes: 120 },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner', 'dispatcher'], 'debts'), ...seen(['owner'], 'paid', 'from'),
        { name: 'Выезды по мастерам', about: 'Сколько выездов сделал каждый в этом месяце, на какую сумму и сколько раз пришлось ехать снова', roles: ['owner'], config: report('base', JOBS, { view: 'rating', compare: 'prev', period: period('month', 'job_at'), groups: [by('job_who')], measures: [amount('done', 'Сделано', only(is('job_status', 'eq', 'done'))), calc('sum', 'На сумму', 'sum', 'job_sum')] }) },
        { name: 'Чем закончились выезды', about: 'Сделано, отменили или нужен ещё выезд: за последние 30 дней', roles: ['owner', 'dispatcher'], config: report('base', JOBS, { view: 'shares', period: period('days30'), groups: [by('job_status')], measures: [amount('n', 'Выездов')] }) },
      ],
      sections: [
        {
          name: 'Диспетчерская', icon: 'calendar', roles: ['dispatcher'],
          blocks: [tasks, start('Начать', 'crew_new'), trips('day', 'Кто куда едет', ['job_name', 'job_place', 'job_who', 'job_status']), list('again', 'Нужен ещё выезд', JOBS, ['job_name', 'job_place', 'job_phone', 'job_did', 'job_was'], only(is('job_status', 'eq', 'more'))), list('purse', 'Деньги ещё у мастеров', JOBS, ['job_name', 'job_who', 'job_sum', 'job_at', 'job_cash'], only(is('job_cash', 'eq', 'his'))), owe],
        },
        { name: 'Мои выезды', icon: 'map-pin', roles: ['master'], blocks: [trips('day', 'Куда ехать', ['job_name', 'job_place', 'job_phone', 'job_status'], 'week'), tasks] },
        {
          name: 'Выезды в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            income, show('done', 'third', 'Выездов сделано за месяц', report('base', JOBS, { view: 'number', compare: 'prev', period: period('month', 'job_at'), filter: only(is('job_status', 'eq', 'done')), measures: [amount('n', 'Выездов')] })),
            show('steady', 'third', 'Постоянных клиентов', report('base', REGULAR, { view: 'number', period: period('all'), filter: only(is('reg_status', 'eq', 'on')), measures: [amount('n', 'Клиентов')] })),
            trips('day', 'Кто куда едет', ['job_name', 'job_place', 'job_who', 'job_status']), show('debts', 'half', 'Кто должен', REPORTS.debts.config), tasks,
            list('regular', 'Постоянные выезды', REGULAR, ['reg_name', 'reg_client', 'reg_place', 'reg_every', 'reg_next', 'reg_who', 'reg_status']),
            list('prices', 'Услуги: цены и время', SERVICES, ['sv_name', 'sv_price', 'sv_minutes', 'sv_open']),
            text('begin', '# С чего начать\n- **Услуги.** В списке примеры из разных дел. Удалите лишние, остальным впишите цены и минуты. Отметьте «Показывать клиентам» у тех, на которые можно вызвать мастера самим.\n- **Люди.** Дайте мастерам и уборщикам роль «Мастер», иначе клиент по ссылке не увидит свободного времени.\n- **Постоянные клиенты.** Впишите их в «Постоянные выезды» с датой следующего выезда.\n- **Ссылка.** Адрес формы лежит в процессе «Вызвать мастера по ссылке».\n- **Деньги.** Мастер взял оплату на месте? Выезд стоит в списке «Деньги ещё у мастеров», пока диспетчер не поставит «Сдал вам».'),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'jobs', 'clients', 'payments'), inbox: INBOX, processes: flows(),
      roles: { dispatcher: { name: 'Диспетчер', color: 'orange', about: 'Принимает вызовы, назначает мастеров и следит за оплатой', hireable: true }, master: { ...ROLES.master, about: 'Ездит к клиентам, отчитывается с фото' }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'К кому ездим и как связаться'), price_list: serviceBase(bases.price_list), payments: paymentBase(bases.payments),
        field_jobs: { ...base('Выезды', 'map-pin', 'Куда, когда и кто едет, что сделано', jobs), views: { ...calendar('job_at', 'day'), ...board('job_status') } }, regular_jobs: { ...base('Постоянные выезды', 'repeat', 'К кому ездим по графику и когда следующий раз', regular), views: calendar('reg_next') },
      },
      rights: {
        dispatcher: { ...v.rights('dispatcher'), inbox: 'all', kinds: { visits: run('all'), jobs: run('all'), clients: run('own'), payments: run('own') }, bases: { clients: work, price_list: look, field_jobs: { ...work, reveal: 'all' }, regular_jobs: { ...work, reveal: 'all' }, payments: { ...work, readonly: ['pm_booked'] } } },
        // Адрес, телефон на месте и код мастер видит только у своих выездов. Цен и карточек клиентов у него нет.
        master: { ...v.rights('master'), bases: { field_jobs: { ...look, view: 'own', reveal: 'own', hidden: ['job_client', 'job_sum', 'job_cash', 'job_plan'] } } },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: BOSS, kinds: { visits: lead, jobs: lead, clients: lead, payments: lead }, bases: { clients: keep, price_list: keep, field_jobs: keep, regular_jobs: keep, payments: keep, staff: look } },
      },
    };
  },
};
