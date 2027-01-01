// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Юристы и консультанты с делами: обращение, консультация, условия, документы, сроки, новости клиенту. Названия заявок короткие: сути дела на экране телефона не видно.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, Ref, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot } from '@crm/shared/slots';
import { all, back, branch, choice, CLEAR, condition, end, field, hours, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { callOff, moneyRecipes } from '../recipes/money.ts';
import { count, onlyFor, pause, REFUSED, untilDay } from '../recipes/orders.ts';
import { aboutUs, aboutUsSet, byRole, calling, callMe, newOne, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, notToday, tell, unless, withClient, weekly } from '../recipes/steps.ts';
import { firstPay, howToPay, price, right, say, split, terms } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, ROLES, roles, seen } from './common.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const CASES = 'bases.law_cases';
const DATES = 'bases.case_dates';
const WHY = [...REFUSED, choice('clash', 'Конфликт интересов', 'pink'), choice('ours', 'Не наша практика', 'teal')];
const KIND = [
  choice('dispute', 'Спор или суд', 'red'), choice('deal', 'Договоры', 'blue'), choice('family', 'Семейное', 'pink'), choice('heir', 'Наследство', 'violet'), choice('home', 'Недвижимость', 'teal'), choice('job', 'Работа и увольнение', 'orange'),
  choice('visa', 'Визы и переезд', 'gold'), choice('mark', 'Патенты и товарные знаки', 'green'), choice('biz', 'Дела бизнеса', 'brown'), choice('other', 'Другое', 'slate'),
];
/** Дело ведут: договор уже есть, а решения ещё нет. */
const ALIVE = ['docs', 'work', 'wait'];
/** По этим словам ищем совпадение, поэтому просим одно главное. */
const RIVAL = 'Фамилия или название одним словом: по нему система проверит, не работаем ли мы с этими людьми';
const people = clients(client.who, client.from, client.last, client.agree);
const cases: FieldDef[] = [
  field('cas_name', 'Дело', 'text', { ...must, hint: 'Коротко и без подробностей: название видно в уведомлениях' }), field('cas_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('cas_kind', 'О чём дело', 'list', { options: KIND }),
  field('cas_stage', 'Этап', 'list', {
    initial: { value: 'ask' },
    options: [choice('ask', 'Обращение', 'slate'), choice('meet', 'Консультация', 'violet'), choice('terms', 'Согласуем условия', 'gold'), choice('docs', 'Собираем документы', 'orange'), choice('work', 'Готовим', 'blue'), choice('wait', 'Ждём решения', 'teal'), choice('done', 'Закрыто', 'green'), choice('no', 'Не взяли', 'red')],
  }),
  field('cas_who', 'Юрист', 'user', { owner: true, initial: { ref: 'me' }, hint: 'Он видит дело, остальные юристы нет' }), field('cas_meet', 'Консультация', 'datetime', { slot: { ...newSlot(), by: 'cas_who', roles: ['roles.lawyer'], step: 30, ahead: 60 } }), field('cas_was', 'Консультация была назначена на', 'datetime', { showWhen: all(when('cas_stage', 'eq', 'no')), hint: 'Ставит отмена: само время снова свободно' }),
  field('cas_next', 'Ближайший срок', 'rollup', { linkBaseId: DATES, via: 'dln_case', op: 'min', of: 'dln_day', where: all(when('dln_status', 'eq', 'wait')) }), field('cas_tell', 'Когда рассказать клиенту', 'date', { hint: 'В этот день придёт задача написать ему новости' }),
  field('cas_story', 'Что случилось', 'long', { personal: true }), field('cas_other', 'Другая сторона', 'text', { personal: true, hint: RIVAL }), field('cas_no', 'Номер дела и где его рассматривают', 'text'), field('cas_need', 'Каких документов не хватает', 'long'),
  field('cas_fee', 'Гонорар', 'money'), field('cas_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'lwp_case', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('cas_left', 'Осталось получить', 'formula', { resultType: 'money', expr: '{cas_fee} - {cas_paid}' }), field('cas_gave', 'Вернули клиенту', 'money', { showWhen: all(when('cas_stage', 'eq', 'no')), hint: 'Ставит процесс «Дело не взяли или отменили»' }),
  field('cas_contract', 'Договор', 'file'), field('cas_files', 'Документы', 'file', { personal: true }), field('cas_result', 'Чем закончилось', 'long', { personal: true }), field('cas_closed', 'Когда закрыли', 'date'), field('cas_why', 'Почему не взяли', 'list', { options: WHY, showWhen: all(when('cas_stage', 'eq', 'no')) }),
];
const dates: FieldDef[] = [
  field('dln_what', 'Что сделать', 'text', { ...must, hint: 'Например, подать ответ или быть на заседании' }), field('dln_case', 'Дело', 'link', { ...must, linkBaseId: CASES }), field('dln_day', 'Последний день', 'date', { ...must, hint: 'Срок вписываете вы: по закону система его не считает' }), field('dln_hard', 'Пропустить нельзя', 'bool', { hint: 'Накануне узнает и управляющий' }),
  field('dln_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Впереди', 'blue'), choice('done', 'Сделано', 'green'), choice('missed', 'Пропущено', 'red'), choice('off', 'Не нужно', 'slate')] }),
  field('dln_who', 'Кто делает', 'user', { owner: true, initial: { ref: 'me' } }), field('dln_result', 'Чем закончилось', 'long', { personal: true }), field('dln_file', 'Файл', 'file', { personal: true }),
];
const bases: Record<string, FieldDef[]> = { clients: people, law_cases: cases, case_dates: dates, payments: payments(field('lwp_case', 'Дело', 'link', { linkBaseId: CASES })) };

