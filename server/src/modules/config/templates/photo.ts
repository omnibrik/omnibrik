// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Фотограф и видеограф. Съёмка идёт от заявки до готовых фото: предоплата, напоминание, отбор, обработка к сроку, остаток оплаты и отдача. Снимки лежат в облаке, здесь ссылки на них.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, FormField, Operand, ProcessDef, Step } from '@crm/shared/process';
import { calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot } from '@crm/shared/slots';
import { all, branch, choice, CLEAR, condition, end, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { holdFlow, payFor, wasHere } from '../recipes/bookings.ts';
import { tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { workHours } from '../recipes/fixing.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { askPay, count, dropPay, onlyFor, pause, REFUSED, someone } from '../recipes/orders.ts';
import { aboutUs, aboutUsSet, byHand, callMe, inquiry, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, tell } from '../recipes/steps.ts';
import { reply } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, PAYMENTS, payments, seen, service, serviceBase, SERVICES, services } from './common.ts';
import { owe } from './front.ts';
import { base, CORE, keep, lead, look, process, role, views, type Builtin } from './kit.ts';

const SHOOTS = 'bases.shoots';
const me: Executor = role('photographer');
const D = { base: SHOOTS, key: 'sht', desk: me };

const people = clients(client.from, client.agree, client.last);
const kindsOf = services(service.open, service.prep, field('pho_count', 'Сколько готовых фото', 'number'), field('pho_days', 'Готово через, дней', 'number', { hint: 'По этому числу ставится срок обработки. Пусто: две недели' }));
const shoots: FieldDef[] = [
  field('sht_name', 'Съёмка', 'text', { ...must, hint: 'Например, «Семейная: Анна»' }), field('sht_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('sht_service', 'Что снимаем', 'link', { linkBaseId: SERVICES }),
  field('sht_at', 'Когда', 'datetime', { slot: { ...newSlot(), service: 'sht_service', serviceMinutes: 'sv_minutes', gap: 30, step: 30, ahead: 365, notice: 0, cancel: null, holidays: false, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '08:00', to: '21:00' }] } }), field('sht_where', 'Где', 'text'),
  field('sht_status', 'Статус', 'list', {
    initial: { value: 'new' },
    options: [choice('new', 'Заявка', 'slate'), choice('hold', 'Ждём предоплату', 'gold'), choice('sure', 'Назначена', 'blue'), choice('pick', 'Клиент выбирает', 'violet'), choice('edit', 'Обработка', 'orange'), choice('ready', 'Готово, ждём оплату', 'teal'), choice('done', 'Отдано', 'green'), choice('cancel', 'Отменена', 'red')],
  }),
  field('sht_sum', 'Сумма', 'money'), field('sht_pre', 'Предоплата', 'money'), field('sht_hold', 'Ждём предоплату до', 'date'),
  field('sht_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'sht_pay', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('sht_left', 'Осталось заплатить', 'formula', { resultType: 'money', expr: '{sht_sum} - {sht_paid}' }),
  field('sht_raw', 'Ссылка для отбора', 'url'), field('sht_picked', 'Что выбрал клиент', 'long'), field('sht_who', 'Кто обрабатывает', 'user', { hint: 'Пусто: вы сами' }), field('sht_due', 'Отдать до', 'date', { hint: 'Ставит процесс, когда началась обработка' }), field('sht_link', 'Ссылка на готовое', 'url'),
  field('sht_public', 'Можно публиковать', 'bool', { hint: 'Клиент разрешил показывать снимки в портфолио и соцсетях' }), field('sht_was', 'На какое время было', 'datetime', { hint: 'Ставит отмена: само время снова свободно' }), field('sht_why', 'Почему отменили', 'list', { options: REFUSED, showWhen: all(when('sht_status', 'eq', 'cancel')) }), field('sht_note', 'Пожелания', 'long'),
];
const bases: Record<string, FieldDef[]> = { clients: people, price_list: kindsOf, shoots, payments: payments(payFor(D, 'За какую съёмку')) };

const set = (id: string, to: Record<string, Operand | typeof CLEAR>): Step => record(id, 'update', SHOOTS, 'source', to);
const self = (id: string): Step => ({ id, kind: 'record', op: 'find', baseId: SHOOTS, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] });
const on = (status: string): ProcessDef['start'] => ({ kind: 'row', baseId: SHOOTS, on: 'change', filter: all(when('sht_status', 'eq', status)) });
/** what: поле этой же формы, где выбрана съёмка. */
const slot = (what: string) => ({ slot: { ...newSlot(), same: `${SHOOTS}.sht_at`, service: what } });
/** О чём договариваются в любом случае: день, место, сумма и предоплата. */
const deal = (id: string, what: string, more: Partial<FormField> = {}): FormField[] => [
  field(`${id}_at`, 'Когда съёмка', 'datetime', { ...must, ...slot(what) }), field(`${id}_where`, 'Где', 'text', more), field(`${id}_sum`, 'Сумма', 'money', { hint: 'Пусто: цена услуги' }), field(`${id}_pre`, 'Предоплата', 'money', { hint: 'Пусто: съёмка назначена без предоплаты' }),
  field(`${id}_until`, 'Ждём предоплату до', 'date', { showWhen: all(when(`${id}_pre`, 'filled')), default: { expr: 'плюсдней(сегодня(); 2)' } }),
];
const dealSet = (id: string, what: string): Record<string, Operand> => ({ sht_service: ref(`data.${what}`), sht_at: ref(`data.${id}_at`), sht_where: ref(`data.${id}_where`), sht_sum: { expr: `если(пусто({data.${id}_sum}); {data.${what}.sv_price}; {data.${id}_sum})` }, sht_pre: ref(`data.${id}_pre`), sht_hold: ref(`data.${id}_until`) });
const settle = (id: string, card: string, n: number | string = ''): Step => {
  const to = (key: string, x: string) => record(`${id}_${key}${n}`, 'update', SHOOTS, card, { sht_status: val(x) });
  return condition(`${id}_wait${n}`, 'Нужна предоплата?', branch(`${id}_wait${n}_yes`, 'Да', all(when(`data.${id}_pre`, 'gt', 0)), to('hold', 'hold')), branch(`${id}_wait${n}_no`, 'Нет', null, to('sure', 'sure')));
};
const wants = (id: string, outside: boolean) => field(`${id}_service`, 'Что снимаем', 'link', { ...must, linkBaseId: SERVICES, ...(outside ? { where: all(when('sv_open', 'eq', true)), outside: { show: ['sv_price', 'sv_about', 'pho_count'] } } : {}) });

