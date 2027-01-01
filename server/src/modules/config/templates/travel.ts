// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Туристическое агентство. Поездка держится на датах: когда связаться, оплатить туроператору, вылет и возвращение. По каждой приходит своя задача.
import type { Condition, FieldDef, Filter } from '@crm/shared/fields';
import type { FormField, Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, condition, end, field, money, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { callOff, mineOr, moneyRecipes } from '../recipes/money.ts';
import { aboutUs, aboutUsSet, byHand, byRole, callMe, inquiry, whoIs } from '../recipes/pipeline.ts';
import { notToday, onDate, tell, unless } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { ACCOUNT, base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const TRIPS = 'bases.tours';
const REASONS = [choice('price', 'Дорого', 'gold'), choice('other', 'Купили у других', 'red'), choice('silent', 'Не дозвонились', 'slate'), choice('moved', 'Перенесли отпуск', 'violet'), choice('wrong', 'Не подошли варианты', 'teal'), choice('ill', 'Не смогли поехать', 'pink')];
const lost = all(when('tr_stage', 'eq', 'lost'));
const seeks = all(when('tr_stage', 'in', ['new', 'pick']));
/** Поездка ещё идёт: этих туристов новым отпуском не тревожат. */
const LIVE = ['new', 'pick', 'book', 'booked', 'ready'];

const tourists = clients(
  client.from, client.agree, client.last, client.born,
  field('tv_latin', 'Имя как в паспорте', 'text', { personal: true }), field('tv_pass', 'Паспорт действует до', 'date', { personal: true }), field('tv_scan', 'Фото паспорта', 'file', { personal: true }), field('tv_love', 'Что любит', 'long', { hint: 'Море или горы, питание, перелёт, с кем ездит' }),
  field('tv_active', 'Поездок в работе', 'rollup', { linkBaseId: TRIPS, via: 'tr_client', op: 'count', where: all(when('tr_stage', 'in', LIVE)), partial: true, hint: 'Считается само' }),
);
const trips: FieldDef[] = [
  field('tr_name', 'Поездка', 'text', { ...must, hint: 'Например, море в июне, семья Ли' }), field('tr_client', 'Заказчик', 'link', { linkBaseId: CLIENTS }),
  field('tr_stage', 'Этап', 'list', { initial: { value: 'new' }, options: [choice('new', 'Новая', 'slate'), choice('pick', 'Подбираем', 'gold'), choice('book', 'Бронируем', 'blue'), choice('booked', 'Забронирована', 'teal'), choice('ready', 'Документы у туриста', 'green'), choice('back', 'Вернулись', 'violet'), choice('lost', 'Отказ', 'red')] }),
  field('tr_need', 'Пожелания', 'long'), field('tr_people', 'Сколько человек', 'number'), field('tr_day', 'Когда связаться', 'date', { showWhen: seeks, requiredWhen: all(when('tr_stage', 'eq', 'pick')), hint: 'В этот день придёт задача' }),
  field('tr_who', 'Кто едет', 'link', { linkBaseId: CLIENTS, hint: 'У каждого туриста своя карточка с паспортом' }), field('tr_out', 'Вылет', 'date', { hint: 'Или день, когда поездка начинается' }), field('tr_back', 'Возвращение', 'date'),
  field('tr_partner', 'Туроператор', 'text'), field('tr_price', 'Цена для туриста', 'money'), field('tr_cost', 'Платим туроператору', 'money'), field('tr_gain', 'Наш доход', 'formula', { resultType: 'money', expr: '{tr_price} - {tr_cost}' }),
  field('tr_pay', 'Оплатить туроператору до', 'date'), field('tr_paid', 'Туроператору оплачено', 'bool', { hint: 'Ставит процесс, когда расход записан в финансы' }),
  field('tr_got', 'Турист заплатил', 'rollup', { linkBaseId: PAYMENTS, via: 'tr_of', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')), partial: true }),
  field('tr_gave', 'Вернули туристу', 'money', { showWhen: lost, hint: 'Ставит процесс «Поездка отменена»' }),
  field('tr_first', 'Первый паспорт кончается', 'rollup', { via: 'tr_who', op: 'min', of: 'tv_pass', partial: true }), field('tr_blank', 'Без срока паспорта', 'rollup', { via: 'tr_who', op: 'count', where: all(when('tv_pass', 'empty')), partial: true, hint: 'У скольких туристов срок не вписан' }),
  field('tr_why', 'Почему отказ', 'list', { showWhen: lost, requiredWhen: lost, options: REASONS }), field('tr_feel', 'Как прошла поездка', 'long'), field('tr_lead', 'Кто ведёт', 'user', { owner: true, initial: { ref: 'me' } }),
];
const bills = payments(field('tr_of', 'Поездка', 'link', { linkBaseId: TRIPS }));
const bases: Record<string, FieldDef[]> = { clients: tourists, trips, payments: bills };
const manager = { kind: 'ref', ref: 'row.@owner', otherwise: byRole('manager') } as const;
const asked = (id: string): FormField[] => [field(`${id}_where`, 'Куда хочется', 'text', must), field(`${id}_when`, 'Когда и на сколько', 'text'), field(`${id}_people`, 'Сколько человек', 'number'), field(`${id}_need`, 'Пожелания', 'long', { hint: 'Бюджет, отель, питание, возраст детей' })];
const wish = (id: string) => ({ tr_people: ref(`data.${id}_people`), tr_need: { expr: `текст(если(пусто({data.${id}_when}); ""; текст({data.${id}_when}; ". ")); {data.${id}_need})` } });
/** Что турист платит нам: предоплата и остаток. */
const bill = (id: string, what: string, sum: string, more: Parameters<typeof record>[4]): Step => ({
  ...record(id, 'create', PAYMENTS, 'source', { pm_what: { expr: `текст("${what}: "; {row.tr_name})` }, pm_client: ref('row.tr_client'), tr_of: ref('step.tb_save.rowId'), pm_sum: ref(sum), ...more }), owner: { kind: 'ref', ref: 'row.@owner', otherwise: starter },
});
/** Эти поля нужны, только когда поездку собирает туроператор, а паспорта, только когда их проверяют. */
const firm = { showWhen: all(when('tb_via', 'eq', 'firm')), requiredWhen: all(when('tb_via', 'eq', 'firm')) };
const checked = all(when('tb_check', 'eq', true));
const again = { tr_stage: val('pick'), tr_day: { expr: 'плюсдней(сегодня(); 1)' } };

const flows = () => ({
  trip_lead: process({
    group: null, name: 'Заявка на поездку', about: 'Турист пишет, куда и когда хочет. Заявку сразу получает менеджер, на звонок даётся рабочий час. Кто ездил с вами раньше, попадёт к своему менеджеру.', icon: 'inbox', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Заявка: {{data.tl_where}}, {{data.tl_name}}', form: [...callMe('tl'), ...asked('tl'), ...aboutUs('tl')],
      steps: inquiry('tl', {
        base: TRIPS, client: 'tr_client', asks: 'manager', set: { tr_name: { expr: 'текст({data.tl_where}; ": "; {data.tl_name})' }, tr_stage: val('new'), ...wish('tl') }, person: aboutUsSet('tl'), action: 'звонит по заявке: {{data.tl_name}}, {{data.tl_phone}}. {{data.tl_where}}. {{data.tl_need}}',
        talk: { label: 'Поговорили, подбираем', form: [field('tl_day', 'Когда отправить варианты', 'date', { ...must, hint: 'В этот день придёт задача' })], set: { tr_stage: val('pick'), tr_day: ref('data.tl_day') } },
        lost: { options: REASONS, silent: 'silent', set: (why) => ({ tr_stage: val('lost'), tr_why: why }) },
      }),
    }),
  }, bases),
  trip_new: process({
    group: null, name: 'Новая поездка', about: 'Турист позвонил или пришёл в офис: поездка заведена вместе с днём, когда отправить варианты. Второй карточки на того же туриста не будет.', icon: 'plane', kind: 'sales',
    def: def({
      title: 'Новая поездка: {{data.tc_where}}', form: [...whoIs('tc'), ...asked('tc'), field('tc_day', 'Когда отправить варианты', 'date', { ...must, hint: 'В этот день придёт задача' })],
      steps: byHand('tc', { base: TRIPS, client: 'tr_client', set: { tr_name: { expr: 'текст({data.tc_where}; ": "; если(пусто({data.tc_name}); {data.tc_client.cl_name}; {data.tc_name}))' }, tr_stage: val('pick'), tr_day: ref('data.tc_day'), ...wish('tc') } }),
    }),
  }, bases),
  trip_next: process({
    group: null, name: 'Варианты и ответ туриста', about: 'В назначенный день менеджер отправляет варианты или спрашивает, что решили. Думают? Система напомнит снова. Выбрали? Сразу начинается бронь.', icon: 'clock', kind: 'sales',
    def: onDate('tn', {
      base: TRIPS, field: 'tr_day', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', open: [when('tr_stage', 'in', ['new', 'pick'])], title: 'Варианты для туриста: {{row.tr_name}}', who: manager, ask: 'отправляет варианты или узнаёт, что выбрали: {{row.tr_name}}. {{row.tr_need}}', question: ['Что решил турист', 'Что решил турист?'],
      next: { id: 'next', label: 'Думает или ждёт другие варианты', color: 'gold', day: 'Когда связаться снова', set: { tr_stage: val('pick'), tr_day: notToday('data.tn_day') } },
      ends: [{ id: 'book', label: 'Выбрал, бронируем', color: 'green', set: { tr_stage: val('book') } }, { id: 'lost', label: 'Отказ', color: 'red', form: [field('tn_why', 'Почему отказ', 'list', { ...must, options: REASONS })], set: { tr_stage: val('lost'), tr_why: ref('data.tn_why') } }],
    }),
  }, bases),
  trip_book: process({
    group: null, name: 'Бронь и график оплат', about: 'Менеджер вписывает туристов, даты и цены. Система проверяет сроки паспортов до оплаты, а не в аэропорту. Бронь подтвердили, и предоплата с остатком сами встают в «Оплаты».', icon: 'badge-check', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: TRIPS, on: 'change', filter: all(when('tr_stage', 'eq', 'book')) }, title: 'Бронь: {{row.tr_name}}',
      steps: [
        task('tb_fill', manager, 'вписывает, что бронируем: {{row.tr_name}}', workdays(1), [
          field('tb_via', 'Кто организует поездку', 'list', { ...must, default: val('firm'), options: [choice('firm', 'Туроператор', 'blue'), choice('own', 'Мы сами', 'green')] }), field('tb_check', 'Проверить сроки паспортов', 'bool', { default: val(true), hint: 'Для экскурсии по городу это не нужно' }),
          field('tb_who', 'Кто едет', 'link', { ...must, linkBaseId: CLIENTS, default: ref('row.tr_who'), hint: 'Все туристы. Срок паспорта впишите в карточке каждого' }), field('tb_out', 'Вылет', 'date', { ...must, default: ref('row.tr_out') }), field('tb_back', 'Возвращение', 'date', { ...must, default: ref('row.tr_back') }),
          field('tb_price', 'Цена для туриста', 'money', { ...must, default: ref('row.tr_price') }), field('tb_partner', 'Туроператор', 'text', { ...firm, default: ref('row.tr_partner') }), field('tb_cost', 'Платим туроператору', 'money', { ...firm, default: ref('row.tr_cost') }), field('tb_pay', 'Оплатить туроператору до', 'date', firm),
          field('tb_months', 'Запас после возвращения, месяцев', 'number', { showWhen: checked, requiredWhen: checked, default: val(6), hint: 'Сколько ещё должен действовать паспорт. Это решает страна поездки: проверьте её правила' }),
        ], { late: 'lead' }),
        record('tb_save', 'update', TRIPS, 'source', { tr_who: ref('data.tb_who'), tr_out: ref('data.tb_out'), tr_back: ref('data.tb_back'), tr_partner: ref('data.tb_partner'), tr_price: ref('data.tb_price'), tr_cost: ref('data.tb_cost'), tr_pay: ref('data.tb_pay') }),
        { id: 'tb_need_step', kind: 'calc', field: field('tb_need', 'Нужный срок', 'date'), expr: 'плюсмесяцев({data.tb_back}; {data.tb_months})' },
        condition('tb_pass', 'Паспорта подходят?',
          branch('tb_bad', 'Нет', { match: 'all', items: [when('data.tb_check', 'eq', true), any(when('row.tr_blank', 'gt', 0), when('row.tr_first', 'lt', { ref: 'data.tb_need' }))] },
            task('tb_look', manager, 'проверяет паспорта: нужны до {{data.tb_need}}. Срок не вписан: {{row.tr_blank}}, первый кончается: {{row.tr_first}}. {{row.tr_name}}', workdays(1), [
              field('tb_fine', 'Что с паспортами', 'list', { ...must, options: [choice('again', 'Сроки вписаны, проверить ещё раз', 'blue'), choice('allow', 'С такими паспортами пустят', 'green'), choice('stop', 'Пока не бронируем', 'red')] }),
            ], { late: 'lead' }),
            condition('tb_which', 'Что с паспортами?',
              branch('tb_again', 'Проверить ещё раз', all(when('data.tb_fine', 'eq', 'again')), back('tb_recheck', 'tb_need_step')),
              branch('tb_stop', 'Пока не бронируем', all(when('data.tb_fine', 'eq', 'stop')), record('tb_pause', 'update', TRIPS, 'source', again), end('tb_paused', 'Бронь отложили из-за паспортов')),
              branch('tb_allow', 'Пустят', null))),
          branch('tb_good', 'Да', null)),
        task('tb_ask', manager, 'бронирует и ждёт подтверждения: {{row.tr_name}}, цена {{data.tb_price}}. {{data.tb_note}}', workdays(2), [
          field('tb_yes', 'Бронь подтвердили?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет, подбираем другое', 'red')] }),
          field('tb_first', 'Предоплата', 'money', { showWhen: all(when('tb_yes', 'eq', 'yes')), requiredWhen: all(when('tb_yes', 'eq', 'yes')), hint: 'Не больше цены. Платят сразу всё? Впишите всю сумму' }),
          field('tb_how', 'Предоплату внесли?', 'list', { showWhen: all(when('tb_yes', 'eq', 'yes')), requiredWhen: all(when('tb_yes', 'eq', 'yes')), options: [choice('paid', 'Оплачено', 'green'), choice('wait', 'Ждём', 'gold')] }),
          field('tb_soon', 'Предоплата до', 'date', { showWhen: all(when('tb_yes', 'eq', 'yes'), when('tb_how', 'eq', 'wait')), requiredWhen: all(when('tb_yes', 'eq', 'yes'), when('tb_how', 'eq', 'wait')) }),
          field('tb_rest', 'Остаток до', 'date', { showWhen: all(when('tb_yes', 'eq', 'yes')), requiredWhen: all(when('tb_yes', 'eq', 'yes')), hint: 'Платите туроператору? Тогда раньше этого дня' }),
        ], { late: 'lead' }),
        condition('tb_sure', 'Бронь подтвердили?', branch('tb_no', 'Нет', all(when('data.tb_yes', 'eq', 'no')), record('tb_return', 'update', TRIPS, 'source', again), end('tb_other', 'Бронь не подтвердили, подбираем другое')), branch('tb_booked', 'Да', null)),
        { id: 'tb_left_step', kind: 'calc', field: field('tb_left', 'Остаток', 'money'), expr: '{data.tb_price} - {data.tb_first}' },
        condition('tb_sums', 'Суммы сходятся?',
          branch('tb_wrong', 'Нет', any(when('data.tb_left', 'lt', 0), when('data.tb_first', 'lt', 0)), { id: 'tb_note_step', kind: 'calc', field: field('tb_note', 'Подсказка', 'text'), expr: '"Предоплата больше цены, проверьте суммы."' }, back('tb_fix', 'tb_ask')), branch('tb_right', 'Да', null)),
        condition('tb_some', 'Есть предоплата?', branch('tb_some_yes', 'Да', all(when('data.tb_first', 'gt', 0)), bill('tb_bill1', 'Предоплата', 'data.tb_first', { pm_status: ref('data.tb_how'), pm_until: ref('data.tb_soon') })), branch('tb_some_no', 'Нет', null)),
        condition('tb_more', 'Есть остаток?', branch('tb_more_yes', 'Да', all(when('data.tb_left', 'gt', 0)), bill('tb_bill2', 'Остаток', 'data.tb_left', { pm_status: val('wait'), pm_until: ref('data.tb_rest') })), branch('tb_more_no', 'Нет', null)),
        // Подтверждения ждали дольше, чем думали, и день оплаты уже прошёл: платить нужно сегодня, иначе бронь снимут.
        record('tb_done', 'update', TRIPS, 'source', { tr_stage: val('booked'), tr_pay: { expr: 'если(пусто({data.tb_pay}); ""; если(дней(сегодня(); {data.tb_pay}) < 0; сегодня(); {data.tb_pay}))' } }),
      ],
    }),
  }, bases),
  trip_pay: process({
    group: null, name: 'Оплатить туроператору', about: 'За три дня до срока бухгалтер получает задачу оплатить. Турист заплатил не всё? Сначала менеджер собирает доплату. Бронь не снимут, а расход попадёт в финансы. Поездку отменили, и задача снимается.', icon: 'credit-card', kind: 'payments',
    def: def({
      start: { kind: 'date', baseId: TRIPS, field: 'tr_pay', shift: { n: 3, unit: 'day', dir: 'before' }, time: '09:00', missed: true, filter: all(when('tr_stage', 'in', ['booked', 'ready']), when('tr_paid', 'eq', false), when('tr_cost', 'gt', 0)) }, title: 'Оплатить туроператору: {{row.tr_name}}',
      steps: [unless('to_live', 'Поездку отменили', all(when('tr_stage', 'eq', 'lost')), [
        condition('to_short', 'Туристы заплатили достаточно?',
          branch('to_short_no', 'Нет', any(when('row.tr_got', 'empty'), when('row.tr_got', 'lt', { ref: 'row.tr_cost' })),
            task('to_get', manager, 'собирает доплату: туроператору нужно {{row.tr_cost}} до {{row.tr_pay}}, турист заплатил {{row.tr_got}}. {{row.tr_name}}', workdays(1), [field('to_said', 'Чем закончилось', 'list', { ...must, options: [choice('got', 'Турист доплатил', 'green'), choice('own', 'Платим из своих денег', 'gold'), choice('stop', 'Туроператору не платим', 'red')], hint: 'Оплату туриста отметьте в базе «Оплаты»' })], { late: 'lead' }),
            condition('to_what', 'Платим туроператору?', branch('to_stop', 'Нет', all(when('data.to_said', 'eq', 'stop')), notify('to_boss', role('owner'), 'Туроператору не платим, турист не доплатил: {{row.tr_name}}'), end('to_end', 'Туроператору не платим')), branch('to_go', 'Да', null))),
          branch('to_short_yes', 'Да', null)),
        task('to_do', role('accountant'), 'оплачивает туроператору {{row.tr_partner}}: {{row.tr_cost}} до {{row.tr_pay}}. {{row.tr_name}}', workdays(1), [field('to_sum', 'Сколько заплатили', 'money', { ...must, default: ref('row.tr_cost') }), field('to_doc', 'Подтверждение оплаты', 'file')], { late: 'lead' }),
        money('to_money', 'expense', 'categories.operators', ACCOUNT, ref('data.to_sum'), '{{row.tr_partner}}: {{row.tr_name}}'),
        record('to_mark', 'update', TRIPS, 'source', { tr_paid: val(true), tr_cost: ref('data.to_sum') }),
        notify('to_tell', manager, 'Туроператору оплачено: {{row.tr_name}}'),
      ], { then: [notify('to_drop', role('accountant'), 'Туроператору не платим, поездку отменили: {{row.tr_name}}'), end('to_off', 'Поездку отменили', 'ok')] })],
    }),
  }, bases),
  trip_out: process({
    group: null, name: 'Скоро вылет', about: 'За четыре дня до вылета менеджер собирает документы по списку, и они уходят туристу. Никто не улетит без билета и страховки.', icon: 'plane', kind: 'sales',
    def: def({
      start: { kind: 'date', baseId: TRIPS, field: 'tr_out', shift: { n: 4, unit: 'day', dir: 'before' }, time: '09:00', missed: true, filter: all(when('tr_stage', 'eq', 'booked')) }, title: 'Скоро вылет: {{row.tr_name}}, {{row.tr_out}}',
      steps: [
        task('td_make', manager, 'собирает документы к вылету {{row.tr_out}}: {{row.tr_name}}. Заплатили {{row.tr_got}} из {{row.tr_price}}', workdays(1), [
          field('td_list', 'Что готово', 'multi', { ...must, options: [choice('tickets', 'Билеты', 'blue'), choice('hotel', 'Отель и ваучер', 'teal'), choice('cover', 'Страховка', 'green'), choice('visa', 'Виза или разрешение на въезд', 'violet'), choice('memo', 'Памятка и телефон для связи', 'gold')], hint: 'Имена и даты сверьте с паспортами' }), field('td_files', 'Документы для туриста', 'file', must),
        ], { late: 'lead' }),
        { ...tell('td_say', 'row.tr_client', 'Здравствуйте! Скоро вылет: {{row.tr_out}}. Отправляем документы. Проверьте, пожалуйста, имена и даты. Есть вопросы? Ответьте на это сообщение.', task('td_give', manager, 'передаёт документы туристу: {{row.tr_name}}, вылет {{row.tr_out}}. Файлы лежат в этой заявке', workdays(1))), files: ['data.td_files'] } as Step,
        record('td_done', 'update', TRIPS, 'source', { tr_stage: val('ready') }),
      ],
    }),
  }, bases),
  trip_back: process({
    group: null, name: 'Туристы вернулись', about: 'На следующий день после возвращения менеджер спрашивает, как всё прошло, и записывает, что турист любит. Недовольный попадает к управляющему.', icon: 'star', kind: 'clients',
    def: def({
      start: { kind: 'date', baseId: TRIPS, field: 'tr_back', shift: { n: 1, unit: 'day', dir: 'after' }, time: '11:00', missed: true, filter: all(when('tr_stage', 'in', ['booked', 'ready'])) }, title: 'С возвращением: {{row.tr_name}}',
      steps: [
        record('te_mark_back', 'update', TRIPS, 'source', { tr_stage: val('back') }),
        condition('te_known', 'Заказчик указан?', branch('te_has', 'Да', all(when('row.tr_client', 'filled')), record('te_last', 'update', CLIENTS, 'ref:row.tr_client', { cl_last: ref('today') })), branch('te_none', 'Нет', null)),
        task('te_ask', manager, 'спрашивает, как прошла поездка: {{row.tr_name}}', workdays(2), [
          field('te_mark', 'Оценка', 'list', { ...must, options: [choice('good', 'Всё понравилось', 'green'), choice('fine', 'В целом хорошо', 'gold'), choice('bad', 'Недоволен', 'red')] }), field('te_text', 'Что рассказал турист', 'long'), field('te_love', 'Что запомнить на следующий раз', 'long', { hint: 'Попадёт в карточку туриста, в поле «Что любит»' }),
        ]),
        record('te_save', 'update', TRIPS, 'source', { tr_feel: ref('data.te_text') }),
        condition('te_note', 'Есть что запомнить?', branch('te_note_yes', 'Да', all(when('data.te_love', 'filled'), when('row.tr_client', 'filled')), record('te_keep', 'update', CLIENTS, 'ref:row.tr_client', { tv_love: { expr: 'текст(если(пусто({row.tr_client.tv_love}); ""; текст({row.tr_client.tv_love}; ". ")); {data.te_love})' } })), branch('te_note_no', 'Нет', null)),
        condition('te_bad', 'Турист недоволен?', branch('te_bad_yes', 'Да', all(when('data.te_mark', 'eq', 'bad')), task('te_fix', role('owner'), 'разбирается, что случилось в поездке: {{row.tr_name}}. {{data.te_text}}', workdays(1), [field('te_done', 'Что сделали', 'long', must)])), branch('te_bad_no', 'Нет', null)),
      ],
    }),
  }, bases),
  trip_off: process({
    group: null, name: 'Поездка отменена', about: 'Поставили «Отказ», и неоплаченные счета туриста закрываются сами: просить деньги за отменённую поездку никто не будет. Уже платил? Менеджер решает, сколько вернуть. Заплатили туроператору? Деньги просят назад и у него.', icon: 'circle-x', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: TRIPS, on: 'change', filter: all(when('tr_stage', 'eq', 'lost')) }, title: 'Поездка отменена: {{row.tr_name}}',
      steps: [
        record('tx_mark', 'update', TRIPS, 'source', { tr_stage: val('lost') }),
        { id: 'tx_both', kind: 'parallel', join: 'all', branches: [
          branch('tx_guest', 'Деньги туриста', null, ...callOff('tx', { bills: when('tr_of', 'has', { ref: 'step.tx_mark.rowId' }), base: TRIPS, gave: 'tr_gave', who: manager, pays: role('accountant'), says: { ask: 'решает, сколько вернуть клиенту: {{row.tr_name}}. Отменено, а у нас его {{data.tx_left}}. {{data.tx_note}}', give: 'возвращает клиенту {{data.tx_sum}}: {{row.tr_name}}', paid: 'Возврат: {{row.tr_name}}' } })),
          branch('tx_firm', 'Деньги у туроператора', null, condition('tx_sent', 'Туроператору уже заплатили?',
            branch('tx_sent_yes', 'Да', all(when('row.tr_paid', 'eq', true)),
              task('tx_ask', manager, 'договаривается о возврате с туроператором {{row.tr_partner}}: {{row.tr_name}}. Мы заплатили {{row.tr_cost}}', workdays(2), [field('tx_gets', 'Сколько вернёт туроператор', 'money', { ...must, hint: 'Ноль, если по условиям ничего' })], { late: 'lead' }),
              // Отметка снимается: если туриста забронируют снова, новому туроператору тоже нужно заплатить.
              record('tx_free', 'update', TRIPS, 'source', { tr_paid: val(false) }),
              condition('tx_gets_any', 'Туроператор что-то вернёт?', branch('tx_gets_yes', 'Да', all(when('data.tx_gets', 'gt', 0)), task('tx_wait', role('accountant'), 'ждёт возврат от туроператора {{row.tr_partner}}, {{data.tx_gets}}: {{row.tr_name}}', workdays(10), [field('tx_came', 'Деньги пришли', 'bool', { ...must, onlyYes: true })], { late: 'lead' }), money('tx_income', 'income', 'categories.prochie_dohody', ACCOUNT, ref('data.tx_gets'), 'Вернул туроператор {{row.tr_partner}}: {{row.tr_name}}')), branch('tx_gets_no', 'Нет', null))),
            branch('tx_sent_no', 'Нет', null))),
        ] },
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: mineOr('manager'), carry: ['tr_of'] }), bases, 'payment_in', 'payment_remind', 'payment_late', 'payment_some', 'payment_fix'),
  ...tuned(clientRecipes({ asks: mineOr('manager'), after: 270, next: false, busy: 'tv_active', text: 'Здравствуйте! Скоро пора думать о новом отпуске. Подобрать варианты с учётом того, что вам понравилось в прошлый раз? Просто ответьте на это сообщение.' }), bases, 'client_back'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', f: string | null, columns: string[], ...filter: (Condition | Filter)[]): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: f, columns, filter: { match: 'all', items: filter } });
const booked = is('tr_stage', 'in', ['booked', 'ready', 'back']);

export const travel: Builtin = {
  id: 'travel', icon: 'plane', name: 'Туристическое агентство',
  about: 'Поездка от заявки до возвращения, и каждая дата под присмотром: когда отправить варианты, до какого дня доплатить, когда платить туроператору, вылет и срок паспорта. Через несколько месяцев система напомнит предложить следующий отпуск.',
  group: 'travel', words: 'турагентство туризм туры турфирма отпуск путёвки экскурсии путешествия вылет отель круиз паломничество виза туроператор', fits: ['Авторские туры', 'Экскурсии под заказ', 'Паломнические поездки', 'Туры для компаний'],
  lacks: 'Поиска туров, цен туроператоров и покупки билетов здесь нет: вы подбираете там, где привыкли, а сюда вписываете выбранное. Группы на одну дату, где заканчиваются места, здесь тоже нет: для них возьмите из каталога процесс «Запись на мероприятие». Процент менеджерам сам не начисляется: правило вы включаете в разделе «Мотивация». Договор и обязательные документы своей страны вы готовите сами.', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Доход с поездок', about: 'Сколько остаётся агентству после оплаты туроператорам, по месяцам вылета', roles: ['owner'], config: report('base', TRIPS, { view: 'bars', period: period('year', 'tr_out'), filter: only(booked), groups: [by('tr_out', 'month')], measures: [calc('gain', 'Наш доход', 'sum', 'tr_gain'), count('n', 'Поездок')] }) },
        { name: 'Поездки по менеджерам', about: 'Сколько заявок каждый довёл до поездки за квартал и сколько потерял', roles: ['owner'], config: report('base', TRIPS, { view: 'rating', compare: 'prev', period: period('quarter'), groups: [by('tr_lead')], measures: [count('sold', 'Забронировано', only(booked)), count('lost', 'Отказов', only(is('tr_stage', 'eq', 'lost')), 'down'), calc('gain', 'Наш доход', 'sum', 'tr_gain', only(booked))] }) },
        { name: 'Почему отказываются от поездок', about: 'Причины отказов за последние 90 дней', roles: ['manager', 'owner'], config: report('base', TRIPS, { view: 'shares', period: period('days90'), filter: only(is('tr_stage', 'eq', 'lost')), groups: [by('tr_why')], measures: [count('n', 'Заявок', undefined, 'down')] }) },
        ...seen(['owner', 'accountant'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Мои поездки', icon: 'plane', roles: ['manager'],
          blocks: [
            tasks, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.trip_new'] },
            rows('board', 'Поездки по этапам', TRIPS, 'board', 'tr_stage', ['tr_name', 'tr_day', 'tr_out', 'tr_price'], is('tr_stage', 'in', LIVE)), rows('days', 'Вылеты', TRIPS, 'calendar', 'tr_out', ['tr_name', 'tr_stage'], is('tr_stage', 'in', ['booked', 'ready'])),
          ],
        },
        {
          name: 'Счета туроператоров', icon: 'credit-card', roles: ['accountant'],
          blocks: [
            tasks, show('wait', 'half', 'Ждём от туристов', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), measures: [calc('sum', 'Ждём', 'sum', 'pm_sum')] })),
            rows('pay', 'Нужно оплатить туроператорам', TRIPS, 'table', null, ['tr_name', 'tr_partner', 'tr_cost', 'tr_got', 'tr_pay'], is('tr_stage', 'in', ['booked', 'ready']), is('tr_paid', 'eq', false)), rows('bills', 'Оплаты туристов', PAYMENTS, 'table', null, ['pm_what', 'pm_client', 'pm_sum', 'pm_until', 'pm_status'], is('pm_status', 'in', ['wait', 'late'])),
          ],
        },
        {
          name: 'Турагентство сегодня', icon: 'plane', roles: ['owner'],
          blocks: [
            tasks, show('fresh', 'half', 'Новые заявки без ответа', report('base', TRIPS, { view: 'number', period: period('all'), filter: only(is('tr_stage', 'eq', 'new')), measures: [count('n', 'Заявок', undefined, 'down')] })),
            show('month', 'half', 'Доход с поездок этого месяца', report('base', TRIPS, { view: 'number', compare: 'prev', period: period('month', 'tr_out'), filter: only(booked), measures: [calc('gain', 'Наш доход', 'sum', 'tr_gain')] })), show('wait', 'half', 'Ждём от туристов', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), measures: [calc('sum', 'Ждём', 'sum', 'pm_sum')] })),
            rows('pay', 'Оплатить туроператорам на этой неделе', TRIPS, 'table', null, ['tr_name', 'tr_partner', 'tr_cost', 'tr_got', 'tr_pay', 'tr_lead'], is('tr_stage', 'in', ['booked', 'ready']), is('tr_paid', 'eq', false), any(when('tr_pay', 'soon', 7), when('tr_pay', 'lt', { ref: 'today' }))),
            rows('out', 'Вылетают в ближайшие семь дней', TRIPS, 'table', null, ['tr_name', 'tr_out', 'tr_stage', 'tr_lead'], is('tr_stage', 'in', ['booked', 'ready']), is('tr_out', 'soon', 7)),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, ...categories('service', 'refunds'), operators: { name: 'Оплата туроператорам', kind: 'expense' } }, kinds: kinds('sales', 'clients', 'payments'), roles: roles('manager', 'accountant', 'owner'),
      bases: {
        ...CORE.bases, clients: clientBase(tourists, 'Туристы: у каждого своя карточка, в том числе у детей'),
        tours: { ...base('Поездки', 'plane', 'Куда, когда, кто едет, сколько стоит и что уже оплачено', trips), views: { po_etapam: { name: 'По этапам', type: 'board', config: { sort: [], columns: [], boardField: 'tr_stage' } }, vylety: { name: 'Вылеты', type: 'calendar', config: { sort: [], columns: [], dateField: 'tr_out' } } } },
        payments: paymentBase(bills),
      },
      inbox: INBOX, processes: flows(),
      rights: {
        // Паспорта и даты рождения открывает право на личные данные, а строки менеджер видит только свои.
        manager: { ...v.rights('manager'), inbox: 'own', caps: ['personal'], bases: { clients: own, tours: own, payments: own }, kinds: { sales: run('own'), clients: run('own'), payments: run('own') } },
        accountant: { ...v.rights('accountant'), caps: ['finance_view', 'finance_operate'], bases: { clients: nameOnly, tours: look, payments: work }, kinds: { payments: run('own') } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal'],
          bases: { clients: keep, tours: keep, payments: keep, staff: look }, kinds: { sales: lead, clients: lead, payments: lead },
        },
      },
    };
  },
};