const lawyer: Executor = { kind: 'ref', ref: 'row.cas_who', otherwise: byRole('lawyer') };
const doer: Executor = { kind: 'ref', ref: 'row.dln_who', otherwise: byRole('lawyer') };
const stage = (id: string, value: string, more: Parameters<typeof record>[4] = {}): Step => record(id, 'update', CASES, 'source', { cas_stage: val(value), ...more });
const slot = (who: string) => ({ slot: { ...newSlot(), same: 'bases.law_cases.cas_meet', by: who } });
/** Клиент записан в карточку, а новый достаётся тому же юристу: иначе он не увидит его телефона. */
const bind = (id: string, who: Executor, person: Parameters<typeof record>[4] = {}) => (row: Ref, n: 1 | 2): Step[] => [
  record(`${id}_link${n}`, 'update', CASES, `step:${id}_card`, { cas_client: ref(row) }), ...(n === 2 ? [{ ...record(`${id}_his`, 'update', CLIENTS, `ref:${row}`, person), owner: who } as Step] : []),
];
/**
 * Конфликт интересов ищут в обе стороны: другая сторона могла быть вашим клиентом, а новый клиент мог стоять другой стороной в деле, которое вы уже ведёте.
 * Дело это не останавливает: решает управляющий. name: как зовут нового клиента. rival и foe: что ему написать в первом и во втором случае.
 */
const clash = (id: string, name: { expr: string }, rival: string, foe: string): Step[] => [
  condition(`${id}_side`, 'Другая сторона названа?',
    branch(`${id}_side_yes`, 'Да', all(when(`data.${id}_other`, 'filled')),
      { id: `${id}_rival`, kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(when('cl_name', 'has', { ref: `data.${id}_other` })), set: [] },
      condition(`${id}_clash`, 'Похоже на вашего клиента?', branch(`${id}_clash_yes`, 'Да', all(when(`step.${id}_rival.rowId`, 'filled')), notify(`${id}_warn`, role('owner'), rival)), branch(`${id}_clash_no`, 'Нет', null))),
    branch(`${id}_side_no`, 'Нет', null)),
  count(`${id}_title`, 'Как зовут клиента', 'text', name),
  { id: `${id}_foe`, kind: 'record', op: 'find', baseId: CASES, target: 'filter', filter: all(when('cas_other', 'has', { ref: `data.${id}_title` }), when('cas_stage', 'in', ['ask', 'meet', 'terms', ...ALIVE])), set: [] },
  condition(`${id}_against`, 'Против него уже ведём дело?', branch(`${id}_against_yes`, 'Да', all(when(`step.${id}_foe.rowId`, 'filled')), notify(`${id}_alarm`, role('owner'), foe)), branch(`${id}_against_no`, 'Нет', null)),
];
/** Срок ещё тот же и не закрыт. Иначе эта заявка своё отработала: за новой датой следит уже другая. */
const same = (n: number, ...steps: Step[]): Step => condition(`lax_same${n}`, 'Срок ещё в силе?',
  branch(`lax_same${n}_yes`, 'Да', all(when('row.dln_status', 'eq', 'wait'), when('row.dln_day', 'eq', { ref: 'data.lax_day' })), ...steps), branch(`lax_same${n}_no`, 'Нет', null, end(`lax_same${n}_end`, 'Срок закрыли или перенесли', 'ok')));