const shootLink: ProcessDef = def({
  start: { kind: 'link' }, title: 'Заявка на съёмку: {{data.shl_name}}',
  form: [...callMe('shl'), wants('shl', true), field('shl_day', 'Желаемая дата', 'date'), field('shl_place', 'Где хотите сниматься', 'text'), field('shl_wish', 'Пожелания', 'long'), field('shl_public', 'Можно показать мои снимки в портфолио', 'bool', { hint: 'Не обязательно. На цену и сроки не влияет' }), ...aboutUs('shl')],
  steps: inquiry('shl', {
    base: SHOOTS, client: 'sht_client', asks: 'photographer', person: aboutUsSet('shl'), action: 'договаривается о съёмке: {{data.shl_service}}, {{data.shl_name}}, {{data.shl_phone}}, хочет {{data.shl_day}}, {{data.shl_place}}',
    set: { sht_name: { expr: 'текст({data.shl_service.sv_name}; ": "; {data.shl_name})' }, sht_service: ref('data.shl_service'), sht_where: ref('data.shl_place'), sht_note: ref('data.shl_wish'), sht_public: ref('data.shl_public'), sht_status: val('new') },
    talk: { label: 'Договорились о съёмке', form: [field('shl_what', 'Что снимаем', 'link', { ...must, linkBaseId: SERVICES, default: ref('data.shl_service') }), ...deal('shl', 'shl_what', { default: ref('data.shl_place') })], set: dealSet('shl', 'shl_what'), steps: [settle('shl', 'step:shl_card')] },
    lost: { options: REFUSED, silent: 'quiet', set: (why) => ({ sht_status: val('cancel'), sht_why: why }) },
  }),
});
const shootNew: ProcessDef = def({
  title: 'Новая съёмка: {{data.shn_service}}', form: [...whoIs('shn'), wants('shn', false), ...deal('shn', 'shn_service'), field('shn_wish', 'Пожелания', 'long')],
  steps: byHand('shn', {
    base: SHOOTS, client: 'sht_client', set: { sht_name: { expr: 'текст({data.shn_service.sv_name}; ": "; если(пусто({data.shn_client}); {data.shn_name}; {data.shn_client.cl_name}))' }, ...dealSet('shn', 'shn_service'), sht_note: ref('data.shn_wish'), sht_status: val('new') },
    steps: (n) => [settle('shn', `step:shn_card${n}`, n)],
  }),
});
const remind: ProcessDef = def({
  start: { kind: 'date', baseId: SHOOTS, field: 'sht_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: '12:00', filter: all(when('sht_status', 'in', ['hold', 'sure']), when('sht_at', 'gt', { ref: 'now' })) }, title: 'Скоро съёмка: {{row.sht_name}}, {{row.sht_at}}',
  steps: [tell('shr_say', 'row.sht_client', 'Здравствуйте! Напоминаем о съёмке: {{row.sht_service}}, {{row.sht_at}}. {{row.sht_where}}. Планы изменились? Ответьте на это сообщение. {{row.sht_service.cn_prep}}', task('shr_call', me, 'напоминает клиенту о съёмке: {{row.sht_client}}, {{row.sht_at}}, {{row.sht_where}}', workHours(4)))],
});
/** Съёмка прошла. Время передвинули: напоминание и этот вопрос придут снова, уже к новому. */
const shot: ProcessDef = def({
  start: { kind: 'date', baseId: SHOOTS, field: 'sht_at', shift: { n: 2, unit: 'hour', dir: 'after' }, time: null, missed: true, filter: all(when('sht_status', 'in', ['hold', 'sure'])) }, title: 'Как прошла съёмка: {{row.sht_name}}',
  steps: [
    task('shw_ask', me, 'отмечает, как прошла съёмка: {{row.sht_name}}, {{row.sht_at}}', workdays(1), [
      field('shw_said', 'Что дальше', 'list', { ...must, options: [choice('pick', 'Снято, клиент выбирает кадры', 'violet'), choice('edit', 'Снято, отбираю сам', 'green'), choice('move', 'Перенесли', 'gold'), choice('no', 'Не состоялась', 'red')] }),
      field('shw_raw', 'Ссылка для отбора', 'url', { ...onlyFor('shw_said', 'pick'), hint: 'Папка в облаке или галерея, где видны номера кадров' }), field('shw_service', 'Что снимаем', 'link', { ...onlyFor('shw_said', 'move'), linkBaseId: SERVICES, default: ref('row.sht_service') }), field('shw_new', 'Новое время', 'datetime', { ...onlyFor('shw_said', 'move'), ...slot('shw_service') }),
    ], { late: 'lead' }),
    condition('shw_what', 'Что дальше?',
      branch('shw_pick', 'Клиент выбирает кадры', all(when('data.shw_said', 'eq', 'pick')), set('shw_pick_set', { sht_raw: ref('data.shw_raw'), sht_status: val('pick') })),
      branch('shw_edit', 'Отбираю сам', all(when('data.shw_said', 'eq', 'edit')), set('shw_edit_set', { sht_status: val('edit') })),
      branch('shw_move', 'Перенесли', all(when('data.shw_said', 'eq', 'move')), set('shw_move_set', { sht_at: ref('data.shw_new') })),
      branch('shw_no', 'Не состоялась', null, set('shw_no_set', { sht_status: val('cancel') }))),
  ],
});
const pick: ProcessDef = def({
  start: on('pick'), title: 'Отбор кадров: {{row.sht_name}}',
  steps: [
    count('shp_limit', 'Сколько входит', 'text', { expr: 'если({row.sht_service.pho_count} > 0; текст("В съёмку входит готовых фото: "; {row.sht_service.pho_count}; "."); "")' }),
    ...reply('shp', {
      who: me, client: 'row.sht_client', text: 'Здравствуйте! Снимки готовы к отбору: {{row.sht_raw}}. Выберите, какие обработать, и напишите их номера. {{data.shp_limit}}', page: 'выбирает кадры для обработки: {{row.sht_name}}. Снимки: {{row.sht_raw}} {{data.shp_limit}}',
      ask: 'узнаёт, какие кадры выбрал клиент: {{row.sht_client}}, {{row.sht_name}}. {{data.shp_how}}', news: 'Клиент выбрал кадры: {{row.sht_name}}',
      options: [{ ...choice('list', 'Вот мои номера', 'green'), form: [field('shp_list', 'Номера кадров', 'long', must)] }, { ...choice('you', 'Выберите за меня', 'blue') }],
    }),
    set('shp_set', { sht_picked: { expr: 'если(пусто({data.shp_list}); "Клиент просит выбрать за него"; {data.shp_list})' }, sht_status: val('edit') }),
  ],
});
/** Обработка к сроку, остаток оплаты, отдача. Деньги пришли, и готовое уходит клиенту в ту же минуту; отдать раньше можно, но это решает фотограф. */
const edit: ProcessDef = def({
  start: on('edit'), title: 'Обработка и сдача: {{row.sht_name}}',
  steps: [
    self('she_self'), set('she_due', { sht_due: { expr: 'плюсдней(сегодня(); если({row.sht_service.pho_days} > 0; {row.sht_service.pho_days}; 14))' } }),
    {
      id: 'she_race', kind: 'parallel', join: 'first', branches: [
        branch('she_go', 'Идёт работа', null,
          { ...task('she_make', someone('row.sht_who', 'photographer'), 'обрабатывает снимки: {{row.sht_name}}, отдать до {{row.sht_due}}', workdays(1), [field('she_link', 'Ссылка на готовое', 'url', must)], { late: 'lead', view: ['row.sht_raw', 'row.sht_picked', 'row.sht_note', 'row.sht_due'] }), due: { ref: 'row.sht_due' } } as Step,
          set('she_ready', { sht_link: ref('data.she_link'), sht_status: val('ready') }),
          { id: 'she_known_step', kind: 'total', baseId: PAYMENTS, filter: all(when('sht_pay', 'has', { ref: 'step.she_self.rowId' }), when('pm_status', 'in', ['wait', 'late', 'paid'])), op: 'sum', of: 'pm_sum', field: field('she_known', 'Счета клиенту', 'money') }, count('she_rest', 'Осталось заплатить', 'money', { expr: '{row.sht_sum} - {data.she_known}' }),
          condition('she_owe', 'Клиент ещё должен?',
            branch('she_owe_yes', 'Да', all(when('data.she_rest', 'gt', 0)),
              record('she_bill', 'create', PAYMENTS, 'source', { pm_what: { expr: 'текст("Остаток за съёмку: "; {row.sht_name})' }, pm_client: ref('row.sht_client'), pm_sum: ref('data.she_rest'), pm_until: { expr: 'плюсдней(сегодня(); 3)' }, pm_status: val('wait'), sht_pay: ref('step.she_self.rowId') }),
              {
                id: 'she_pay', kind: 'parallel', join: 'first', branches: [
                  branch('she_paid', 'Остаток пришёл', null, { id: 'she_see', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'in', ['paid', 'cancel'])), baseId: PAYMENTS, target: 'step:she_bill' }),
                  branch('she_free', 'Отдаю без оплаты', null, tell('she_ask', 'row.sht_client', 'Здравствуйте! Ваши снимки готовы: {{row.sht_name}}. Осталось оплатить {{data.she_rest}}, и мы сразу пришлём ссылку.', ...askPay('sher', me, 'говорит клиенту, что снимки готовы, и просит остаток: {{row.sht_client}}, {{row.sht_name}}, {{data.she_rest}}', workHours(4), 'step:she_bill')),
                    task('she_let', me, 'ждёт остаток {{data.she_rest}}: {{row.sht_client}}, {{row.sht_name}}. Отдаёте без оплаты? Закройте эту задачу', workdays(5))),
                ],
              }),
            branch('she_owe_no', 'Нет', null)),
          tell('she_give', 'row.sht_client', 'Здравствуйте! Снимки готовы: {{row.sht_link}}. Скачайте их и сохраните у себя.', task('she_send', me, 'отправляет готовые снимки: {{row.sht_client}}, {{row.sht_name}}, {{row.sht_link}}', workdays(1))),
          set('she_done', { sht_status: val('done') }), wasHere('she', 'row.sht_client'), pause('she_rested', { n: 3, unit: 'day' }),
          tell('she_thanks', 'row.sht_client', 'Здравствуйте! Как вам снимки? Напишите пару слов в ответ, нам это важно. Будем рады и отзыву на картах.', task('she_word', me, 'просит отзыв о съёмке: {{row.sht_client}}, {{row.sht_name}}', workdays(2)))),
        branch('she_off', 'Съёмку отменили', null, { id: 'she_watch', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('sht_status', 'eq', 'cancel')) }),
      ],
    },
  ],
});
const off: ProcessDef = def({
  start: on('cancel'), title: 'Отмена съёмки: {{row.sht_name}}',
  steps: [
    self('sho_self'), condition('sho_timed', 'Время было назначено?', branch('sho_timed_yes', 'Да', all(when('row.sht_at', 'filled')), set('sho_free', { sht_was: ref('row.sht_at'), sht_at: CLEAR })), branch('sho_timed_no', 'Нет', null)),
    ...dropPay('sho', { order: 'step.sho_self.rowId', link: 'sht_pay', who: me, ask: 'решает, вернуть ли предоплату: {{row.sht_client}}, {{row.sht_name}}, заплатил {{data.sho_paid}}', comment: 'Возврат: {{row.sht_name}}' }), end('sho_end', 'Съёмка отменена, время свободно', 'ok'),
  ],
});

