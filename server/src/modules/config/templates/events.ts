// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Праздники, банкеты и кейтеринг. Всё держится на дне праздника: за неделю подтвердить подрядчиков, за три дня уточнить гостей и остаток оплаты, накануне и в сам день пройти чек-лист.
import type { FieldDef } from '@crm/shared/fields';
import type { DateStart, Executor, FormField, Operand, ProcessDef, Step } from '@crm/shared/process';
import { calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, back, branch, choice, condition, end, field, hours, money, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { holdFlow, payFor, wasHere } from '../recipes/bookings.ts';
import { tuned } from '../recipes/book.ts';
import { workHours } from '../recipes/fixing.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { askPay, count, dropPay, onlyFor, REFUSED, someone, untilDay } from '../recipes/orders.ts';
import { aboutUs, aboutUsSet, byHand, callMe, inquiry, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, howMany, tell } from '../recipes/steps.ts';
import { terms } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { owe } from './front.ts';
import { ACCOUNT, base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';
import { samplePapers } from './paperwork.ts';

const PARTIES = 'bases.parties';
const LINES = 'bases.party_lines';
const MEN = 'bases.contractors';
const D = { base: PARTIES, key: 'pty', desk: role('manager') };
const KINDS = [choice('wedding', 'Свадьба', 'pink'), choice('birth', 'День рождения', 'violet'), choice('kids', 'Детский праздник', 'gold'), choice('corp', 'Корпоратив', 'blue'), choice('feast', 'Банкет или кейтеринг', 'green'), choice('other', 'Другое', 'slate')];
/** Каждый год повторяются эти праздники, свадьба нет. */
const YEARLY = ['birth', 'kids', 'corp'];

const hosts = clients(client.from, client.agree, client.last);
const parties: FieldDef[] = [
  field('pty_name', 'Праздник', 'text', { ...must, hint: 'Например, «Свадьба: Анна»' }), field('pty_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('pty_kind', 'Что празднуем', 'list', { options: KINDS }),
  field('pty_day', 'Дата', 'date', { hint: 'По ней приходят все задачи. Перенесли? Поставьте новую, и задачи придут к ней' }), field('pty_time', 'Во сколько', 'text', { hint: 'Начало и до которого часа' }), field('pty_where', 'Где', 'text'), field('pty_guests', 'Гостей', 'number'),
  field('pty_status', 'Статус', 'list', {
    initial: { value: 'new' },
    options: [choice('new', 'Заявка', 'slate'), choice('talk', 'Готовим смету', 'violet'), choice('hold', 'Ждём предоплату', 'gold'), choice('sure', 'Подтверждён', 'blue'), choice('done', 'Прошёл⟨праздник⟩', 'green'), choice('cancel', 'Отменён', 'red')],
  }),
  field('pty_menu', 'Меню и программа', 'long'), field('pty_sum', 'Сумма для клиента', 'money'), field('pty_pre', 'Предоплата', 'money'), field('pty_hold', 'Ждём предоплату до', 'date'),
  field('pty_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'pty_pay', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('pty_left', 'Осталось заплатить', 'formula', { resultType: 'money', expr: '{pty_sum} - {pty_paid}' }),
  field('pty_cost', 'Наши расходы по смете', 'rollup', { linkBaseId: LINES, via: 'ptl_party', op: 'sum', of: 'ptl_cost', where: all(when('ptl_state', 'ne', 'off')) }), field('pty_gain', 'Заработаем', 'formula', { resultType: 'money', expr: '{pty_sum} - {pty_cost}' }),
  field('pty_who', 'Кто ведёт', 'user', { owner: true }), field('pty_why', 'Почему отказались', 'list', { options: REFUSED, showWhen: all(when('pty_status', 'eq', 'cancel')) }), field('pty_photo', 'Фото с праздника', 'file'), field('pty_note', 'Пожелания', 'long'),
];
const lines: FieldDef[] = [
  field('ptl_name', 'Что нужно', 'text', { ...must, hint: 'Ведущий, торт, аренда зала, меню на гостя' }), field('ptl_party', 'Праздник', 'link', { ...must, linkBaseId: PARTIES }), field('ptl_who', 'Подрядчик', 'link', { linkBaseId: MEN }),
  field('ptl_count', 'Количество', 'number', { ...must, initial: { value: 1 } }), field('ptl_price', 'Цена для клиента', 'money'), field('ptl_sum', 'Сумма', 'formula', { resultType: 'money', expr: '{ptl_count} * {ptl_price}' }), field('ptl_cost', 'Сколько платим мы', 'money', { hint: 'За всё, а не за штуку. Клиент этого не видит' }), field('ptl_paid', 'Уже заплатили', 'money', { hint: 'Складывает процесс «Заплатили подрядчику»' }),
  field('ptl_state', 'Договорились?', 'list', { initial: { value: 'need' }, options: [choice('need', 'Ещё нет', 'orange'), choice('asked', 'Ждём ответ', 'gold'), choice('sure', 'Да, подтвердили', 'green'), choice('paid', 'Рассчитались', 'blue'), choice('own', 'Делаем сами', 'teal'), choice('off', 'Убрали из сметы', 'slate')] }),
  field('ptl_hour', 'К какому часу', 'text'), field('ptl_day', 'День праздника', 'lookup', { via: 'ptl_party', of: 'pty_day', partial: true }),
];
const men: FieldDef[] = [
  field('pct_name', 'Имя или компания', 'text', must), field('pct_kind', 'Чем помогает', 'list', { options: [choice('host', 'Ведущий', 'violet'), choice('music', 'Музыка и звук', 'blue'), choice('photo', 'Фото и видео', 'teal'), choice('decor', 'Декор и цветы', 'pink'), choice('food', 'Кухня и торт', 'orange'), choice('place', 'Площадка', 'green'), choice('show', 'Шоу и аниматоры', 'gold'), choice('other', 'Другое', 'slate')] }),
  field('pct_phone', 'Телефон', 'phone'), field('pct_email', 'Почта', 'email'), field('pct_price', 'Сколько берёт', 'text'), field('pct_jobs', 'Праздников с нами', 'rollup', { linkBaseId: LINES, via: 'ptl_who', op: 'count', where: all(when('ptl_state', 'in', ['sure', 'paid'])) }), field('pct_note', 'Заметка', 'long'),
];
const bases: Record<string, FieldDef[]> = { clients: hosts, parties, party_lines: lines, contractors: men, payments: payments(payFor(D, 'За какой праздник')) };

const manager: Executor = role('manager');
const host: Executor = role('party_host');
/** Тот, кто ведёт этот праздник. */
const his = someone('row.pty_who', 'manager');
const set = (id: string, to: Record<string, Operand>): Step => record(id, 'update', PARTIES, 'source', to);
const self = (id: string): Step => ({ id, kind: 'record', op: 'find', baseId: PARTIES, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] });
/** «Гостей: 30.» или ничего, если их ещё не посчитали. */
const guests = (id: string): Step => count(`${id}_crowd`, 'Сколько гостей', 'text', { expr: 'если({row.pty_guests} > 0; текст("Гостей: "; {row.pty_guests}; "."); "")' });
const mine = (id: string, ...s: string[]) => all(when('ptl_party', 'has', { ref: `step.${id}.rowId` }), when('ptl_state', 'in', s));
const onDay = (n: number, dir: 'before' | 'after', time: string, statuses: string[], missed = true): DateStart => ({ kind: 'date', baseId: PARTIES, field: 'pty_day', shift: { n, unit: 'day', dir }, time, missed, filter: all(when('pty_status', 'in', statuses)) });
const sum = (id: string, name: string, baseId: string, of: string, filter: ReturnType<typeof all>): Step => ({ id: `${id}_step`, kind: 'total', baseId, filter, op: 'sum', of, field: field(id, name, 'money') });

const about = (id: string): FormField[] => [field(`${id}_kind`, 'Что празднуем', 'list', { ...must, options: KINDS }), field(`${id}_day`, 'Дата', 'date', { hint: 'Ещё не решили? Оставьте пустой' }), field(`${id}_guests`, 'Сколько гостей', 'number'), field(`${id}_where`, 'Где', 'text', { hint: 'Если место уже есть' })];
const aboutSet = (id: string, who: string): Record<string, Operand> => ({ pty_name: { expr: `текст({data.${id}_kind}; ": "; {${who}})` }, pty_kind: ref(`data.${id}_kind`), pty_day: ref(`data.${id}_day`), pty_guests: ref(`data.${id}_guests`), pty_where: ref(`data.${id}_where`), pty_note: ref(`data.${id}_wish`), pty_status: val('new') });
const busy = (id: string) => howMany(`${id}_busy`, 'Праздников в этот день', PARTIES, all(when('pty_day', 'eq', { ref: `data.${id}_day` }), when('pty_status', 'in', ['hold', 'sure'])));

const partyLink: ProcessDef = def({
  start: { kind: 'link' }, title: 'Заявка на праздник: {{data.pyl_name}}', form: [...callMe('pyl'), ...about('pyl'), field('pyl_wish', 'Что хотите', 'long'), ...aboutUs('pyl')],
  steps: [
    busy('pyl'),
    ...inquiry('pyl', {
      base: PARTIES, client: 'pty_client', set: aboutSet('pyl', 'data.pyl_name'), asks: 'manager', person: aboutUsSet('pyl'),
      action: 'обсуждает праздник: {{data.pyl_kind}}, {{data.pyl_name}}, {{data.pyl_phone}}, {{data.pyl_day}}. Других праздников в этот день: {{data.pyl_busy}}',
      talk: {
        label: 'Готовим смету', form: [field('pyl_when', 'Когда праздник', 'date', { ...must, default: ref('data.pyl_day') }), field('pyl_time', 'Во сколько', 'text'), field('pyl_people', 'Гостей', 'number', { default: ref('data.pyl_guests') }), field('pyl_place', 'Где', 'text', { default: ref('data.pyl_where') }), field('pyl_note', 'О чём договорились', 'long', { default: ref('data.pyl_wish') })],
        set: { pty_day: ref('data.pyl_when'), pty_time: ref('data.pyl_time'), pty_guests: ref('data.pyl_people'), pty_where: ref('data.pyl_place'), pty_note: ref('data.pyl_note'), pty_status: val('talk') },
      },
      lost: { options: REFUSED, silent: 'quiet', set: (why) => ({ pty_status: val('cancel'), pty_why: why }) },
    }),
  ],
});
const partyNew: ProcessDef = def({
  title: 'Новый праздник: {{data.pyn_kind}}', form: [...whoIs('pyn'), ...about('pyn'), field('pyn_time', 'Во сколько', 'text'), field('pyn_wish', 'О чём договорились', 'long')],
  steps: byHand('pyn', { base: PARTIES, client: 'pty_client', set: { ...aboutSet('pyn', 'data.pyn_name'), pty_name: { expr: 'текст({data.pyn_kind}; ": "; если(пусто({data.pyn_client}); {data.pyn_name}; {data.pyn_client.cl_name}))' }, pty_time: ref('data.pyn_time') }, steps: (n) => [record(`pyn_talk${n}`, 'update', PARTIES, `step:pyn_card${n}`, { pty_status: val('talk') })] }),
});
const note = (id: string, by: { expr: string }): Step => ({ ...count('pyf_note', 'Подсказка', 'text', by), id });
/** Смета собирается из строк, клиент отвечает по ссылке или по телефону, и к ней возвращаются, пока он не согласится. */
const offer: ProcessDef = def({
  start: { kind: 'row', baseId: PARTIES, on: 'change', filter: all(when('pty_status', 'eq', 'talk')) }, title: 'Смета: {{row.pty_name}}',
  steps: [
    self('pyf_self'),
    {
      id: 'pyf_race', kind: 'parallel', join: 'first', branches: [
        branch('pyf_go', 'Договариваемся', null,
          note('pyf_say', { expr: 'если(пусто({data.pyt_wish}); "Строки сметы впишите на странице «Праздники», в блоке «Добавить в смету»."; текст("Клиент просит изменить: "; {data.pyt_wish}))' }),
          task('pyf_make', his, 'собирает смету: {{row.pty_name}}, {{row.pty_day}}, гостей: {{row.pty_guests}}. {{data.pyf_note}}', workdays(2), [
            field('pyf_menu', 'Меню и программа', 'long', { default: ref('row.pty_menu') }), field('pyf_sum', 'Сумма для клиента', 'money', { hint: 'Пусто: посчитается по строкам сметы' }), field('pyf_pre', 'Предоплата', 'money', { default: ref('row.pty_pre'), hint: 'Пусто: дата подтверждена без предоплаты' }),
            field('pyf_until', 'Ждём предоплату до', 'date', { showWhen: all(when('pyf_pre', 'filled')), default: { expr: 'плюсдней(сегодня(); 3)' } }),
          ], { late: 'lead' }),
          sum('pyf_lines', 'Сумма по смете', LINES, 'ptl_sum', mine('pyf_self', 'need', 'asked', 'sure', 'paid', 'own')), count('pyf_total', 'Итого для клиента', 'money', { expr: 'если(пусто({data.pyf_sum}); {data.pyf_lines}; {data.pyf_sum})' }),
          condition('pyf_right', 'Сумма известна?',
            branch('pyf_right_yes', 'Да', all(when('data.pyf_total', 'gt', 0), when('data.pyf_total', 'gte', { ref: 'data.pyf_pre' }))), branch('pyf_free', 'Да, без предоплаты', all(when('data.pyf_total', 'gt', 0), when('data.pyf_pre', 'empty'))),
            branch('pyf_right_no', 'Нет', null, note('pyf_fix', { expr: '"Проверьте числа: впишите сумму или строки сметы, а предоплата должна быть не больше всей суммы."' }), back('pyf_redo', 'pyf_make'))),
          set('pyf_save', { pty_menu: ref('data.pyf_menu'), pty_sum: ref('data.pyf_total'), pty_pre: ref('data.pyf_pre'), pty_hold: ref('data.pyf_until') }),
          guests('pyf'),
          ...terms('pyt', {
            who: manager, client: 'row.pty_client', redo: 'pyf_say', agree: 'Согласны', text: 'Здравствуйте! Смета готова: {{row.pty_name}}, {{row.pty_day}}. {{data.pyf_crowd}} {{row.pty_menu}} Сумма: {{row.pty_sum}}. Посмотрите и ответьте, всё ли подходит.',
            page: 'отвечает на смету: {{row.pty_name}}, {{row.pty_day}}. {{data.pyf_crowd}} {{row.pty_menu}} Сумма: {{row.pty_sum}}, предоплата: {{row.pty_pre}}', ask: 'узнаёт ответ на смету: {{row.pty_client}}, {{row.pty_name}}, {{row.pty_sum}}. {{data.pyt_how}}', news: 'Клиент ответил на смету: {{row.pty_name}}, {{data.pyt_said}}',
            yes: [condition('pyf_wait', 'Нужна предоплата?', branch('pyf_wait_yes', 'Да', all(when('row.pty_pre', 'gt', 0)), set('pyf_hold', { pty_status: val('hold') })), branch('pyf_wait_no', 'Нет', null, set('pyf_sure', { pty_status: val('sure') })))],
            no: [set('pyf_lost', { pty_status: val('cancel'), pty_why: ref('data.pyt_why') })],
          })),
        branch('pyf_off', 'Праздник отменили', null, { id: 'pyf_watch', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pty_status', 'eq', 'cancel')) }),
      ],
    },
  ],
});
const week: ProcessDef = def({
  start: onDay(7, 'before', '10:00', ['sure']), title: 'Подрядчики: {{row.pty_name}}, {{row.pty_day}}',
  steps: [
    self('pyw_self'), howMany('pyw_left', 'Ещё не подтвердили', LINES, mine('pyw_self', 'need', 'asked')),
    condition('pyw_any', 'Кто-то ещё не подтвердил?',
      branch('pyw_any_yes', 'Да', all(when('data.pyw_left', 'gt', 0)),
        task('pyw_ask', host, 'звонит подрядчикам и подтверждает день и час: {{row.pty_name}}, {{row.pty_day}}. Ещё не подтвердили: {{data.pyw_left}}', workdays(1), [
          field('pyw_said', 'Что получилось', 'list', { ...must, options: [choice('all', 'Подтвердили все', 'green'), choice('some', 'Ещё не все', 'gold')] }), field('pyw_day', 'Когда позвонить снова', 'date', { ...onlyFor('pyw_said', 'some'), default: { expr: 'плюсдней(сегодня(); 1)' } }),
        ], { late: 'lead' }),
        condition('pyw_what', 'Подтвердили все?',
          branch('pyw_all', 'Да', all(when('data.pyw_said', 'eq', 'all')), { ...record('pyw_mark', 'update', LINES, 'filter', { ptl_state: val('sure') }), filter: mine('pyw_self', 'need', 'asked') } as Step),
          branch('pyw_some', 'Нет', null, untilDay('pyw_wait', 'data.pyw_day'), condition('pyw_still', 'Праздник ещё впереди?', branch('pyw_still_yes', 'Да', all(when('row.pty_status', 'eq', 'sure'), when('row.pty_day', 'gte', { ref: 'today' })), back('pyw_again', 'pyw_left_step')), branch('pyw_still_no', 'Нет', null))))),
      branch('pyw_any_no', 'Нет', null)),
  ],
});
const final: ProcessDef = def({
  start: onDay(3, 'before', '10:00', ['sure']), title: 'Последние детали: {{row.pty_name}}, {{row.pty_day}}',
  steps: [
    self('pyz_self'),
    task('pyz_ask', his, 'уточняет с клиентом гостей, меню и время: {{row.pty_client}}, {{row.pty_name}}, {{row.pty_day}}', workdays(1), [
      field('pyz_guests', 'Сколько будет гостей', 'number', { default: ref('row.pty_guests') }), field('pyz_time', 'Во сколько', 'text', { default: ref('row.pty_time') }), field('pyz_where', 'Где', 'text', { default: ref('row.pty_where') }), field('pyz_menu', 'Меню и программа', 'long', { default: ref('row.pty_menu') }), field('pyz_sum', 'Итоговая сумма', 'money', { ...must, default: ref('row.pty_sum') }),
    ], { late: 'lead' }),
    set('pyz_save', { pty_guests: ref('data.pyz_guests'), pty_time: ref('data.pyz_time'), pty_where: ref('data.pyz_where'), pty_menu: ref('data.pyz_menu'), pty_sum: ref('data.pyz_sum') }),
    guests('pyz'), notify('pyz_tell', host, 'Уточнили детали: {{row.pty_name}}, {{row.pty_day}}, {{row.pty_time}}. {{data.pyz_crowd}}'),
    sum('pyz_known', 'Счета клиенту', PAYMENTS, 'pm_sum', all(when('pty_pay', 'has', { ref: 'step.pyz_self.rowId' }), when('pm_status', 'in', ['wait', 'late', 'paid']))), count('pyz_rest', 'Осталось заплатить', 'money', { expr: '{row.pty_sum} - {data.pyz_known}' }),
    condition('pyz_owe', 'Клиент ещё должен?',
      branch('pyz_owe_yes', 'Да', all(when('data.pyz_rest', 'gt', 0)),
        record('pyz_bill', 'create', PAYMENTS, 'source', { pm_what: { expr: 'текст("Остаток: "; {row.pty_name})' }, pm_client: ref('row.pty_client'), pm_sum: ref('data.pyz_rest'), pm_until: { expr: 'если(дней(сегодня(); {row.pty_day}) > 1; плюсдней({row.pty_day}; -1); сегодня())' }, pm_status: val('wait'), pty_pay: ref('step.pyz_self.rowId') }),
        tell('pyz_say', 'row.pty_client', 'Здравствуйте! До праздника осталось совсем немного: {{row.pty_day}}, {{row.pty_time}}. {{data.pyz_crowd}} Осталось оплатить {{data.pyz_rest}}, до {{step.pyz_bill.pm_until}}.', ...askPay('pyzr', manager, 'просит оплатить остаток: {{row.pty_client}}, {{row.pty_name}}, {{data.pyz_rest}}, до {{step.pyz_bill.pm_until}}', workHours(4), 'step:pyz_bill'))),
      branch('pyz_owe_no', 'Нет', null)),
  ],
});
const yes = (id: string, name: string) => field(id, name, 'bool');
const day: ProcessDef = def({
  start: onDay(1, 'before', '09:00', ['sure']), title: '{{row.pty_name}}, {{row.pty_day}}',
  steps: [
    self('pyd_self'),
    condition('pyd_eve', 'Праздник ещё впереди?',
      branch('pyd_eve_yes', 'Да', all(when('row.pty_day', 'gt', { ref: 'today' })),
        task('pyd_check', host, 'проверяет, всё ли готово к завтрашнему дню: {{row.pty_name}}, {{row.pty_time}}, {{row.pty_where}}, гостей: {{row.pty_guests}}', hours(8), [
          yes('pyd_place', 'Площадка и мебель'), yes('pyd_food', 'Меню, продукты и посуда'), yes('pyd_men', 'Подрядчики знают, к какому часу быть'), yes('pyd_sound', 'Звук, свет и декор'), field('pyd_wrong', 'Что ещё не готово', 'long', { hint: 'Пусто: готово всё. Иначе об этом сразу узнают менеджер и управляющий' }),
        ], { late: 'lead', view: ['row.pty_menu', 'row.pty_note'] }),
        condition('pyd_bad', 'Что-то не готово?', branch('pyd_bad_yes', 'Да', all(when('data.pyd_wrong', 'filled')), notify('pyd_tell1', manager, 'Завтра праздник, а готово не всё: {{row.pty_name}}. {{data.pyd_wrong}}'), notify('pyd_tell2', role('owner'), 'Завтра праздник, а готово не всё: {{row.pty_name}}. {{data.pyd_wrong}}')), branch('pyd_bad_no', 'Нет', null)),
        untilDay('pyd_wait', 'row.pty_day')),
      branch('pyd_eve_no', 'Нет', null)),
    condition('pyd_today', 'Праздник сегодня?', branch('pyd_today_yes', 'Да', all(when('row.pty_status', 'eq', 'sure'), when('row.pty_day', 'lte', { ref: 'today' }))), branch('pyd_today_no', 'Нет', null, end('pyd_moved', 'День перенесли или праздник отменили', 'ok'))),
    task('pyd_run', host, 'проводит праздник: {{row.pty_name}}, {{row.pty_time}}, {{row.pty_where}}, гостей: {{row.pty_guests}}', { n: 1, unit: 'day' }, [
      yes('pyd_met', 'Подрядчики приехали вовремя'), yes('pyd_guests', 'Гостей встретили'), yes('pyd_plan', 'Меню и программа прошли по плану'), yes('pyd_clean', 'Всё убрали и вернули'), field('pyd_note', 'Что пошло не так', 'long'), field('pyd_photo', 'Фото с праздника', 'file'),
    ], { late: 'lead', view: ['row.pty_menu', 'row.pty_note'] }),
    set('pyd_done', { pty_status: val('done'), pty_photo: ref('data.pyd_photo') }), wasHere('pyd', 'row.pty_client'),
  ],
});
const after: ProcessDef = def({
  start: onDay(1, 'after', '11:00', ['done']), title: 'После праздника: {{row.pty_name}}',
  steps: [
    self('pya_self'), sum('pya_cost', 'Подрядчикам по смете', LINES, 'ptl_cost', mine('pya_self', 'need', 'asked', 'sure')), sum('pya_gave', 'Из них уже заплатили', LINES, 'ptl_paid', mine('pya_self', 'need', 'asked', 'sure')),
    count('pya_rest', 'Осталось заплатить подрядчикам', 'money', { expr: 'макс({data.pya_cost} - {data.pya_gave}; 0)' }),
    condition('pya_owe', 'Нужно рассчитаться с подрядчиками?',
      branch('pya_owe_yes', 'Да', all(when('data.pya_rest', 'gt', 0)),
        task('pya_pay', manager, 'рассчитывается с подрядчиками: {{row.pty_name}}, осталось {{data.pya_rest}}', workdays(2), [field('pya_sum', 'Сколько заплатили сейчас', 'money', { ...must, default: ref('data.pya_rest'), hint: 'Всё уже отдали раньше? Впишите ноль' }), field('pya_doc', 'Чеки и расписки', 'file')], { late: 'lead' }),
        condition('pya_some', 'Сумма больше нуля?', branch('pya_some_yes', 'Да', all(when('data.pya_sum', 'gt', 0)), money('pya_out', 'expense', 'categories.contractors', ACCOUNT, ref('data.pya_sum'), 'Подрядчики: {{row.pty_name}}')), branch('pya_some_no', 'Нет', null)), { ...record('pya_mark', 'update', LINES, 'filter', { ptl_state: val('paid') }), filter: mine('pya_self', 'need', 'asked', 'sure') } as Step),
      branch('pya_owe_no', 'Нет', null)),
    tell('pya_say', 'row.pty_client', 'Здравствуйте! Спасибо, что доверили нам праздник. Всё ли понравилось? Напишите пару слов в ответ, нам это важно. Будем рады и отзыву на картах.',
      task('pya_call', manager, 'узнаёт, всё ли понравилось, и просит отзыв: {{row.pty_client}}, {{row.pty_name}}', workdays(2), [field('pya_mark', 'Что сказал клиент', 'list', { ...must, options: [choice('good', 'Всё понравилось', 'green'), choice('fine', 'В целом хорошо', 'gold'), choice('bad', 'Недоволен', 'red')] }), field('pya_words', 'Его слова', 'long')]),
      condition('pya_bad', 'Клиент недоволен?', branch('pya_bad_yes', 'Да', all(when('data.pya_mark', 'eq', 'bad')), notify('pya_tell', role('owner'), 'Клиент недоволен праздником: {{row.pty_client}}, {{row.pty_name}}. {{data.pya_words}}')), branch('pya_bad_no', 'Нет', null))),
  ],
});
/** Подрядчикам платят и заранее: аванс сразу в расходах, а после праздника останется остаток. */
const payMan: ProcessDef = def({
  title: 'Подрядчику: {{data.pyp_line}}, {{data.pyp_sum}}',
  form: [
    field('pyp_line', 'За что платим', 'link', { ...must, linkBaseId: LINES, where: all(when('ptl_state', 'in', ['need', 'asked', 'sure'])), hint: 'Строка сметы. Рассчитались полностью? Строка закроется сама' }), field('pyp_sum', 'Сколько заплатили', 'money', must), field('pyp_doc', 'Чек или расписка', 'file'),
  ],
  steps: [
    condition('pyp_right', 'Сумма больше нуля?', branch('pyp_right_yes', 'Да', all(when('data.pyp_sum', 'gt', 0))), branch('pyp_right_no', 'Нет', null, end('pyp_stop', 'Сумма должна быть больше нуля'))),
    { ...record('pyp_add', 'update', LINES, 'ref:data.pyp_line', {}), set: [{ fieldId: 'ptl_paid', op: 'add', value: ref('data.pyp_sum') }] } as Step,
    money('pyp_out', 'expense', 'categories.contractors', ACCOUNT, ref('data.pyp_sum'), 'Подрядчик: {{data.pyp_line}}, {{data.pyp_line.ptl_party}}'),
    condition('pyp_all', 'Заплатили всё?', branch('pyp_all_yes', 'Да', all(when('data.pyp_line.ptl_cost', 'gt', 0), when('step.pyp_add.ptl_paid', 'gte', { ref: 'data.pyp_line.ptl_cost' })), record('pyp_shut', 'update', LINES, 'ref:data.pyp_line', { ptl_state: val('paid') })), branch('pyp_all_no', 'Нет', null)),
  ],
});
const year: ProcessDef = def({
  start: { ...onDay(300, 'after', '11:00', ['done'], false), filter: all(when('pty_status', 'eq', 'done'), when('pty_kind', 'in', YEARLY)) }, title: 'Скоро снова праздник: {{row.pty_name}}',
  steps: [
    condition('pyy_may', 'Клиент разрешил писать?',
      branch('pyy_may_yes', 'Да', all(when('row.pty_client.cl_agree', 'eq', true)), tell('pyy_say', 'row.pty_client', 'Здравствуйте! Почти год назад мы вместе отмечали: {{row.pty_name}}. Скоро снова праздник, и мы будем рады помочь. Ответьте на это сообщение, и мы предложим идеи.', task('pyy_call', manager, 'предлагает отметить праздник снова: {{row.pty_client}}, {{row.pty_name}}, в прошлый раз {{row.pty_day}}', workdays(3)))),
      branch('pyy_may_no', 'Нет', null, task('pyy_ring', manager, 'звонит и предлагает отметить праздник снова: {{row.pty_client}}, {{row.pty_name}}, в прошлый раз {{row.pty_day}}', workdays(3)))),
  ],
});
const off: ProcessDef = def({
  start: { kind: 'row', baseId: PARTIES, on: 'change', filter: all(when('pty_status', 'eq', 'cancel')) }, title: 'Отмена: {{row.pty_name}}',
  steps: [
    self('pyo_self'), howMany('pyo_men', 'С кем уже договорились', LINES, mine('pyo_self', 'asked', 'sure')),
    condition('pyo_any', 'С подрядчиками уже договорились?', branch('pyo_any_yes', 'Да', all(when('data.pyo_men', 'gt', 0)), task('pyo_tell', host, 'отменяет подрядчиков: {{row.pty_name}}, {{row.pty_day}}, договорились с {{data.pyo_men}}', workdays(1), [], { late: 'lead' })), branch('pyo_any_no', 'Нет', null)),
    ...dropPay('pyo', { order: 'step.pyo_self.rowId', link: 'pty_pay', who: manager, ask: 'решает, вернуть ли деньги за отменённый праздник: {{row.pty_client}}, {{row.pty_name}}, заплатил {{data.pyo_paid}}', comment: 'Возврат: {{row.pty_name}}' }),
  ],
});

const flows = () => ({
  party_link: process({ group: 'sales', gain: 'Ни одна заявка не теряется, а менеджер сразу видит, занят ли этот день.', name: 'Заявка на праздник', about: 'Ссылку ставят на сайт и в профиль. Клиент пишет, что празднует, когда и сколько гостей, а менеджер перезванивает в течение рабочего часа.', icon: 'globe', kind: 'sales', def: partyLink }, bases),
  party_new: process({ group: null, name: 'Новый праздник', about: 'Клиент позвонил или пришёл: запишите, что, когда и на сколько гостей. Дальше придёт задача собрать смету.', icon: 'calendar', kind: 'sales', def: partyNew }, bases),
  party_offer: process({ group: 'sales', gain: 'Смета доведена до ответа: клиент согласен, просит изменить или отказался, и причина записана.', name: 'Смета праздника', about: 'Менеджер собирает смету из строк, клиент отвечает по ссылке или по телефону. Просит изменить? Смета вернётся в работу.', icon: 'receipt', kind: 'sales', def: offer }, bases),
  party_hold: process({
    group: 'money', gain: 'Дату не держат для того, кто не заплатит: срок вышел, и вы сразу решаете, что с ней.', name: 'Предоплата за праздник', about: 'Клиент узнаёт, сколько внести и до какого дня. Деньги пришли: дата подтверждена. Не пришли: менеджер решает, подождать или отпустить дату.', icon: 'wallet', kind: 'payments',
    def: holdFlow('pyh', D, {
      title: 'Предоплата: {{row.pty_name}}', what: { expr: 'текст("Предоплата: "; {row.pty_name})' }, text: 'Здравствуйте! Держим для вас дату {{row.pty_day}}: {{row.pty_name}}. Чтобы она осталась за вами, внесите предоплату {{row.pty_pre}} до {{row.pty_hold}}.',
      ask: 'просит предоплату {{row.pty_pre}} до {{row.pty_hold}}: {{row.pty_client}}, {{row.pty_name}}', late: 'решает, что с датой: предоплата не пришла. {{row.pty_name}}, {{row.pty_day}}', news: 'Предоплата пришла, дата подтверждена: {{row.pty_name}}, {{row.pty_day}}',
    }),
  }, bases),
  party_week: process({ group: 'visits', gain: 'Никто не забудет приехать: каждого подрядчика подтвердили заранее.', asks: { days: { name: 'За сколько дней до праздника подтверждать', at: 'start.shift.n', min: 1, max: 60 } }, name: 'Подтвердить подрядчиков', about: 'Заранее, до праздника, координатору приходит задача обзвонить всех, кто ещё не подтвердил день и час. Не все ответили? Напомнят снова.', icon: 'users', kind: 'jobs', def: week }, bases),
  party_final: process({ group: 'visits', gain: 'Число гостей, меню и деньги уточнены до праздника, а не в его разгар.', asks: { days: { name: 'За сколько дней до праздника уточнять', at: 'start.shift.n', min: 1, max: 30 } }, name: 'Гости, меню и остаток оплаты', about: 'Незадолго до праздника менеджер уточняет, сколько будет гостей и что изменилось, а клиент получает счёт на остаток.', icon: 'clipboard-check', kind: 'jobs', def: final }, bases),
  party_day: process({ group: 'visits', gain: 'Накануне видно, что не готово, и ещё есть время это исправить.', name: 'День праздника', about: 'Накануне координатор проходит чек-лист: площадка, меню, подрядчики, звук. В сам день отмечает, как всё прошло.', icon: 'list-checks', kind: 'jobs', def: day }, bases),
  party_after: process({ group: 'clients', gain: 'С подрядчиками рассчитались, расход записан, а клиента спросили, всё ли понравилось.', name: 'После праздника', about: 'На следующий день: остаток подрядчикам одной суммой в финансы и просьба об отзыве.', icon: 'star', kind: 'jobs', def: after }, bases),
  party_year: process({ group: 'clients', gain: 'Клиент возвращается каждый год, потому что о его празднике вы вспомнили первыми.', asks: { days: { name: 'Через сколько дней после праздника звать снова', hint: '300: за два месяца до новой даты', at: 'start.shift.n', min: 200, max: 360 } }, name: 'Отметить праздник снова', about: 'Дни рождения и корпоративы повторяются. Незадолго до новой даты клиента зовут снова.', icon: 'repeat', kind: 'clients', def: year }, bases),
  party_off: process({ group: null, name: 'Праздник отменили', about: 'Счета больше не ждут, координатор отменяет подрядчиков, а если клиент уже заплатил, менеджеру придёт задача вернуть деньги.', icon: 'circle-x', kind: 'jobs', def: off }, bases),
  party_paid: process({ group: null, name: 'Заплатили подрядчику', about: 'Аванс или вся сумма, до праздника или в сам день: расход сразу в финансах, а после праздника останется отдать только остаток.', icon: 'wallet', kind: 'payments', def: payMan }, bases),
  ...tuned(moneyRecipes(), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const month = rows('month', 'Праздники по дням', PARTIES, 'calendar', 'pty_day', ['pty_name', 'pty_status', 'pty_guests'], only(is('pty_status', 'in', ['hold', 'sure', 'done'])));

export const events: Builtin = {
  id: 'events', icon: 'star', name: 'Праздники, банкеты и кейтеринг',
  about: 'Каждый праздник ведёт сама дата: смета и предоплата, подрядчики подтверждены за неделю, гости и меню уточнены за три дня, накануне чек-лист. После праздника расчёт с подрядчиками и отзыв.',
  group: 'travel', words: 'свадьба мероприятие корпоратив ивент организатор торжество день рождения аниматор ведущий смета', fits: ['Организация свадеб', 'Детские праздники', 'Корпоративы и мероприятия', 'Выездное питание', 'Банкетный зал', 'Ведущий с командой'],
  lacks: 'Продукты, рецепты и рассадка гостей здесь не ведутся. Два праздника в один день система не запрещает, но менеджер увидит, что день занят. Договор это образец текста, проверьте его с юристом.', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'debts', 'from'),
        { name: 'Сколько приносят праздники', about: 'Праздники этого года по видам: сколько их было, на какую сумму и сколько осталось после подрядчиков', roles: ['owner'], config: report('base', PARTIES, { view: 'table', period: period('year', 'pty_day'), filter: only(is('pty_status', 'eq', 'done')), groups: [{ field: 'pty_kind' }], measures: [amount('n', 'Праздников'), calc('sum', 'На сумму', 'sum', 'pty_sum'), calc('cost', 'Подрядчикам', 'sum', 'pty_cost'), calc('gain', 'Заработали', 'sum', 'pty_gain')] }) },
        { name: 'Почему отказываются от праздника', about: 'Причины отказов за последние 90 дней: цена, сроки или выбрали других', roles: ['manager', 'owner'], config: report('base', PARTIES, { view: 'shares', period: period('days90'), filter: only(is('pty_status', 'eq', 'cancel')), groups: [{ field: 'pty_why' }], measures: [amount('n', 'Отказов', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Праздники⟨мероприятия⟩', icon: 'star', roles: ['manager'],
          blocks: [
            tasks, start('party_new', 'party_paid'), rows('board', 'Все праздники', PARTIES, 'board', 'pty_status', ['pty_name', 'pty_day', 'pty_guests', 'pty_sum']),
            { id: 'add', kind: 'form', width: 'half', title: 'Добавить в смету', baseId: LINES, fields: ['ptl_party', 'ptl_name', 'ptl_who', 'ptl_state', 'ptl_count', 'ptl_price', 'ptl_cost', 'ptl_hour'] },
            { ...rows('lines', 'О чём ещё нужно договориться', LINES, 'table', null, ['ptl_name', 'ptl_party', 'ptl_who', 'ptl_day', 'ptl_state'], only(is('ptl_state', 'in', ['need', 'asked']))), width: 'half' }, owe, month,
          ],
        },
        {
          name: 'Подготовка праздников', icon: 'list-checks', roles: ['party_host'],
          blocks: [
            tasks, { ...rows('near', 'Ближайшие праздники', PARTIES, 'table', null, ['pty_name', 'pty_day', 'pty_time', 'pty_where', 'pty_guests', 'pty_client'], only(is('pty_status', 'eq', 'sure'), is('pty_day', 'soon', 14))), width: 'half' },
            rows('who', 'Кто и к какому часу', LINES, 'table', null, ['ptl_party', 'ptl_day', 'ptl_hour', 'ptl_name', 'ptl_who', 'ptl_state'], only(is('ptl_day', 'soon', 14), is('ptl_state', 'ne', 'off'))), month, rows('men', 'Подрядчики', MEN, 'table', null, ['pct_name', 'pct_kind', 'pct_phone', 'pct_jobs']),
          ],
        },
        {
          name: 'Праздники в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            show('count', 'third', 'Праздников в этом месяце', report('base', PARTIES, { view: 'number', compare: 'prev', period: period('month', 'pty_day'), filter: only(is('pty_status', 'in', ['sure', 'done'])), measures: [amount('n', 'Праздников')] })),
            show('gain', 'third', 'Заработали за месяц', report('base', PARTIES, { view: 'number', compare: 'prev', period: period('month', 'pty_day'), filter: only(is('pty_status', 'eq', 'done')), measures: [calc('sum', 'После подрядчиков', 'sum', 'pty_gain')] })),
            show('wait', 'third', 'Ждём от клиентов', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), measures: [calc('sum', 'Ждём', 'sum', 'pm_sum')] })),
            tasks, { ...rows('near', 'Праздники на месяц вперёд', PARTIES, 'table', null, ['pty_name', 'pty_day', 'pty_sum', 'pty_left', 'pty_gain'], only(is('pty_status', 'in', ['hold', 'sure']), is('pty_day', 'soon', 31))), width: 'half' }, month,
            text('begin', '# С чего начать\n- **Люди.** На странице «Сотрудники» дайте роль «Менеджер» тому, кто говорит с клиентами, и «Координатор» тому, кто готовит праздник. Сотрудников пока нет? Возьмите обе роли себе.\n- **Подрядчики.** Впишите тех, с кем работаете: ведущих, музыку, декор, кухню.\n- **Праздники, которые уже договорены.** Добавьте их в базу со статусом «Подтверждён»: задачи придут к их датам.\n- **Смета.** Строки добавляет менеджер на своей странице. Клиент видит только свою цену, ваши расходы нет.\n- **Деньги.** Пришла оплата? Менеджер ставит «Оплачено» в списке «Кто ещё не заплатил». Дали подрядчику аванс: кнопка «Заплатили подрядчику».\n- **Ссылка.** Адрес формы для клиентов лежит в процессе «Заявка на праздник».\n\nВсё готово? Администратор может убрать этот блок.'),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service', 'contractors', 'refunds') }, inbox: INBOX, processes: flows(), kinds: kinds('sales', 'jobs', 'payments', 'clients'),
      roles: { ...roles('manager', 'owner'), party_host: { name: 'Координатор', color: 'teal', about: 'Готовит праздник: подрядчики, чек-лист и сам день', hireable: true } },
      bases: {
        ...CORE.bases, clients: clientBase(hosts), parties: { ...base('Праздники⟨мероприятия⟩', 'star', 'Что празднуем, когда, сколько гостей и на какую сумму', parties), views: { ...board('pty_status'), ...calendar('pty_day') } },
        party_lines: base('Сметы праздников', 'receipt', 'Из чего состоит праздник: цена для клиента, расход и подрядчик', lines), contractors: base('Подрядчики', 'users', 'Ведущие, музыка, декор, кухня и как с ними связаться', men), payments: paymentBase(bases.payments),
      },
      papers: samplePapers({ source: PARTIES, bases: { clients: { name: 'Клиенты', fields: hosts }, parties: { name: 'Праздники⟨мероприятия⟩', fields: parties }, party_lines: { name: 'Сметы праздников', fields: lines.filter((f) => !['ptl_cost', 'ptl_paid'].includes(f.id)) } }, total: 'pty_sum', rows: { field: 'ptl_state', in: ['need', 'asked', 'sure', 'paid', 'own'] } }, {
        party_invoice: { sample: 'invoice', name: 'Смета и счёт на праздник', about: 'Что входит в праздник, цены и сумма к оплате' }, party_contract: { sample: 'contract', name: 'Договор на праздник', about: 'Образец текста. Проверьте его с юристом' },
      }),
      rights: {
        manager: { ...v.rights('manager'), inbox: 'all', kinds: { sales: run('all'), jobs: run('all'), payments: run('own'), clients: run('all') }, bases: { clients: work, parties: work, party_lines: { ...work, remove: 'all' }, contractors: work, payments: { ...work, readonly: ['pm_booked'] } } },
        party_host: {
          ...v.rights('party_host'), kinds: { jobs: run('own') },
          bases: { clients: { ...look, hidden: ['cl_note', 'cl_email'] }, parties: { ...look, hidden: ['pty_sum', 'pty_pre', 'pty_hold', 'pty_paid', 'pty_left', 'pty_cost', 'pty_gain'] }, party_lines: { ...work, hidden: ['ptl_price', 'ptl_sum', 'ptl_cost', 'ptl_paid'] }, contractors: { ...work, hidden: ['pct_price'] } },
        },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'payroll_prepare', 'finance_settings', 'finance_close', 'payroll_approve', 'reports'], kinds: { sales: lead, jobs: lead, payments: lead, clients: lead }, bases: { clients: keep, parties: keep, party_lines: keep, contractors: keep, payments: keep, staff: look } },
      },
    };
  },
};