const flows = () => ({
  case_lead: process({
    group: null, name: 'Обращение к юристу', about: 'Человек пишет по ссылке, что случилось. Помощник звонит за рабочий час и записывает на свободное время юриста. Похоже на конфликт интересов? Управляющий узнаёт сразу.', icon: 'inbox', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Обращение: {{data.lal_name}}',
      form: [...callMe('lal'), field('lal_kind', 'О чём вопрос', 'list', { ...must, options: KIND }), field('lal_story', 'Что случилось', 'long', { ...must, personal: true }), field('lal_other', 'Кто другая сторона', 'text', { personal: true, hint: 'Фамилия или название компании. Нужно, чтобы проверить, не работаем ли мы с ними' }), ...aboutUs('lal')],
      steps: [
        { id: 'lal_seek', kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(when('cl_phone', 'eq', { ref: 'data.lal_phone' })), set: [] },
        { ...record('lal_card', 'create', CASES, 'source', { cas_name: ref('data.lal_name'), cas_kind: ref('data.lal_kind'), cas_story: ref('data.lal_story'), cas_other: ref('data.lal_other'), cas_stage: val('ask') }), owner: { kind: 'ref', ref: 'step.lal_seek.@owner', otherwise: byRole('lawyer') } } as Step,
        ...withClient('lal', { name: 'data.lal_name', phone: 'data.lal_phone', email: 'data.lal_email' }, bind('lal', { kind: 'ref', ref: 'step.lal_card.cas_who', otherwise: byRole('lawyer') }, aboutUsSet('lal'))),
        ...clash('lal', { expr: '{data.lal_name}' }, 'Проверьте, нет ли конфликта интересов: другая сторона в новом обращении похожа на вашего клиента «{{step.lal_rival.cl_name}}»', 'Проверьте, нет ли конфликта интересов: новый клиент «{{data.lal_title}}» похож на другую сторону в деле «{{step.lal_foe.cas_name}}»'),
        ...calling('lal', {
          base: CASES, card: 'step:lal_card', who: role('helper'), action: 'звонит по новому обращению и записывает на консультацию: {{data.lal_name}}, {{data.lal_phone}}',
          talk: {
            label: 'Записали на консультацию', form: [field('lal_who', 'К какому юристу', 'user', { ...must, default: ref('step.lal_card.cas_who') }), field('lal_at', 'Когда', 'datetime', { ...must, ...slot('lal_who') })],
            set: { cas_who: ref('data.lal_who'), cas_meet: ref('data.lal_at'), cas_stage: val('meet') }, steps: [{ ...record('lal_give', 'update', CLIENTS, 'ref:step.lal_card.cas_client', {}), owner: { kind: 'ref', ref: 'data.lal_who', otherwise: byRole('lawyer') } } as Step],
          },
          lost: { options: WHY, silent: 'quiet', set: (why) => ({ cas_stage: val('no'), cas_why: why }) },
        }),
      ],
    }),
  }, bases),
  case_new: process({
    group: null, name: 'Новое дело', about: 'Клиент позвонил, пришёл сам или уже всё решил: запишите его на консультацию или сразу переходите к условиям. Похоже на конфликт интересов? Управляющий узнаёт сразу.', icon: 'briefcase', kind: 'sales',
    def: def({
      title: 'Новое дело', form: [
        ...whoIs('law'), field('law_kind', 'О чём дело', 'list', { ...must, options: KIND }), field('law_who', 'Юрист', 'user', must), field('law_how', 'Что дальше', 'list', { ...must, options: [choice('meet', 'Записать на консультацию', 'violet'), choice('terms', 'Уже решили, согласуем условия', 'gold')] }),
        field('law_at', 'Когда консультация', 'datetime', { ...slot('law_who'), ...onlyFor('law_how', 'meet') }), field('law_story', 'Что случилось', 'long', { personal: true }), field('law_other', 'Другая сторона', 'text', { personal: true, hint: RIVAL }),
      ],
      steps: [
        { ...record('law_card', 'create', CASES, 'source', { cas_name: { expr: 'если(пусто({data.law_name}); {data.law_client.cl_name}; {data.law_name})' }, cas_kind: ref('data.law_kind'), cas_story: ref('data.law_story'), cas_other: ref('data.law_other'), cas_stage: val('ask') }), owner: { kind: 'ref', ref: 'data.law_who', otherwise: starter } } as Step,
        condition('law_picked', 'Клиент уже выбран?', branch('law_chosen', 'Да', all(when('data.law_client', 'filled')), record('law_same', 'update', CASES, 'step:law_card', { cas_client: ref('data.law_client') })), branch('law_fresh', 'Нет', null, ...withClient('law', newOne('law'), bind('law', { kind: 'ref', ref: 'data.law_who', otherwise: starter })))),
        ...clash('law', { expr: 'если(пусто({data.law_name}); {data.law_client.cl_name}; {data.law_name})' }, 'Проверьте, нет ли конфликта интересов: другая сторона в новом обращении похожа на вашего клиента «{{step.law_rival.cl_name}}»', 'Проверьте, нет ли конфликта интересов: новый клиент «{{data.law_title}}» похож на другую сторону в деле «{{step.law_foe.cas_name}}»'),
        condition('law_next', 'Записать на консультацию?', branch('law_meet', 'Да', all(when('data.law_how', 'eq', 'meet')), record('law_set', 'update', CASES, 'step:law_card', { cas_meet: ref('data.law_at'), cas_stage: val('meet') })), branch('law_terms', 'Нет', null, record('law_go', 'update', CASES, 'step:law_card', { cas_stage: val('terms') }))),
      ],
    }),
  }, bases),
  case_meet: process({
    group: null, name: 'Консультация', about: 'За день клиент получает напоминание, какие бумаги взять. После встречи юрист решает: берём, клиент думает или не берём. Думает? В назначенный день система напомнит.', icon: 'calendar', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: CASES, on: 'change', filter: all(when('cas_stage', 'eq', 'meet'), when('cas_meet', 'filled')) }, title: 'Консультация: {{row.cas_name}}',
      steps: [
        count('lam_eve', 'Накануне', 'date', { expr: 'плюсдней({row.cas_meet}; -1)' }),
        unless('lam_live', 'Консультацию отменили', all(when('cas_stage', 'ne', 'meet')), [
        condition('lam_far', 'До консультации больше дня?', branch('lam_far_yes', 'Да', all(when('data.lam_eve', 'gt', { ref: 'today' })), untilDay('lam_wait', 'data.lam_eve'), pause('lam_morning', hours(10))), branch('lam_far_no', 'Нет', null)),
        tell('lam_say', 'row.cas_client', 'Здравствуйте! Ждём вас на консультацию {{row.cas_meet}}. Возьмите договор, письма и всё, что есть по делу, даже если кажется лишним. Не получается прийти? Ответьте на это сообщение.', task('lam_call', role('helper'), 'напоминает о консультации {{row.cas_meet}}: {{row.cas_name}}, {{row.cas_client.cl_phone}}', { n: 4, unit: 'hour', work: true })),
        { id: 'lam_time', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'row.cas_meet', filter: all() }], { then: [end('lam_off', 'Консультации не будет', 'ok')] }),
        condition('lam_moved', 'Консультацию перенесли?', branch('lam_later', 'Да', all(when('row.cas_meet', 'gt', { ref: 'now' })), back('lam_again', 'lam_eve_step')), branch('lam_now', 'Нет', null)),
        task('lam_talk', lawyer, 'проводит консультацию и решает, берём ли дело: {{row.cas_name}}', workdays(1), [
          field('lam_said', 'Что решили', 'list', { ...must, options: [choice('take', 'Берём', 'green'), choice('think', 'Клиент думает', 'gold'), choice('move', 'Не пришёл или перенесли', 'violet'), choice('no', 'Не берём', 'red')] }), field('lam_note', 'Что посоветовали', 'long', { personal: true }),
          field('lam_day', 'Когда спросить снова', 'date', onlyFor('lam_said', 'think')), field('lam_who', 'К какому юристу', 'user', { ...onlyFor('lam_said', 'move'), default: ref('row.cas_who') }), field('lam_at', 'Новое время', 'datetime', { ...onlyFor('lam_said', 'move'), ...slot('lam_who') }), field('lam_why', 'Почему не берём', 'list', { ...onlyFor('lam_said', 'no'), options: WHY }),
        ], { late: 'lead' }),
        condition('lam_what', 'Что решили?',
          branch('lam_think', 'Клиент думает', all(when('data.lam_said', 'eq', 'think')), untilDay('lam_rest', 'data.lam_day'), condition('lam_still', 'Дело ещё ждёт?', branch('lam_still_no', 'Нет', all(when('row.cas_stage', 'ne', 'meet')), end('lam_solved', 'Решили раньше', 'ok')), branch('lam_still_yes', 'Да', null, back('lam_ask', 'lam_talk')))),
          branch('lam_move', 'Перенесли', all(when('data.lam_said', 'eq', 'move')), record('lam_free', 'update', CASES, 'source', { cas_who: ref('data.lam_who'), cas_meet: ref('data.lam_at') }), back('lam_new', 'lam_eve_step')),
          branch('lam_no', 'Не берём', all(when('data.lam_said', 'eq', 'no')), stage('lam_lost', 'no', { cas_why: ref('data.lam_why') })),
          branch('lam_take', 'Берём', null, stage('lam_go', 'terms'))),
      ],
    }),
  }, bases),
  case_terms: process({
    group: null, name: 'Условия и оплата по делу', about: 'Юрист пишет, что сделает, гонорар и части оплаты. Клиент соглашается по ссылке или на словах, и только тогда дело начинается, а платежи встают в «Оплаты».', icon: 'handshake', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: CASES, on: 'change', filter: all(when('cas_stage', 'eq', 'terms')) }, title: 'Условия: {{row.cas_name}}',
      steps: [
        task('lat_make', lawyer, 'пишет условия для клиента: {{row.cas_name}}. {{data.lat_note}} {{data.lat_wish}}', workdays(2), [
          field('lat_text', 'Что сделаем', 'long', { ...must, hint: 'Этот текст прочитает клиент. Исход дела не обещайте' }), ...price('lat', 'Гонорар'), field('lat_file', 'Договор', 'file'), field('lat_docs', 'Какие документы нужны от клиента', 'long', { hint: 'Списком. Пусто, если всё уже есть' }),
        ], { late: 'lead' }),
        right('lat', 'lat_make'), howToPay('lat'),
        ...terms('lat', {
          who: lawyer, client: 'row.cas_client', files: ['data.lat_file'], redo: 'lat_make', text: 'Здравствуйте! Условия нашей работы. {{data.lat_text}}\n\n{{data.lat_pay}}, всего {{data.lat_sum}}. Посмотрите и напишите, согласны ли вы.', page: 'Условия нашей работы: {{data.lat_text}}. {{data.lat_pay}}, всего {{data.lat_sum}}. Согласны?',
          gone: { asked: 'Дело не взяли или отменили', when: all(when('cas_stage', 'eq', 'no')) },
          ask: 'узнаёт, согласен ли клиент с условиями: {{row.cas_name}}. {{data.lat_how}} Ссылка, где он ответит сам, лежит в этой заявке', news: 'Клиент ответил про условия: {{row.cas_name}}, {{data.lat_said}}', no: [stage('lat_lost', 'no', { cas_why: ref('data.lat_why') })],
          yes: [
            count('lat_what', 'За что', 'text', { expr: '{row.cas_name}' }), stage('lat_open', 'docs', { cas_fee: ref('data.lat_sum'), cas_contract: ref('data.lat_file'), cas_need: ref('data.lat_docs'), cas_tell: { expr: 'плюсдней(сегодня(); 14)' } }),
            ...split('lat', { what: 'data.lat_what', client: 'row.cas_client', more: { lwp_case: ref('step.lat_open.rowId') } }), ...firstPay('lat', { client: 'row.cas_client', who: role('helper'), says: { client: 'Здравствуйте! Спасибо, начинаем работу. Первый платёж: {{data.lat_start}}, оплатить нужно до {{data.lat_by}}. Вопросы? Просто ответьте на это сообщение.', who: 'говорит клиенту о первом платеже {{data.lat_start}} до {{data.lat_by}}: {{data.lat_what}}' } }),
          ],
        }),
      ],
    }),
  }, bases),
  case_docs: process({
    group: 'papers', gain: 'Клиент получает точный список, а не десять писем, и видно, чего ещё не хватает.',
    name: 'Собрать документы по делу', about: 'Клиенту уходит список, помощник отмечает, чего ещё нет, и напоминания повторяются, пока не соберут всё. Тогда дело само переходит к юристу.', icon: 'folder-open', kind: 'paperwork',
    def: def({
      start: { kind: 'row', baseId: CASES, on: 'change', filter: all(when('cas_stage', 'eq', 'docs')) }, title: 'Документы: {{row.cas_name}}',
      steps: [
        condition('lad_need', 'Чего-то не хватает?',
          branch('lad_yes', 'Да', all(when('row.cas_need', 'filled')),
            say('lad', 'row.cas_client', 'Здравствуйте! Чтобы начать работу, нам нужны от вас: {{row.cas_need}}. Можно сфотографировать и прислать ответом на это сообщение. Чего-то нет? Напишите, подскажем, где взять.'),
            unless('lad_open', 'Документы больше не нужны', all(when('cas_stage', 'ne', 'docs')), [task('lad_ask', role('helper'), 'собирает документы: {{row.cas_name}}. Нужно: {{row.cas_need}}. {{data.lad_how}}', workdays(3), [
              field('lad_said', 'Всё собрали?', 'list', { ...must, options: [choice('all', 'Всё есть', 'green'), choice('part', 'Ещё ждём', 'gold')] }), field('lad_files', 'Что принесли', 'file', { personal: true }), field('lad_miss', 'Чего не хватает', 'long', { ...onlyFor('lad_said', 'part'), default: ref('row.cas_need') }), field('lad_day', 'Когда напомнить', 'date', { ...onlyFor('lad_said', 'part'), default: { expr: 'плюсдней(сегодня(); 5)' } }),
            ], { late: 'lead' })], { then: [end('lad_off', 'Документы больше не нужны', 'ok')] }),
            { id: 'lad_keep', kind: 'condition', question: 'Файлы приложили?', branches: [branch('lad_keep_yes', 'Да', all(when('data.lad_files', 'filled')), record('lad_put', 'update', CASES, 'source', { cas_files: ref('data.lad_files') })), branch('lad_keep_no', 'Нет', null)] },
            condition('lad_got', 'Всё собрали?', branch('lad_part', 'Нет', all(when('data.lad_said', 'eq', 'part')), record('lad_left', 'update', CASES, 'source', { cas_need: ref('data.lad_miss') }), untilDay('lad_wait', 'data.lad_day'),
              condition('lad_live', 'Документы ещё нужны?', branch('lad_live_no', 'Нет', all(when('row.cas_stage', 'ne', 'docs')), end('lad_stop', 'Документы больше не нужны', 'ok')), branch('lad_live_yes', 'Да', null, back('lad_more', 'lad_need')))), branch('lad_full', 'Да', null))),
          branch('lad_no', 'Нет', null)),
        stage('lad_done', 'work', { cas_need: CLEAR }), notify('lad_tell', lawyer, 'Документы собраны, можно готовить: {{row.cas_name}}. Впишите сроки по делу, и система о них напомнит'),
      ],
    }),
  }, bases),
  case_due: process({
    group: 'papers', gain: 'Один человек больше не держит все сроки в голове: рядом есть второй, кто увидит, что горит.',
    name: 'Срок по делу', about: 'За две недели до крайнего дня приходит задача. За три дня, если не сделано, узнаёт и управляющий, а о сроке, который нельзя пропустить, ещё раз накануне. Вписали срок поздно? Задача придёт сразу.', icon: 'clock', kind: 'jobs',
    asks: { days: { name: 'За сколько дней начинать готовиться', at: 'start.shift.n', min: 1, max: 90 } },
    def: def({
      start: { kind: 'date', baseId: DATES, field: 'dln_day', shift: { n: 14, unit: 'day', dir: 'before' }, time: '09:00', missed: true, filter: all(when('dln_status', 'eq', 'wait')) }, title: 'Срок {{row.dln_day}}: {{row.dln_what}}, {{row.dln_case}}',
      steps: [
        count('lax_day', 'Последний день', 'date', { expr: '{row.dln_day}' }), count('lax_soon', 'За три дня', 'date', { expr: 'плюсдней({row.dln_day}; -3)' }), count('lax_eve', 'Накануне', 'date', { expr: 'плюсдней({row.dln_day}; -1)' }), count('lax_over', 'День после срока', 'date', { expr: 'плюсдней({row.dln_day}; 1)' }),
        {
          id: 'lax_both', kind: 'parallel', join: 'first', branches: [
            branch('lax_job', 'Сделать к сроку', null,
              { ...task('lax_do', doer, 'готовит к {{row.dln_day}}: {{row.dln_what}}, {{row.dln_case}}', workdays(5), [
                field('lax_said', 'Что со сроком', 'list', { ...must, options: [choice('done', 'Сделано', 'green'), choice('move', 'Срок перенесли', 'gold'), choice('off', 'Больше не нужно', 'slate')] }), field('lax_note', 'Чем закончилось', 'long', { personal: true, showWhen: all(when('lax_said', 'eq', 'done')) }),
                field('lax_file', 'Файл', 'file', { personal: true, showWhen: all(when('lax_said', 'eq', 'done')) }), field('lax_next', 'Новый срок', 'date', onlyFor('lax_said', 'move')),
              ], { late: 'lead' }), due: { ref: 'data.lax_soon' } } as Step,
              condition('lax_what', 'Что со сроком?',
                branch('lax_moved', 'Срок перенесли', all(when('data.lax_said', 'eq', 'move')), record('lax_shift', 'update', DATES, 'source', { dln_day: ref('data.lax_next') })), branch('lax_off', 'Больше не нужно', all(when('data.lax_said', 'eq', 'off')), record('lax_drop', 'update', DATES, 'source', { dln_status: val('off') })),
                branch('lax_done', 'Сделано', null, record('lax_save', 'update', DATES, 'source', { dln_status: val('done'), dln_result: ref('data.lax_note'), dln_file: ref('data.lax_file') })))),
            branch('lax_alarm', 'Напомнить обоим', null,
              untilDay('lax_wait1', 'data.lax_soon'), same(1, notify('lax_warn1', doer, 'Срок {{row.dln_day}} близко, а отметки «Сделано» нет: {{row.dln_what}}, {{row.dln_case}}'), notify('lax_boss1', role('owner'), 'Не сделано, а срок {{row.dln_day}}: {{row.dln_what}}, {{row.dln_case}}')),
              untilDay('lax_wait2', 'data.lax_eve'), same(2, condition('lax_hard', 'Пропустить нельзя?', branch('lax_hard_yes', 'Да', all(when('row.dln_hard', 'eq', true)), notify('lax_warn2', doer, 'ЗАВТРА последний день: {{row.dln_what}}, {{row.dln_case}}'), notify('lax_boss2', role('owner'), 'ЗАВТРА последний день, пропустить нельзя: {{row.dln_what}}, {{row.dln_case}}')), branch('lax_hard_no', 'Нет', null))),
              untilDay('lax_wait3', 'data.lax_over'), end('lax_gone', 'Срок прошёл, дальше решает управляющий')),
          ],
        },
      ],
    }),
  }, bases),
  case_missed: process({
    group: null, name: 'Срок прошёл', about: 'Последний день прошёл, а отметки «Сделано» нет: управляющий сразу разбирается. Так же и со сроком, который вписали уже прошедшим.', icon: 'circle-x', kind: 'jobs',
    def: def({
      start: { kind: 'date', baseId: DATES, field: 'dln_day', shift: { n: 1, unit: 'day', dir: 'after' }, time: '09:00', missed: true, filter: all(when('dln_status', 'eq', 'wait')) }, title: 'Срок прошёл {{row.dln_day}}: {{row.dln_what}}, {{row.dln_case}}',
      steps: [
        record('lap_miss', 'update', DATES, 'source', { dln_status: val('missed') }),
        task('lap_look', role('owner'), 'разбирается с пропущенным сроком {{row.dln_day}}: {{row.dln_what}}, {{row.dln_case}}', workdays(1), [field('lap_true', 'Что было на самом деле', 'list', { ...must, options: [choice('ok', 'Сделали вовремя, не отметили', 'green'), choice('bad', 'Пропустили', 'red')] }), field('lap_plan', 'Что делаем дальше', 'long', { showWhen: all(when('lap_true', 'eq', 'bad')) })]),
        condition('lap_fine', 'Сделали вовремя?', branch('lap_fine_yes', 'Да', all(when('data.lap_true', 'eq', 'ok')), record('lap_fix', 'update', DATES, 'source', { dln_status: val('done') })), branch('lap_fine_no', 'Нет', null)),
      ],
    }),
  }, bases),
  case_off: process({
    group: null, name: 'Дело не взяли или отменили', about: 'Время консультации снова свободно, сроки и неоплаченные счета закрыты, и напоминать о деньгах никто не будет. Клиент уже платил? Юрист решает, сколько вернуть.', icon: 'circle-x', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: CASES, on: 'change', filter: all(when('cas_stage', 'eq', 'no')) }, title: 'Не взяли: {{row.cas_name}}',
      steps: [
        record('lao_mark', 'update', CASES, 'source', { cas_tell: CLEAR }),
        condition('lao_time', 'Консультация ещё впереди?', branch('lao_time_yes', 'Да', all(when('row.cas_meet', 'gt', { ref: 'now' })), record('lao_free', 'update', CASES, 'source', { cas_was: ref('row.cas_meet'), cas_meet: CLEAR })), branch('lao_time_no', 'Нет', null)),
        { ...record('lao_dates', 'update', DATES, 'filter', { dln_status: val('off') }), filter: all(when('dln_case', 'has', { ref: 'step.lao_mark.rowId' }), when('dln_status', 'eq', 'wait')) } as Step,
        ...callOff('lao', { bills: when('lwp_case', 'has', { ref: 'step.lao_mark.rowId' }), base: CASES, gave: 'cas_gave', who: lawyer, pays: role('owner'), says: { ask: 'решает, сколько вернуть клиенту: {{row.cas_name}}. Отменено, а у нас его {{data.lao_left}}. {{data.lao_note}}', give: 'возвращает клиенту {{data.lao_sum}}: {{row.cas_name}}', paid: 'Возврат: {{row.cas_name}}' } }),
      ],
    }),
  }, bases),
  case_news: process({
    group: 'clients', gain: 'Клиент не звонит с вопросом «ну что там»: он узнаёт новости раньше, чем начнёт беспокоиться.',
    name: 'Рассказать клиенту о деле', about: 'Раз в две недели юрист пишет два предложения: что сделано и чего ждём. Сообщение уходит клиенту, а следующая дата ставится сама. Дело закрыто, и напоминаний больше нет.', icon: 'megaphone', kind: 'clients',
    def: def({
      start: { kind: 'date', baseId: CASES, field: 'cas_tell', shift: { n: 0, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('cas_stage', 'in', ALIVE)) }, title: 'Новости клиенту: {{row.cas_name}}',
      steps: [
        task('lar_write', lawyer, 'пишет клиенту, что сделано и чего ждём: {{row.cas_name}}', workdays(1), [field('lar_text', 'Новости по делу', 'long', { ...must, hint: 'Два предложения простыми словами. Этот текст получит клиент' }), field('lar_next', 'Когда написать снова', 'date', { ...must, default: { expr: 'плюсдней(сегодня(); 14)' } })]),
        record('lar_date', 'update', CASES, 'source', { cas_tell: notToday('data.lar_next') }),
        tell('lar_say', 'row.cas_client', 'Здравствуйте! Новости по вашему делу. {{data.lar_text}}\n\nЕсть вопросы? Ответьте на это сообщение.', task('lar_call', lawyer, 'звонит клиенту и рассказывает новости: {{row.cas_name}}, {{row.cas_client.cl_phone}}', workdays(1))),
      ],
    }),
  }, bases),
  case_close: process({
    group: null, name: 'Дело закрыто', about: 'Юрист пишет, чем закончилось, и отдаёт оригиналы. Оставшиеся сроки снимаются, о долге узнаёт помощник, а через пять дней клиента спрашивают, всем ли он доволен.', icon: 'badge-check', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: CASES, on: 'change', filter: all(when('cas_stage', 'eq', 'done')) }, title: 'Дело закрыто: {{row.cas_name}}',
      steps: [
        record('lac_mark', 'update', CASES, 'source', { cas_closed: ref('today'), cas_tell: CLEAR }),
        { ...record('lac_dates', 'update', DATES, 'filter', { dln_status: val('off') }), filter: all(when('dln_case', 'has', { ref: 'step.lac_mark.rowId' }), when('dln_status', 'eq', 'wait')) } as Step,
        task('lac_end', lawyer, 'подводит итог дела: {{row.cas_name}}', workdays(3), [field('lac_result', 'Чем закончилось', 'long', { ...must, personal: true }), field('lac_given', 'Оригиналы отдали клиенту', 'bool', { ...must, onlyYes: true, hint: 'Или оригиналов не было' })], { late: 'lead' }),
        record('lac_save', 'update', CASES, 'source', { cas_result: ref('data.lac_result') }),
        condition('lac_who', 'Клиент указан?', branch('lac_who_yes', 'Да', all(when('row.cas_client', 'filled')), record('lac_last', 'update', CLIENTS, 'ref:row.cas_client', { cl_last: ref('today') })), branch('lac_who_no', 'Нет', null)),
        condition('lac_owe', 'Клиент ещё должен?', branch('lac_owe_yes', 'Да', all(when('row.cas_left', 'gt', 0)), notify('lac_tell', role('helper'), 'Дело закрыто, а оплачено не всё: {{row.cas_name}}. Проверьте «Оплаты»')), branch('lac_owe_no', 'Нет', null)),
        pause('lac_rest', { n: 5, unit: 'day' }),
        tell('lac_say', 'row.cas_client', 'Здравствуйте! Ваше дело закончено. Всё ли было понятно и вовремя? Нам важно ваше мнение, просто ответьте на это сообщение. И если понадобится помощь, вы знаете, где нас найти.', task('lac_call', role('helper'), 'спрашивает клиента, доволен ли он работой: {{row.cas_name}}, {{row.cas_client.cl_phone}}', workdays(3), [field('lac_heard', 'Что сказал клиент', 'long')])),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'helper', carry: ['lwp_case'] }), bases, 'payment_in', 'payment_remind', 'payment_late', 'payment_some', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start: Block = { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.case_new'] };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const active = is('cas_stage', 'in', ALIVE);

export const law: Builtin = {
  id: 'law', icon: 'handshake', name: 'Юристы и консультанты с делами',
  about: 'Каждое дело со своими сроками, документами и оплатой по частям. О крайнем дне система напоминает за две недели, за три дня и накануне, причём не одному человеку. Клиент регулярно слышит, что происходит.',
  group: 'service', words: 'юрист адвокат юридическая фирма правовая помощь иск претензия консультация юриста нотариус патентный поверенный гражданство вид на жительство наследство развод',
  fits: ['Юридическая фирма', 'Частный юрист и адвокат', 'Помощь с переездом и документами', 'Патенты и товарные знаки', 'Наследство и семейные дела'],
  lacks: 'Сроков по закону система не считает и за судами не следит: последний день вписываете вы. Бланков договоров и заявлений вашей страны здесь нет, а согласие по ссылке не заменяет подпись там, где она обязательна.', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Дела по юристам', about: 'Сколько дел сейчас у каждого и на каком они этапе', roles: ['owner'], config: report('base', CASES, { view: 'table', period: period('all'), filter: only(active), groups: [by('cas_who'), by('cas_stage')], limit: 50, measures: [amount('n', 'Дел')] }) },
        { name: 'Как соблюдаем сроки', about: 'Сколько сроков за 90 дней сделали вовремя, а сколько пропустили', roles: ['owner'], config: report('base', DATES, { view: 'shares', period: period('days90', 'dln_day'), filter: only(is('dln_status', 'in', ['done', 'missed'])), groups: [by('dln_status')], measures: [amount('n', 'Сроков')] }) },
        { name: 'Гонорары по видам дел', about: 'Сколько договорились получить за год, сколько получили и сколько ещё ждёте', roles: ['owner'], config: report('base', CASES, { view: 'table', period: period('year'), filter: only(is('cas_stage', 'in', [...ALIVE, 'done'])), groups: [by('cas_kind')], measures: [amount('n', 'Дел'), calc('fee', 'Договорились', 'sum', 'cas_fee'), calc('paid', 'Получили', 'sum', 'cas_paid'), calc('left', 'Ждём', 'sum', 'cas_left')] }) },
        { name: 'Почему не берём дела', about: 'Причины за год: где теряются обращения', roles: ['owner'], config: report('base', CASES, { view: 'shares', period: period('year'), filter: only(is('cas_stage', 'eq', 'no')), groups: [by('cas_why')], measures: [amount('n', 'Обращений', undefined, 'down')] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        { name: 'Мои дела и сроки', icon: 'briefcase', roles: ['lawyer'], blocks: [tasks, start, rows('dates', 'Сроки', DATES, 'calendar', 'dln_day', ['dln_what', 'dln_case', 'dln_status'], only(is('dln_status', 'in', ['wait', 'missed']))), rows('cases', 'Дела по этапам', CASES, 'board', 'cas_stage', ['cas_name', 'cas_kind', 'cas_next'], only(is('cas_stage', 'in', ['meet', 'terms', ...ALIVE])))] },
        {
          name: 'Обращения и документы', icon: 'inbox', roles: ['helper'],
          blocks: [
            tasks, start, { ...weekly(rows('meets', 'Консультации', CASES, 'calendar', 'cas_meet', ['cas_name', 'cas_who'], only(is('cas_stage', 'eq', 'meet')))), processId: 'processes.case_new' } as Block, rows('docs', 'Ждём документы', CASES, 'table', null, ['cas_name', 'cas_client', 'cas_need', 'cas_who'], only(is('cas_stage', 'eq', 'docs'))),
            rows('owe', 'Кого спросить об оплате', PAYMENTS, 'table', null, ['pm_client', 'pm_what', 'pm_sum', 'pm_until', 'pm_status'], only(is('pm_status', 'in', ['wait', 'late']))),
          ],
        },
        {
          name: 'Дела фирмы', icon: 'target', roles: ['owner'],
          blocks: [
            show('active', 'third', 'Дел в работе', report('base', CASES, { view: 'number', period: period('all'), filter: only(active), measures: [amount('n', 'Дел')] })), show('left', 'third', 'Осталось получить', report('base', CASES, { view: 'number', period: period('all'), filter: only(is('cas_stage', 'in', [...ALIVE, 'done'])), measures: [calc('sum', 'Ждём', 'sum', 'cas_left')] })),
            show('missed', 'third', 'Пропущено сроков за месяц', report('base', DATES, { view: 'number', compare: 'prev', period: period('month', 'dln_day'), filter: only(is('dln_status', 'eq', 'missed')), measures: [amount('n', 'Пропущено', undefined, 'down')] })), tasks, start,
            rows('soon', 'Сроки на две недели', DATES, 'table', null, ['dln_day', 'dln_what', 'dln_case', 'dln_hard', 'dln_who'], only(is('dln_status', 'eq', 'wait'), is('dln_day', 'soon', 14))), rows('cases', 'Дела по этапам', CASES, 'board', 'cas_stage', ['cas_name', 'cas_who', 'cas_next'], only(is('cas_stage', 'in', ['ask', 'meet', 'terms', ...ALIVE]))),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service', 'refunds') }, kinds: kinds('sales', 'jobs', 'clients', 'paperwork', 'payments'),
      roles: { lawyer: { name: 'Юрист', color: 'blue', about: 'Консультирует, ведёт свои дела и отвечает за сроки', hireable: true }, helper: { ...ROLES.helper, about: 'Принимает обращения, записывает к юристу, собирает документы и напоминает об оплате' }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(people, 'Кому вы помогаете'), law_cases: { ...base('Дела клиентов', 'briefcase', 'Каждое дело: этап, юрист, ближайший срок и оплата', cases), views: { ...board('cas_stage'), ...calendar('cas_meet', 'week') } },
        case_dates: { ...base('Сроки по делам', 'clock', 'Что и до какого дня сделать, чтобы ничего не пропустить', dates), views: calendar('dln_day') }, payments: paymentBase(bases.payments),
      },
      inbox: INBOX, processes: flows(),
      rights: {
        lawyer: { ...v.rights('lawyer'), inbox: 'own', caps: ['personal'], bases: { clients: own, law_cases: own, case_dates: own }, kinds: { sales: run('own'), jobs: run('own'), clients: run('own'), paperwork: run('own') } },
        // Помощник записывает и собирает бумаги, но сути дела и гонораров не видит.
        helper: {
          ...v.rights('helper'), inbox: 'all', bases: { clients: work, law_cases: { ...work, hidden: ['cas_story', 'cas_other', 'cas_result', 'cas_files', 'cas_contract', 'cas_fee', 'cas_paid', 'cas_left', 'cas_gave'] }, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { sales: run('own'), jobs: run('own'), paperwork: run('own'), payments: run('own') },
        },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal'],
          bases: { clients: keep, law_cases: keep, case_dates: keep, payments: keep, staff: look }, kinds: { sales: lead, jobs: lead, clients: lead, paperwork: lead, payments: lead },
        },
      },
    };
  },
};