const flows = () => ({
  shoot_link: process({ group: 'visits', gain: 'Заявка на съёмку не теряется в переписке, а клиент сразу видит, что вы снимаете.', name: 'Заявка на съёмку', about: 'Ссылку ставят на сайт и в профиль. Клиент выбирает съёмку и желаемый день, а вы перезваниваете и назначаете свободное время.', icon: 'globe', kind: 'sales', def: shootLink }, bases),
  shoot_new: process({ group: null, name: 'Новая съёмка', about: 'Договорились по телефону или в переписке: выберите клиента, съёмку и время. Занятое время система не предложит.', icon: 'calendar', kind: 'sales', def: shootNew }, bases),
  shoot_hold: process({
    group: 'money', gain: 'Время не держат для того, кто не заплатит: срок вышел, и вы сразу решаете, что с ним.', name: 'Предоплата за съёмку', about: 'Клиент узнаёт, сколько внести и до какого дня. Деньги пришли: съёмка назначена. Не пришли: вы решаете, подождать или отпустить время.', icon: 'wallet', kind: 'payments',
    def: holdFlow('shh', D, {
      title: 'Предоплата: {{row.sht_name}}', what: { expr: 'текст("Предоплата за съёмку: "; {row.sht_name})' }, text: 'Здравствуйте! Держим для вас время {{row.sht_at}}: {{row.sht_service}}. Чтобы оно осталось за вами, внесите предоплату {{row.sht_pre}} до {{row.sht_hold}}.',
      ask: 'просит предоплату {{row.sht_pre}} до {{row.sht_hold}}: {{row.sht_client}}, {{row.sht_name}}', late: 'решает, что со съёмкой: предоплата не пришла. {{row.sht_name}}, {{row.sht_at}}', news: 'Предоплата пришла, съёмка назначена: {{row.sht_name}}, {{row.sht_at}}',
    }),
  }, bases),
  shoot_remind: process({ group: 'visits', gain: 'Клиент приходит вовремя и готовым: он знает, где, когда и что взять с собой.', name: 'Напомнить о съёмке', about: 'За день клиент получает напоминание со временем, местом и советом, как подготовиться.', icon: 'bell', kind: 'visits', def: remind }, bases),
  shoot_done: process({ group: 'visits', gain: 'Каждая съёмка получает продолжение: отбор, обработку, новое время или отмену.', name: 'Как прошла съёмка', about: 'Через два часа после начала вы отмечаете, что дальше: клиент выбирает кадры, отбираете сами или перенесли.', icon: 'camera', kind: 'visits', def: shot }, bases),
  shoot_pick: process({ group: 'visits', gain: 'Клиент сам присылает номера кадров, а вы не собираете их по переписке.', name: 'Клиент выбирает кадры', about: 'Клиент получает ссылку на снимки и страницу, где пишет номера. Не может решить? Выбор остаётся за вами.', icon: 'list-checks', kind: 'visits', def: pick }, bases),
  shoot_edit: process({ group: 'visits', gain: 'Срок сдачи не пропущен, а остаток оплаты приходит до того, как вы отдали снимки.', name: 'Обработка и сдача', about: 'Срок считается сам. Готово: клиент платит остаток и сразу получает ссылку, а через три дня просьбу об отзыве.', icon: 'image', kind: 'visits', def: edit }, bases),
  shoot_off: process({ group: null, name: 'Съёмку отменили', about: 'Время снова свободно, счёт больше не ждут, а если предоплата уже была, вы решаете, сколько вернуть.', icon: 'circle-x', kind: 'visits', def: off }, bases),
  ...tuned(moneyRecipes({ asks: 'photographer', boss: 'photographer' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
  ...tuned(clientRecipes({ asks: 'photographer', after: 330, next: false, again: 'Договорились о съёмке', text: 'Здравствуйте! Прошёл почти год с нашей съёмки. Самое время обновить семейный альбом или портрет. Ответьте на это сообщение, и мы подберём день.' }), bases, 'client_back'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const editing = rows('edit', 'Отдать в срок', SHOOTS, 'table', null, ['sht_name', 'sht_due', 'sht_picked', 'sht_raw', 'sht_status'], only(is('sht_status', 'eq', 'edit')));

export const photo: Builtin = {
  id: 'photo', icon: 'camera', name: 'Фотограф и видеограф',
  about: 'Съёмка идёт сама от заявки до готовых снимков: свободное время, предоплата, напоминание, отбор кадров, срок обработки. Клиент платит остаток до того, как получит ссылку.',
  group: 'solo', words: 'фотосессия съёмка фотостудия видеосъёмка свадебный семейный портрет ретушь монтаж фото видео оператор', fits: ['Свадебный фотограф', 'Семейные и детские съёмки', 'Предметная съёмка', 'Видеограф и монтаж', 'Небольшая фотостудия'],
  lacks: 'Сами снимки здесь не хранятся: в карточке лежат ссылки на ваше облако или галерею. Съёмок в одно время две не поставить: рассчитано на одного фотографа. Чеки и налоги остаются за вами.', later: ['mail', 'telegram', 'site'],
  examples: {
    price_list: [
      { sv_name: 'Портретная съёмка', sv_minutes: 60, pho_count: 20, pho_days: 10, cn_prep: 'Возьмите два образа.', sv_open: true }, { sv_name: 'Семейная съёмка', sv_minutes: 90, pho_count: 30, pho_days: 14, cn_prep: 'Подберите одежду в одной гамме.', sv_open: true },
      { sv_name: 'Свадьба, полдня', sv_minutes: 300, pho_count: 200, pho_days: 30, sv_open: true }, { sv_name: 'Предметная съёмка', sv_minutes: 120, pho_count: 15, pho_days: 5, cn_prep: 'Пришлите товар накануне.', sv_open: true }, { sv_name: 'Видеоролик', sv_minutes: 180, pho_count: 1, pho_days: 14, sv_open: true },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['photographer'], 'paid', 'debts', 'from'),
        { name: 'Какие съёмки приносят больше', about: 'Съёмки этого года по видам: сколько их было, на какую сумму и сколько в среднем', roles: ['photographer'], config: report('base', SHOOTS, { view: 'table', period: period('year', 'sht_at'), filter: only(is('sht_status', 'in', ['sure', 'pick', 'edit', 'ready', 'done'])), groups: [{ field: 'sht_service' }], limit: 30, measures: [amount('n', 'Съёмок'), calc('sum', 'На сумму', 'sum', 'sht_sum'), calc('avg', 'В среднем', 'avg', 'sht_sum')] }) },
        { name: 'Почему отказываются от съёмки', about: 'Причины отказов за последние 90 дней: цена, сроки или выбрали других', roles: ['photographer'], config: report('base', SHOOTS, { view: 'shares', period: period('days90'), filter: only(is('sht_status', 'eq', 'cancel')), groups: [{ field: 'sht_why' }], measures: [amount('n', 'Отказов', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Мои съёмки', icon: 'camera', roles: ['photographer'],
          blocks: [
            tasks, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.shoot_new'] }, { ...rows('days', 'Съёмки по дням', SHOOTS, 'calendar', 'sht_at', ['sht_name', 'sht_where', 'sht_status'], only(is('sht_status', 'ne', 'cancel'))), calendar: 'week', processId: 'processes.shoot_new' } as Block,
            rows('board', 'На каком этапе', SHOOTS, 'board', 'sht_status', ['sht_name', 'sht_at', 'sht_due', 'sht_left']), editing,
            show('month', 'half', 'Съёмок в этом месяце', report('base', SHOOTS, { view: 'number', compare: 'prev', period: period('month', 'sht_at'), filter: only(is('sht_status', 'ne', 'cancel')), measures: [amount('n', 'Съёмок')] })),
            show('wait', 'half', 'Ждём от клиентов', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), measures: [calc('sum', 'Ждём', 'sum', 'pm_sum')] })), owe,
            text('begin', '# С чего начать\n- **Вы сами.** На странице «Сотрудники» дайте себе роль «Фотограф»: задачи о съёмках приходят ей.\n- **Услуги.** Впишите, что вы снимаете: сколько длится, сколько готовых фото и через сколько дней отдаёте. Отметка «Показывать клиентам» открывает услугу в форме заявки.\n- **Часы съёмок.** По умолчанию каждый день с 8 до 21. Поменять их можно в настройках поля «Когда» базы «Съёмки».\n- **Ссылка.** Адрес формы для клиентов лежит в процессе «Заявка на съёмку».\n- **Деньги.** Пришла оплата? Поставьте «Оплачено» в списке «Кто ещё не заплатил», и съёмка пойдёт дальше сама.\n- **Помощник с обработкой.** Дайте человеку роль «Ретушёр» и выберите его в карточке съёмки: денег и телефонов он не увидит.\n\nВсё готово? Администратор может убрать этот блок.'),
          ],
        },
        { name: 'Снимки в обработке', icon: 'image', roles: ['retoucher'], blocks: [tasks, editing] },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service', 'refunds') }, inbox: INBOX, processes: flows(), kinds: kinds('sales', 'visits', 'payments', 'clients'),
      roles: { photographer: { name: 'Фотограф', color: 'violet', about: 'Снимает, ведёт клиентов и видит деньги' }, retoucher: { name: 'Ретушёр', color: 'teal', about: 'Обрабатывает снимки к сроку', hireable: true } },
      bases: {
        ...CORE.bases, clients: clientBase(people), price_list: serviceBase(kindsOf), shoots: { ...base('Съёмки', 'camera', 'Кого, когда и где снимаем и на каком это этапе', shoots), views: { ...calendar('sht_at', 'week'), ...board('sht_status') } }, payments: paymentBase(bases.payments),
      },
      rights: {
        photographer: {
          ...v.rights('photographer', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'reports'], kinds: { sales: lead, visits: lead, payments: lead, clients: lead },
          bases: { clients: keep, price_list: keep, shoots: keep, payments: keep, staff: look },
        },
        retoucher: { ...v.rights('retoucher'), bases: { clients: nameOnly, shoots: { ...look, hidden: ['sht_sum', 'sht_pre', 'sht_hold', 'sht_paid', 'sht_left', 'sht_why'] } } },
      },
    };
  },
};
