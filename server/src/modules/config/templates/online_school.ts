// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Онлайн-школа с потоками: от заявки до следующего курса. Уроки идут на учебной платформе, здесь места, взносы по срокам, доступ и те, кто отстал.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { ReportConfig } from '@crm/shared/report';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { change, every, self } from '../recipes/classes.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { leadBase, LEADS, leads, salesRecipes } from '../recipes/sales.ts';
import { board, calendar, howMany, onDate, tell } from '../recipes/steps.ts';
import { price, right, split } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, payments, REPORTS, roles, seen } from './common.ts';
import { BOSS, except, income, owe, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const STREAMS = 'bases.streams';
const STUDIES = 'bases.studies';
/** Место на потоке занято: ждём оплату, учится, на паузе или уже закончил. */
const TAKEN = ['wait', 'on', 'pause', 'done'];
const people = clients(client.agree, client.last, field('sdy_now', 'Учится сейчас', 'rollup', { linkBaseId: STUDIES, via: 'sdy_client', op: 'count', where: all(when('sdy_status', 'in', ['new', 'wait', 'on', 'pause'])), hint: 'На скольких курсах. Считается само' }));
const streams: FieldDef[] = [
  field('flw_name', 'Поток', 'text', { ...must, hint: 'Один набор одного курса. Например, Английский A2, март' }), field('flw_status', 'Статус', 'list', { initial: { value: 'open' }, options: [choice('open', 'Набираем', 'gold'), choice('on', 'Идёт', 'green'), choice('done', 'Закончился', 'slate')] }),
  field('flw_from', 'Старт', 'date'), field('flw_until', 'Конец', 'date', { hint: 'На следующий день куратор отметит, кто дошёл до конца' }), field('flw_price', 'Цена', 'money'), field('flw_places', 'Мест', 'number', { hint: 'Пусто: сколько угодно' }),
  field('flw_taken', 'Занято', 'rollup', { linkBaseId: STUDIES, via: 'sdy_stream', op: 'count', where: all(when('sdy_status', 'in', TAKEN)) }), field('flw_free', 'Свободно мест', 'formula', { resultType: 'number', expr: 'если(пусто({flw_places}); ""; макс({flw_places} - {flw_taken}; 0))' }),
  field('flw_curator', 'Куратор', 'user', { owner: true }), field('flw_url', 'Где уроки', 'url', { hint: 'Ссылка на вашу учебную платформу: ученик получит её после оплаты' }), field('flw_about', 'О чём курс', 'long'),
];
const QUIT = [choice('time', 'Нет времени', 'blue'), choice('hard', 'Сложно', 'gold'), choice('other', 'Не то ожидал', 'red'), choice('money', 'Деньги', 'orange'), choice('health', 'Здоровье', 'violet'), choice('else', 'Другое', 'slate')];
const studies: FieldDef[] = [
  field('sdy_name', 'Ученик и поток', 'text', { hint: 'Заполнит процесс' }), field('sdy_client', 'Ученик', 'link', { ...must, linkBaseId: CLIENTS }), field('sdy_stream', 'Поток', 'link', { linkBaseId: STREAMS }),
  field('sdy_status', 'Статус', 'list', {
    initial: { value: 'new' }, options: [choice('new', 'Оформляем', 'slate'), choice('wait', 'Ждём оплату', 'gold'), choice('on', 'Учится', 'green'), choice('pause', 'Пауза', 'blue'), choice('done', 'Закончил', 'violet'), choice('off', 'Бросил', 'red'), choice('no', 'Не оплатил', 'slate')],
  }),
  field('sdy_curator', 'Куратор', 'user', { owner: true }), field('sdy_url', 'Где уроки', 'lookup', { via: 'sdy_stream', of: 'flw_url' }), field('sdy_from', 'Старт потока', 'lookup', { via: 'sdy_stream', of: 'flw_from' }), field('sdy_due', 'Ждём работу до', 'date', { hint: 'Сдал вовремя? Поставьте следующий срок. Не сдал? Через два дня куратор получит задачу' }),
  field('sdy_works', 'Сдано работ', 'number'), field('sdy_price', 'Сумма', 'money'), field('sdy_done', 'Закончил или ушёл', 'date'), field('sdy_why', 'Почему бросил', 'list', { options: QUIT }), field('sdy_file', 'Сертификат', 'file'), field('sdy_note', 'Заметка', 'long'),
];
const inquiries = [...leads, field('sdy_want', 'Какой курс', 'link', { linkBaseId: STREAMS })];
const bases: Record<string, FieldDef[]> = { clients: people, leads: inquiries, streams, studies, payments: payments(field('sdy_pay', 'За обучение', 'link', { linkBaseId: STUDIES })) };

const curator = (at: string): Executor => ({ kind: 'ref', ref: at, otherwise: { kind: 'role', roleId: 'roles.curator', team: 'any' } });
/** Поля нужны только при этом ответе. */
const onlyGo = (said: string, list: ReturnType<typeof price>) => list.map(({ required, ...f }) => ({ ...f, showWhen: all(when(said, 'eq', 'go')), ...(required ? { requiredWhen: all(when(said, 'eq', 'go')) } : {}) }));
const has = (id: string, more: Filter['items']): Filter => ({ match: 'all', items: [when('sdy_stream', 'has', { ref: `step.${id}.rowId` }), ...more] });
const learning = when('sdy_status', 'in', ['on', 'pause']);
/** Поток ещё не начался. */
const AHEAD = 'не пусто({row.sdy_pay.sdy_from}) и {row.sdy_pay.sdy_from} > сегодня()'; // без перевода: формула
/** Взносы этого ученика, которых ещё ждут. */
const unpaid: Filter = all(when('sdy_pay', 'has', { ref: 'step.oqt_self.rowId' }), when('pm_status', 'in', ['wait', 'late']));

const flows = () => ({
  ...tuned(salesRecipes({
    agree: true, ask: {
      form: [field('ln_stream', 'Какой курс интересует', 'link', { linkBaseId: STREAMS, where: all(when('flw_status', 'eq', 'open')), outside: { show: ['flw_from', 'flw_price', 'flw_free'] }, hint: 'Ещё не решили? Оставьте пустым, мы подскажем' })], set: { sdy_want: 'ln_stream' },
    },
    // Договорились: менеджер сразу получает задачу оформить ученика на поток.
    won: ({ client: who, want, n }) => [record(want.startsWith('row.') ? `lk_study${n}` : `ln_study${n}`, 'create', STUDIES, 'source', { sdy_client: ref(who), sdy_stream: ref(want.startsWith('row.') ? 'row.sdy_want' : 'data.ln_stream'), sdy_status: val('new') })],
  }), bases, 'lead_new', 'lead_stuck'),
  course_join: process({
    group: 'sales', gain: 'Место, взносы и сроки записаны сразу, поэтому второй и третий взнос никто не забудет, а лишнего человека в поток не возьмут.',
    name: 'Оформить на поток', about: 'Менеджер выбирает поток, цену и сколько взносов, а сроки раскладываются сами. Мест нет? Система попросит другой поток.', icon: 'graduation-cap', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: STUDIES, on: 'create', filter: all(when('sdy_status', 'eq', 'new')) }, title: 'Оформление: {{row.sdy_client}}',
      steps: [
        self('ocj_self', STUDIES),
        task('ocj_ask', { kind: 'ref', ref: 'row.@author', otherwise: { kind: 'role', roleId: 'roles.manager', team: 'any' } }, 'оформляет ученика на поток: {{row.sdy_client}}. {{data.ocj_note}}', { n: 4, unit: 'hour', work: true }, [
          field('ocj_said', 'Что решили', 'list', { ...must, options: [choice('go', 'Оформляем', 'green'), choice('no', 'Передумал', 'red')] }),
          ...onlyGo('ocj_said', [field('ocj_stream', 'Поток', 'link', { ...must, linkBaseId: STREAMS, where: all(when('flw_status', 'in', ['open', 'on'])), default: ref('row.sdy_stream') }), ...price('ocj', 'Вся сумма', { default: ref('row.sdy_stream.flw_price') })]),
        ], { late: 'lead' }),
        condition('ocj_what', 'Оформляем?', branch('ocj_quit', 'Нет', all(when('data.ocj_said', 'eq', 'no')), record('ocj_lost', 'update', STUDIES, 'source', { sdy_status: val('no'), sdy_done: ref('today') }), end('ocj_end', 'Передумал')), branch('ocj_go', 'Да', null)),
        right('ocj', 'ocj_ask'),
        record('ocj_set', 'update', STUDIES, 'source', { sdy_name: { expr: 'текст({row.sdy_client.cl_name}; ", "; {data.ocj_stream.flw_name})' }, sdy_stream: ref('data.ocj_stream'), sdy_status: val('wait'), sdy_price: ref('data.ocj_sum'), sdy_curator: ref('data.ocj_stream.flw_curator') }),
        // Сначала место заняли, потом посчитали: двое менеджеров последнее место не поделят.
        howMany('ocj_n', 'Сколько на потоке', STUDIES, all(when('sdy_stream', 'has', { ref: 'data.ocj_stream' }), when('sdy_status', 'in', TAKEN))),
        condition('ocj_room', 'Место есть?',
          branch('ocj_full', 'Нет', all(when('data.ocj_stream.flw_places', 'filled'), when('data.ocj_n', 'gt', { ref: 'data.ocj_stream.flw_places' })),
            record('ocj_undo', 'update', STUDIES, 'source', { sdy_status: val('new') }), { id: 'ocj_hint', kind: 'calc', field: field('ocj_note', 'Подсказка', 'text'), expr: '"На этом потоке мест уже нет, выберите другой."' }, back('ocj_retry', 'ocj_ask')),
          branch('ocj_fine', 'Да', null)),
        ...split('ocj', { what: 'step.ocj_set.sdy_name', client: 'row.sdy_client', more: { sdy_pay: ref('step.ocj_self.rowId') } }),
        tell('ocj_say', 'row.sdy_client', 'Здравствуйте! Вы записаны: {{data.ocj_stream}}, старт {{data.ocj_stream.flw_from}}. Место за вами, а доступ к урокам откроем, как только придёт первая оплата. Вопросы? Просто ответьте на это сообщение.',
          task('ocj_call', role('manager'), 'сообщает ученику, как оплатить и когда старт: {{row.sdy_name}}, {{row.sdy_client.cl_phone}}', workdays(1))),
      ],
    }),
  }, bases),
  course_open: process({
    group: 'support', gain: 'Доступ открывают только после оплаты и в тот же день, а куратор сразу знакомится с учеником.',
    name: 'Открыть доступ к курсу', about: 'Пришёл первый взнос, и куратор открывает доступ, а ученик получает ссылку на уроки. Следующие взносы никого не отвлекают.', icon: 'key', kind: 'support',
    def: def({
      start: { kind: 'row', baseId: 'bases.payments', on: 'change', filter: all(when('pm_status', 'eq', 'paid'), when('sdy_pay', 'filled')) }, title: 'Доступ к курсу: {{row.sdy_pay}}',
      steps: [
        condition('oop_first', 'Доступ уже открыт?', branch('oop_old', 'Да', all(when('row.sdy_pay.sdy_status', 'ne', 'wait')), end('oop_end', 'Доступ открыт раньше', 'ok')), branch('oop_new', 'Нет', null)),
        record('oop_on', 'update', STUDIES, 'ref:row.sdy_pay', { sdy_status: val('on') }),
        // Поток ещё не начался: первую работу ждут через неделю после старта, а не после оплаты.
        task('oop_give', curator('row.sdy_pay.sdy_curator'), 'открывает доступ к урокам и знакомится: {{row.sdy_pay}}', { n: 4, unit: 'hour', work: true }, [field('oop_due', 'Когда ждём первую работу', 'date', { default: { expr: `плюсдней(если(${AHEAD}; {row.sdy_pay.sdy_from}; сегодня()); 7)` }, hint: 'Считается от старта потока. Заданий нет? Оставьте пустым' })], { late: 'lead', view: [] }),
        record('oop_set', 'update', STUDIES, 'ref:row.sdy_pay', { sdy_due: ref('data.oop_due') }),
        condition('oop_link', 'Ссылка на уроки есть?',
          branch('oop_has', 'Да', all(when('row.sdy_pay.sdy_url', 'filled')), { id: 'oop_start_step', kind: 'calc', field: field('oop_start', 'Когда старт', 'text'), expr: 'если(не пусто({row.sdy_pay.sdy_from}) и {row.sdy_pay.sdy_from} > сегодня(); текст("начинаем "; когда({row.sdy_pay.sdy_from})); "можно начинать")' },
            tell('oop_say', 'row.pm_client', 'Здравствуйте! Оплата пришла, доступ открыт ({{data.oop_start}}). Уроки здесь: {{row.sdy_pay.sdy_url}}. Появятся вопросы? Просто ответьте на это сообщение.', task('oop_call', curator('row.sdy_pay.sdy_curator'), 'отправляет ученику ссылку на уроки: {{row.sdy_pay}}, {{row.pm_client.cl_phone}}', workdays(1)))),
          branch('oop_none', 'Нет', null, task('oop_add', curator('row.sdy_pay.sdy_curator'), 'отправляет ученику ссылку на уроки и вписывает её в базе «Потоки»: {{row.sdy_pay}}, {{row.pm_client.cl_phone}}', workdays(1)))),
      ],
    }),
  }, bases),
  course_lag: process({
    group: 'clients', gain: 'Отставший узнаёт о помощи раньше, чем решит бросить: кто бросил, тот просит деньги назад и не купит следующий курс.',
    name: 'Ученик отстал', about: 'Срок работы прошёл, а её нет: куратор узнаёт, что мешает. Нужно время? Новый срок. Пауза? Напомнят в день возвращения. Бросил? Останется причина.', icon: 'clock', kind: 'clients',
    asks: { days: { name: 'Через сколько дней после срока спросить', at: 'start.shift.n', max: 60 } },
    def: onDate('olg', {
      base: STUDIES, field: 'sdy_due', shift: { n: 2, unit: 'day', dir: 'after' }, open: [learning], title: 'Отстал: {{row.sdy_name}}', who: curator('row.sdy_curator'), ask: 'узнаёт, что с работой: {{row.sdy_name}}, {{row.sdy_client.cl_phone}}', question: ['Что с работой', 'Что с работой?'],
      next: { id: 'more', label: 'Нужно ещё время', color: 'gold', day: 'Новый срок', set: { sdy_status: val('on') } },
      ends: [
        {
          id: 'done', label: 'Сдал', color: 'green', form: [field('olg_next', 'Когда ждём следующую работу', 'date', { hint: 'Работ больше не будет? Оставьте пустым' })],
          steps: [{ ...record('olg_plus', 'update', STUDIES, 'source', {}), set: [{ fieldId: 'sdy_works', op: 'add', value: val(1) }] } as Step], set: { sdy_due: ref('data.olg_next'), sdy_status: val('on') },
        },
        { id: 'pause', label: 'Нужна пауза', color: 'blue', form: [field('olg_back', 'Когда вернётся', 'date', must)], set: { sdy_status: val('pause'), sdy_due: ref('data.olg_back') } },
        { id: 'off', label: 'Бросил', color: 'red', form: [field('olg_why', 'Почему', 'list', { ...must, options: QUIT })], set: { sdy_status: val('off'), sdy_why: ref('data.olg_why'), sdy_due: CLEAR, sdy_done: ref('today') } },
      ],
    }),
  }, bases),
  course_quit: process({
    group: 'money', gain: 'Ученик бросил, а ему ещё три месяца напоминают о взносах? Здесь менеджер сначала решает, что с деньгами.',
    name: 'Бросил курс: что со взносами', about: 'Отметили «Бросил», и взносы сразу перестают ждать: ученику о них не напомнят. Менеджер решает, отменить их или платить дальше.', icon: 'receipt', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: STUDIES, on: 'change', filter: all(when('sdy_status', 'eq', 'off')) }, title: 'Бросил курс: {{row.sdy_name}}',
      steps: [
        self('oqt_self', STUDIES), howMany('oqt_n', 'Взносов не оплачено', 'bases.payments', unpaid),
        condition('oqt_any', 'Остались взносы?', branch('oqt_none', 'Нет', all(when('data.oqt_n', 'eq', 0)), end('oqt_stop', 'Взносов не осталось', 'ok')), branch('oqt_some', 'Да', null)),
        change('oqt_hold', 'bases.payments', unpaid, { pm_status: val('cancel') }),
        task('oqt_ask', role('manager'), 'решает, что со взносами: {{row.sdy_name}} бросает курс. Не оплачено взносов: {{data.oqt_n}}. {{row.sdy_client}}, {{row.sdy_client.cl_phone}}', workdays(2), [
          field('oqt_said', 'Что решили', 'list', { ...must, options: [choice('off', 'Платить больше не будет', 'slate'), choice('keep', 'Платит по договору дальше', 'gold')], hint: 'Нужно вернуть деньги? Поставьте оплаченному взносу «Отменено»: управляющий получит задачу провести возврат' }),
        ], { late: 'lead' }),
        condition('oqt_what', 'Платит дальше?', branch('oqt_keep', 'Да', all(when('data.oqt_said', 'eq', 'keep')), record('oqt_back', 'update', 'bases.payments', 'step:oqt_hold', { pm_status: val('wait') })), branch('oqt_off', 'Нет', null)),
      ],
    }),
  }, bases),
  course_end: process({
    group: 'clients', gain: 'После курса с учеником не прощаются: кто дошёл до конца, тому через несколько дней предложат следующий.',
    name: 'Курс закончился', about: 'На следующий день куратор отмечает только тех, кто не дошёл до конца. Остальные закончили, и через несколько дней менеджер предложит им следующий курс.', icon: 'award', kind: 'clients',
    def: def({
      start: { kind: 'date', baseId: STREAMS, field: 'flw_until', shift: { n: 1, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('flw_status', 'ne', 'done')) }, title: 'Курс закончился: {{row.flw_name}}',
      steps: [
        self('oen_self', STREAMS), howMany('oen_n', 'Сколько учится', STUDIES, has('oen_self', [learning])),
        condition('oen_any', 'Кто-то учился?', branch('oen_none', 'Нет', all(when('data.oen_n', 'eq', 0)), record('oen_shut', 'update', STREAMS, 'source', { flw_status: val('done') }), end('oen_stop', 'На потоке никого нет', 'ok')), branch('oen_some', 'Да', null)),
        task('oen_mark', curator('row.flw_curator'), 'отмечает, кто не дошёл до конца: {{row.flw_name}}. Учились: {{data.oen_n}}', workdays(3), [field('oen_lost', 'Кто не закончил', 'link', { linkBaseId: STUDIES, where: has('oen_self', [learning]), hint: 'Можно выбрать нескольких. Закончили все? Оставьте пустым' })], { late: 'lead' }),
        every('oen_each', 'Отметить каждого', STUDIES, has('oen_self', [learning]), condition('oen_was', 'Дошёл до конца?',
          branch('oen_off', 'Нет', all(when('data.oen_lost', 'has', { ref: 'step.oen_each.rowId' })), record('oen_quit', 'update', STUDIES, 'step:oen_each', { sdy_status: val('off'), sdy_done: ref('today'), sdy_due: CLEAR })),
          branch('oen_ok', 'Да', null, record('oen_done', 'update', STUDIES, 'step:oen_each', { sdy_status: val('done'), sdy_done: ref('today'), sdy_due: CLEAR }), record('oen_last', 'update', CLIENTS, 'ref:step.oen_each.sdy_client', { cl_last: ref('today') })))),
        record('oen_close', 'update', STREAMS, 'source', { flw_status: val('done') }),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({
    asks: 'manager', carry: ['sdy_pay'],
    // Отказался платить: место снова свободно, остальных взносов не ждут, а куратор закрывает доступ.
    refused: [condition('pl_study', 'Это взнос за курс?', branch('pl_study_yes', 'Да', all(when('row.sdy_pay', 'filled')),
      record('pl_study_off', 'update', STUDIES, 'ref:row.sdy_pay', { sdy_status: val('no'), sdy_done: ref('today'), sdy_due: CLEAR }), change('pl_study_rest', 'bases.payments', { match: 'all', items: [when('sdy_pay', 'has', { ref: 'row.sdy_pay' }), any(when('pm_status', 'eq', 'wait'), when('pm_status', 'eq', 'late'))] }, { pm_status: val('cancel') }),
      notify('pl_study_tell', curator('row.sdy_pay.sdy_curator'), 'Взносов больше не будет, закройте доступ к урокам: {{row.sdy_pay}}')), branch('pl_study_no', 'Нет', null))],
  }), bases, 'payment_in', 'payment_remind', 'payment_late', 'payment_fix'),
  ...tuned(clientRecipes({ asks: 'manager', after: 5, next: false, busy: 'sdy_now', text: 'Здравствуйте! Поздравляем с окончанием курса! Расскажите в ответ, что было самым полезным. А если хотите учиться дальше, подберём следующий курс.' }), bases, 'client_back'),
});

const table = (id: string, title: string, baseId: string, columns: string[], filter: Filter, width: Block['width'] = 'full'): Block => ({ id, kind: 'base', width, title, baseId, view: 'table', field: null, columns, filter });
const finish: ReportConfig = report('base', STUDIES, { view: 'shares', period: period('year', 'sdy_done'), filter: only(is('sdy_status', 'in', ['done', 'off'])), groups: [by('sdy_status')], measures: [amount('n', 'Учеников')] });
const filling: ReportConfig = report('base', STREAMS, { view: 'table', period: period('all'), filter: only(is('flw_status', 'in', ['open', 'on'])), groups: [by('flw_name')], limit: 30, measures: [calc('taken', 'Занято', 'sum', 'flw_taken'), calc('places', 'Мест', 'sum', 'flw_places')] });
const funnel: ReportConfig = report('base', LEADS, { view: 'shares', period: period('days30'), groups: [by('ld_status')], measures: [amount('n', 'Заявок')] });

export const onlineSchool: Builtin = {
  id: 'online_school', icon: 'monitor', name: 'Онлайн-школа и курсы потоками',
  about: 'От заявки до следующего курса: места на потоке, взносы по срокам, доступ только после оплаты. Куратор вовремя видит, кто отстал, а менеджер знает, кто не заплатил.',
  group: 'learning', words: 'онлайн курс вебинар инфобизнес эксперт марафон рассрочка куратор обучение дистанционное инфопродукт поток набор',
  fits: ['Курсы профессий', 'Эксперт с набором групп', 'Обучение сотрудников на заказ', 'Наставничество и марафоны'],
  lacks: 'Уроки, видео и проверка работ остаются на вашей учебной платформе: доступ там куратор открывает сам. Приёма карт нет, а правила рассрочки и возврата зависят от страны, их вы вписываете сами.', later: ['mail', 'telegram', 'site', 'pay'],
  examples: { streams: [{ flw_name: 'Курс для начинающих, первый поток', flw_places: 20, flw_status: 'open' }, { flw_name: 'Продолжающий курс, первый поток', flw_places: 15, flw_status: 'open' }] },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'debts'),
        { name: 'Сколько мест занято на потоках', about: 'Потоки, которые набираются или идут: сколько человек и сколько мест', roles: ['owner', 'manager'], config: filling },
        { name: 'Сколько учеников дошло до конца', about: 'Кто за год закончил курс, а кто бросил', roles: ['owner'], config: finish },
        { name: 'Почему бросают курс', about: 'Причины, которые назвали ученики', roles: ['owner'], config: report('base', STUDIES, { view: 'shares', period: period('year', 'sdy_done'), filter: only(is('sdy_status', 'eq', 'off')), groups: [by('sdy_why')], measures: [amount('n', 'Учеников')] }) },
        { name: 'Чем заканчиваются заявки на курсы', about: 'Сколько заявок за 30 дней стали учениками, а сколько отказались', roles: ['owner'], config: funnel },
      ],
      sections: [
        {
          name: 'Заявки и ученики', icon: 'inbox', roles: ['manager'],
          blocks: [
            tasks, { id: 'join', kind: 'form', width: 'half', title: 'Записать на поток', baseId: STUDIES, fields: ['sdy_client', 'sdy_stream'] },
            { id: 'leads', kind: 'base', width: 'full', title: 'Заявки', baseId: LEADS, view: 'board', field: 'ld_status', columns: ['ld_name', 'sdy_want', 'ld_again'], filter: only() },
            table('streams', 'Набираем сейчас', STREAMS, ['flw_name', 'flw_from', 'flw_price', 'flw_taken', 'flw_free'], only(is('flw_status', 'eq', 'open'))), owe,
          ],
        },
        {
          name: 'Мои потоки', icon: 'graduation-cap', roles: ['curator'],
          blocks: [
            tasks, table('late', 'Ждём работы', STUDIES, ['sdy_name', 'sdy_due', 'sdy_works', 'sdy_status'], { match: 'all', items: [is('sdy_status', 'in', ['on', 'pause']), is('sdy_due', 'filled')] }, 'half'),
            { id: 'board', kind: 'base', width: 'full', title: 'Мои ученики', baseId: STUDIES, view: 'board', field: 'sdy_status', columns: ['sdy_name', 'sdy_works', 'sdy_due'], filter: only(is('sdy_status', 'in', ['wait', 'on', 'pause', 'done', 'off'])) },
            table('streams', 'Потоки', STREAMS, ['flw_name', 'flw_from', 'flw_until', 'flw_taken', 'flw_url'], only(is('flw_status', 'ne', 'done'))),
          ],
        },
        {
          name: 'Дела онлайн-школы', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Команда.** Добавьте на странице «Сотрудники» менеджера и куратора. Всё делаете сами? Дайте себе обе роли.\n- **Потоки.** В базе «Потоки» впишите даты, цену, места, куратора и ссылку на уроки.\n- **Ссылка для заявок.** Откройте процесс «Заявка с сайта», шаг «Старт», и поставьте ссылку на сайт, после вебинара и в соцсети.\n- **Те, кто уже учится.** Менеджер записывает их формой «Записать на поток»: взносы и сроки разложатся сами.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, show('active', 'third', 'Учатся сейчас', report('base', STUDIES, { view: 'number', period: period('all'), filter: only(is('sdy_status', 'in', ['on', 'pause'])), measures: [amount('n', 'Учеников')] })),
            show('fresh', 'third', 'Заявок за месяц', report('base', LEADS, { view: 'number', compare: 'prev', period: period('month'), measures: [amount('n', 'Заявок')] })),
            show('filling', 'half', 'Сколько мест занято на потоках', filling), show('finish', 'half', 'Сколько учеников дошло до конца', finish), show('owes', 'half', 'Кто должен', REPORTS.debts.config), show('funnel', 'half', 'Чем заканчиваются заявки на курсы', funnel),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('sales', 'support', 'clients', 'payments'), inbox: INBOX, processes: flows(),
      roles: { ...roles('manager', 'owner'), curator: { name: 'Куратор', color: 'teal', about: 'Открывает доступ, ведёт свои потоки и возвращает отстающих', hireable: true } },
      bases: {
        ...CORE.bases, clients: clientBase(people, 'Ваши ученики и как с ними связаться'), leads: leadBase(inquiries), streams: { ...base('Потоки', 'users', 'Наборы на курсы: когда старт, сколько мест и где уроки', streams), views: { ...board('flw_status'), ...calendar('flw_from') } },
        studies: { ...base('Обучение на курсе', 'graduation-cap', 'Кто на каком потоке, оплатил ли и как идёт учёба', studies), views: board('sdy_status') }, payments: paymentBase(bases.payments),
      },
      rights: {
        manager: {
          ...v.rights('manager'), inbox: 'all', bases: { clients: work, leads: own, streams: look, studies: { ...work, readonly: except(studies, 'sdy_client', 'sdy_stream', 'sdy_note') }, payments: { ...work, readonly: ['pm_booked'] } },
          kinds: { sales: { ...run('own'), start: false }, clients: { ...run('own'), start: false }, payments: { ...run('all'), start: false } },
        },
        // Сколько ученик заплатил и должен, куратор не видит: достаточно статуса.
        curator: {
          ...v.rights('curator'), inbox: 'all', bases: { clients: look, streams: { ...look, view: 'own', hidden: ['flw_price'] }, studies: { ...own, create: false, readonly: ['sdy_client', 'sdy_stream', 'sdy_curator', 'sdy_name'], hidden: ['sdy_price'] } },
          kinds: { support: { ...run('own'), start: false }, clients: { ...run('own'), start: false } },
        },
        owner: { ...v.rights('owner'), inbox: 'all', caps: BOSS, bases: { clients: keep, leads: keep, streams: keep, studies: keep, payments: keep, staff: work }, kinds: { sales: lead, support: lead, clients: lead, payments: lead } },
      },
    };
  },
};
