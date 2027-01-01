// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Подбор персонала: вакансии, кандидаты и чья сейчас очередь отвечать. База «Кандидаты» общая с процессом «Кандидат: от отклика до решения».
// Полей о возрасте, семье, здоровье и национальности здесь нет намеренно: отбирать по ним во многих странах запрещено.
import type { Condition, FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Ref, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { bill, count, onlyFor, pause, someone, untilDay } from '../recipes/orders.ts';
import { byRole, newOne } from '../recipes/pipeline.ts';
import { board, calendar, hiddenFrom, howMany, onDate, onlyMail, tell, withClient, weekly } from '../recipes/steps.ts';
import { CANDIDATES, candidates } from '../recipes/team.ts';
import { reply } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, PAYMENTS, payments, ROLES, roles, seen } from './common.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const JOBS = 'bases.vacancies';
const APPS = 'bases.applications';
const WHY = [choice('skill', 'Не хватает опыта', 'gold'), choice('pay', 'Не сошлись в оплате', 'orange'), choice('time', 'Не подошёл график', 'blue'), choice('other', 'Выбрал другую работу', 'violet'), choice('team', 'Не подошёл команде', 'teal'), choice('pass', 'Не подошёл по резюме', 'pink'), choice('miss', 'Не пришёл', 'red'), choice('quiet', 'Не отвечает', 'slate')];
const FROM = [choice('site', 'Сайт с вакансиями', 'blue'), choice('social', 'Соцсети', 'violet'), choice('advice', 'По совету', 'green'), choice('base', 'Наша база', 'teal'), choice('self', 'Написал сам', 'gold')];
const READY = [choice('now', 'Сразу', 'green'), choice('weeks', 'Через две недели', 'blue'), choice('month', 'Через месяц', 'gold'), choice('look', 'Просто смотрю', 'slate')];
/** Кандидат ещё в работе по вакансии. */
const LIVE = ['new', 'show', 'meet', 'offer'];
const customers = clients(client.contact, client.from, client.agree, client.last, field('vac_open_count', 'Вакансий в работе', 'rollup', { linkBaseId: JOBS, via: 'vac_client', op: 'count', where: all(when('vac_status', 'eq', 'search')), hint: 'Считается само' }));
const jobs: FieldDef[] = [
  field('vac_name', 'Кого ищем', 'text', { ...must, hint: 'Название вакансии, его видит кандидат' }), field('vac_client', 'Заказчик', 'link', { linkBaseId: CLIENTS, hint: 'Пусто, если ищете в свою компанию' }),
  field('vac_status', 'Статус', 'list', { initial: { value: 'search' }, options: [choice('search', 'Ищем', 'blue'), choice('pause', 'Пауза', 'gold'), choice('done', 'Закрыта', 'green'), choice('off', 'Отменена', 'slate')] }),
  field('vac_who', 'Рекрутер', 'user', { owner: true, initial: { ref: 'me' } }), field('vac_terms', 'Город, график и оплата', 'text', { hint: 'Это тоже видит кандидат' }), field('vac_need', 'Что нужно уметь', 'long'), field('vac_count', 'Сколько людей нужно', 'number', { initial: { value: 1 } }),
  field('vac_hired', 'Уже вышли', 'rollup', { linkBaseId: APPS, via: 'apl_job', op: 'count', where: all(when('apl_step', 'in', ['start', 'safe'])) }), field('vac_left', 'Ещё нужно', 'formula', { resultType: 'number', expr: 'макс({vac_count} - {vac_hired}; 0)' }),
  field('vac_until', 'Закрыть до', 'date'), field('vac_open', 'Показывать в анкете', 'bool', { initial: { value: true }, hint: 'Кандидат выберет её в форме по ссылке' }), field('vac_fee', 'Наше вознаграждение', 'money', { hint: 'За одного человека' }), field('vac_days', 'Гарантия, дней', 'number', { hint: 'Ушёл раньше: ищете замену без оплаты' }),
  field('vac_free', 'Замен без оплаты', 'number', { hint: 'Ставит процесс «Гарантия на подбор»' }), field('vac_from', 'Начали искать', 'date', { initial: { ref: 'today' } }), field('vac_closed', 'Когда закрыли', 'date'), field('vac_took', 'Искали, дней', 'formula', { resultType: 'number', expr: 'если(пусто({vac_closed}); ""; дней({vac_from}; {vac_closed}))' }),
];
const apps: FieldDef[] = [
  field('apl_name', 'Кто и куда', 'text', must), field('apl_person', 'Кандидат', 'link', { ...must, linkBaseId: CANDIDATES }), field('apl_job', 'Вакансия', 'link', { ...must, linkBaseId: JOBS }),
  field('apl_step', 'Этап', 'list', {
    initial: { value: 'new' }, options: [
      choice('new', 'Отклик', 'slate'), choice('show', 'Смотрит заказчик', 'violet'), choice('meet', 'Собеседование', 'gold'), choice('offer', 'Договорились', 'teal'), choice('start', 'Вышел на работу', 'blue'), choice('safe', 'Гарантия прошла', 'green'), choice('gone', 'Ушёл раньше', 'orange'), choice('keep', 'В запасе', 'brown'), choice('no', 'Отказ', 'red'),
    ],
  }),
  field('apl_wait', 'Ждём ответа от', 'list', { options: [choice('we', 'Нас', 'red'), choice('client', 'Заказчика', 'violet'), choice('person', 'Кандидата', 'blue')], showWhen: all(when('apl_step', 'in', LIVE)), hint: 'Ставит система: видно, кто держит' }), field('apl_who', 'Рекрутер', 'user', { owner: true, initial: { ref: 'me' } }),
  field('apl_note', 'Вывод рекрутера', 'long', { hint: 'Прочитает заказчик. Телефон и фамилию не пишите' }), field('apl_meet', 'Собеседование', 'datetime'), field('apl_place', 'Где встречаются', 'text'), field('apl_said', 'Что сказали после встречи', 'long'), field('apl_day', 'Первый рабочий день', 'date'), field('apl_safe', 'Гарантия до', 'date'),
  field('apl_why', 'Почему отказ', 'list', { options: WHY, showWhen: all(when('apl_step', 'in', ['no', 'gone'])) }),
];
const pool: FieldDef[] = [...candidates, field('rcp_pay', 'Сколько хочет получать', 'money'), field('rcp_ready', 'Когда может выйти', 'list', { options: READY }), field('rcp_from', 'Откуда пришёл', 'list', { options: FROM }), field('rcp_agree', 'Разрешил хранить данные', 'bool'), field('rcp_next', 'Когда написать снова', 'date')];
const bases: Record<string, FieldDef[]> = { clients: customers, vacancies: jobs, candidates: pool, applications: apps, payments: payments(field('rcp_app', 'За кого', 'link', { linkBaseId: APPS })) };

const his: Executor = { kind: 'ref', ref: 'row.apl_who', otherwise: byRole('recruiter') };
const step = (id: string, value: string, more: Parameters<typeof record>[4] = {}): Step => record(id, 'update', APPS, 'source', { apl_step: val(value), ...more });
/** Вежливо и сразу: молчание отпугивает хороших людей. */
const refuse = (id: string): Step => tell(`${id}_sorry`, 'row.apl_person', 'Здравствуйте! Спасибо, что откликнулись. На эту вакансию мы выбрали другого человека. Если появится подходящая, напишем вам.', task(`${id}_ring`, his, 'вежливо сообщает об отказе: {{row.apl_name}}, {{row.apl_person.cdt_phone}}', workdays(1)));
/**
 * Отказ с причиной. В запас на полгода попадает только тот, кого рекрутер решил оставить (keep) и кто разрешил хранить свои данные:
 * будить через полгода каждого, кто не пришёл на встречу, незачем, а данные без разрешения держать нельзя. Нет keep: в запас не берём.
 */
const drop = (id: string, why: Operand, polite: boolean, keep?: Condition[]): Step[] => {
  const no = (n: string): Step => record(`${id}_${n}`, 'update', CANDIDATES, 'ref:row.apl_person', { cdt_status: val('no'), rcp_next: CLEAR });
  return [
    step(`${id}_no`, 'no', { apl_why: why, apl_wait: CLEAR }),
    keep ? condition(`${id}_pool`, 'Оставляем в запасе?', branch(`${id}_pool_yes`, 'Да', all(...keep, when('row.apl_person.rcp_agree', 'eq', true)), record(`${id}_kept`, 'update', CANDIDATES, 'ref:row.apl_person', { cdt_status: val('keep'), rcp_next: { expr: 'плюсмесяцев(сегодня(); 6)' } })), branch(`${id}_pool_no`, 'Нет', null, no('off'))) : no('off'),
    ...(polite ? [refuse(id)] : []), end(`${id}_end`, 'Отказ', 'ok'),
  ];
};
/** Отметка рекрутера рядом с причиной отказа. */
const keepIt = (id: string, showWhen: Filter): FormField => field(`${id}_keep`, 'Оставить в запасе', 'bool', { showWhen, hint: 'Через полгода система напомнит о нём. Сработает, если в карточке человека стоит «Разрешил хранить данные»' });
const kept = (id: string): Condition[] => [when(`data.${id}_keep`, 'eq', true)];

// ——— Отклик: сам по ссылке или записал рекрутер ———
const vacancy = (more: Partial<FormField> = {}): FormField => field('hrl_job', 'Вакансия', 'link', { ...must, linkBaseId: JOBS, where: all(when('vac_status', 'eq', 'search')), ...more });
const about: FormField[] = [field('hrl_text', 'Опыт и что умеет', 'long'), field('hrl_pay', 'Сколько хотите получать', 'money'), field('hrl_ready', 'Когда можете выйти', 'list', { options: READY }), field('hrl_file', 'Резюме', 'file')];
const card = (n: 1 | 2 | 3, person: Ref, name: Ref): Step[] => [
  // Один человек на одну вакансию приходит один раз: двух рекрутеров с одним кандидатом у заказчика не будет.
  howMany(`hrl_twice${n}`, 'Уже откликался', APPS, all(when('apl_person', 'has', { ref: person }), when('apl_job', 'has', { ref: 'data.hrl_job' }), when('apl_step', 'in', [...LIVE, 'start', 'safe']))),
  condition(`hrl_again${n}`, 'Человек уже идёт на эту вакансию?', branch(`hrl_again${n}_yes`, 'Да', all(when(`data.hrl_twice${n}`, 'gt', 0)), end(`hrl_known${n}`, 'Этот человек уже идёт на эту вакансию, мы о нём помним', 'ok')), branch(`hrl_again${n}_no`, 'Нет', null)),
  { ...record(`hrl_app${n}`, 'create', APPS, 'source', { apl_name: { expr: `текст({${name}}; ": "; {data.hrl_job.vac_name})` }, apl_person: ref(person), apl_job: ref('data.hrl_job'), apl_step: val('new'), apl_wait: val('we') }), owner: { kind: 'ref', ref: 'data.hrl_job.vac_who', otherwise: byRole('recruiter') } } as Step,
];
const person = (from: Record<string, ReturnType<typeof ref> | ReturnType<typeof val>>) => ({ cdt_job: ref('data.hrl_job.vac_name'), cdt_about: ref('data.hrl_text'), cdt_file: ref('data.hrl_file'), rcp_pay: ref('data.hrl_pay'), rcp_ready: ref('data.hrl_ready'), ...from });
/** Кандидат с таким телефоном уже был: берём его карточку, а не заводим вторую. mail: телефона могло и не быть, тогда ищем по почте. */
const byPhone = (from: Parameters<typeof person>[0], mail = false): Step[] => [
  ...(mail ? [onlyMail('hrl', 'data.hrl_phone', 'data.hrl_email')] : []),
  { id: 'hrl_find', kind: 'record', op: 'find', baseId: CANDIDATES, target: 'filter', set: [], filter: { match: 'any', items: [all(when('cdt_phone', 'filled'), when('cdt_phone', 'eq', { ref: 'data.hrl_phone' })), ...(mail ? [all(when('cdt_email', 'filled'), when('cdt_email', 'eq', { ref: 'data.hrl_mail' }))] : [])] } },
  condition('hrl_known', 'Человек уже есть в базе?',
    branch('hrl_old', 'Да', all(when('step.hrl_find.rowId', 'filled')), condition('hrl_fresh', 'Прислал новое резюме?', branch('hrl_fresh_yes', 'Да', all(when('data.hrl_file', 'filled')), record('hrl_update', 'update', CANDIDATES, 'ref:step.hrl_find.rowId', { cdt_file: ref('data.hrl_file') })), branch('hrl_fresh_no', 'Нет', null)), ...card(1, 'step.hrl_find.rowId', 'step.hrl_find.cdt_name')),
    branch('hrl_new', 'Нет', null, { ...record('hrl_person', 'create', CANDIDATES, 'source', { cdt_name: ref('data.hrl_name'), cdt_phone: ref('data.hrl_phone'), cdt_email: ref('data.hrl_email'), cdt_status: val('new'), ...person(from) }), owner: { kind: 'ref', ref: 'data.hrl_job.vac_who', otherwise: byRole('recruiter') } } as Step, ...card(2, 'step.hrl_person.rowId', 'step.hrl_person.cdt_name'))),
];

/** Что решили, когда посмотрели кандидата. Те же поля у заказчика и у себя в компании. */
const VERDICT = [
  { ...choice('meet', 'Хочу встретиться', 'green'), form: [field('hrs_when', 'Когда удобно', 'text', { ...must, hint: 'Два или три варианта' })] }, { ...choice('think', 'Нужно подумать', 'gold'), form: [field('hrs_day', 'Когда спросить снова', 'date', must)] },
  { ...choice('no', 'Не подходит', 'red'), form: [field('hrs_why', 'Чего не хватает', 'text', must)] },
];
const verdict: FormField[] = [field('hrs_said', 'Ответ', 'list', { ...must, options: VERDICT.map(({ form: _, ...x }) => x) }), ...VERDICT.flatMap((x) => x.form.map(({ required: _, ...f }) => ({ ...f, ...onlyFor('hrs_said', x.id) })))];
/** Тот, кто решает за вакансию: менеджер заказчика, а если ищут себе, управляющий. */
const forClient = all(when('row.apl_job.vac_client', 'filled'));
const fresh = all(when('hrv_for', 'eq', 'client'), when('hrv_client', 'empty'));
const theirs = all(when('hrv_for', 'eq', 'client'));
const noOther = (x: string): Filter => all(when('hrv_for', 'eq', 'client'), when('hrv_client', 'empty'), when(`hrv_${x}`, 'empty'));
/** Рекрутер читает все заявки о подборе, но сколько и как платит заказчик, видят только те, кто с ним договаривается. */
const boss = hiddenFrom('recruiter', 'manager', 'owner');

const flows = () => ({
  vacancy_new: process({
    group: null, name: 'Новая вакансия', about: 'Кого ищем, для кого и на каких условиях: вакансия сразу появляется в анкете для кандидатов, а рекрутер получает задачу начать поиск.', icon: 'briefcase', kind: 'hiring',
    def: def({
      title: 'Новая вакансия: {{data.hrv_what}}',
      form: [
        field('hrv_for', 'Для кого ищем', 'list', { ...must, options: [choice('client', 'Для заказчика', 'violet'), choice('own', 'В свою компанию', 'blue')] }), field('hrv_client', 'Заказчик', 'link', { linkBaseId: CLIENTS, showWhen: theirs, hint: 'Обратился впервые? Оставьте пустым и впишите название' }),
        field('hrv_name', 'Название заказчика', 'text', { showWhen: fresh, requiredWhen: fresh }), field('hrv_phone', 'Телефон', 'phone', { showWhen: fresh, requiredWhen: noOther('email'), ...boss }), field('hrv_email', 'Почта', 'email', { showWhen: fresh, requiredWhen: noOther('phone'), ...boss, hint: 'Нужно хотя бы одно: телефон или почта' }),
        field('hrv_what', 'Кого ищем', 'text', { ...must, hint: 'Название вакансии, его видит кандидат' }), field('hrv_terms', 'Город, график и оплата', 'text', { ...must, hint: 'Это тоже видит кандидат' }), field('hrv_need', 'Что нужно уметь', 'long', { hint: 'Три вещи, без которых нельзя' }),
        field('hrv_count', 'Сколько людей нужно', 'number', { ...must, default: val(1) }), field('hrv_until', 'Закрыть до', 'date'), field('hrv_fee', 'Наше вознаграждение за одного', 'money', { showWhen: theirs, requiredWhen: theirs, ...boss, hint: 'По этой сумме выставится счёт. Ноль, если без оплаты' }), field('hrv_days', 'Гарантия, дней', 'number', { showWhen: theirs, default: val(90) }), field('hrv_who', 'Рекрутер', 'user', must),
      ],
      steps: [
        {
          ...record('hrv_job', 'create', JOBS, 'source', {
            vac_name: ref('data.hrv_what'), vac_client: ref('data.hrv_client'), vac_terms: ref('data.hrv_terms'), vac_need: ref('data.hrv_need'), vac_count: ref('data.hrv_count'), vac_until: ref('data.hrv_until'), vac_fee: ref('data.hrv_fee'), vac_days: ref('data.hrv_days'), vac_status: val('search'), vac_open: val(true),
          }), owner: { kind: 'ref', ref: 'data.hrv_who', otherwise: starter },
        } as Step,
        condition('hrv_first', 'Заказчик новый?', branch('hrv_first_yes', 'Да', all(when('data.hrv_name', 'filled')), ...withClient('hrv', newOne('hrv'), (row, n) => [record(`hrv_link${n}`, 'update', JOBS, 'step:hrv_job', { vac_client: ref(row) })])), branch('hrv_first_no', 'Нет', null)),
        task('hrv_go', { kind: 'ref', ref: 'data.hrv_who', otherwise: byRole('recruiter') }, 'начинает поиск: {{data.hrv_what}}. Сначала посмотрите тех, кто в запасе, потом разместите вакансию со ссылкой на анкету', workdays(1)),
      ],
    }),
  }, bases),
  apply_link: process({
    group: null, name: 'Отклик на вакансию', about: 'Кандидат сам выбирает вакансию и прикладывает резюме с телефона. Человек, который уже был в базе, второй раз не заводится.', icon: 'inbox', kind: 'hiring',
    def: def({
      start: { kind: 'link' }, title: 'Отклик: {{data.hrl_name}}, {{data.hrl_job}}',
      form: [vacancy({ where: all(when('vac_status', 'eq', 'search'), when('vac_open', 'eq', true)), outside: { show: ['vac_terms', 'vac_need'] } }), field('hrl_name', 'Как вас зовут', 'text', must), field('hrl_phone', 'Телефон', 'phone', must), field('hrl_email', 'Почта', 'email'), ...about, field('hrl_rule', 'Можно хранить мои данные и предлагать мне работу', 'bool', { ...must, onlyYes: true })],
      steps: [...byPhone({ rcp_agree: val(true), rcp_from: val('self') }), end('hrl_thanks', 'Спасибо! Мы ответим в течение рабочего дня', 'ok')],
    }),
  }, bases),
  apply_new: process({
    group: null, name: 'Добавить кандидата', about: 'Нашли человека сами или он уже в вашей базе: запишите его на вакансию. Если его уже ведут на неё, система об этом скажет.', icon: 'user', kind: 'hiring',
    def: def({
      title: 'Кандидат на вакансию: {{data.hrl_job}}',
      form: [
        vacancy(), field('hrl_who', 'Кандидат', 'link', { linkBaseId: CANDIDATES, hint: 'Ещё не в базе? Оставьте пустым и впишите имя' }),
        field('hrl_name', 'Как зовут', 'text', { showWhen: all(when('hrl_who', 'empty')), requiredWhen: all(when('hrl_who', 'empty')) }), field('hrl_phone', 'Телефон', 'phone', { showWhen: all(when('hrl_who', 'empty')), requiredWhen: all(when('hrl_who', 'empty'), when('hrl_email', 'empty')) }),
        field('hrl_email', 'Почта', 'email', { showWhen: all(when('hrl_who', 'empty')), requiredWhen: all(when('hrl_who', 'empty'), when('hrl_phone', 'empty')), hint: 'Нужно хотя бы одно: телефон или почта' }),
        ...[...about, field('hrl_from', 'Откуда пришёл', 'list', { options: FROM })].map((f) => ({ ...f, showWhen: all(when('hrl_who', 'empty')) })),
      ],
      steps: [condition('hrl_which', 'Кандидат уже выбран?', branch('hrl_chosen', 'Да', all(when('data.hrl_who', 'filled')), ...card(3, 'data.hrl_who', 'data.hrl_who.cdt_name')), branch('hrl_typed', 'Нет', null, ...byPhone({ rcp_from: ref('data.hrl_from') }, true)))],
    }),
  }, bases),
  apply_talk: process({
    group: null, name: 'Поговорить с кандидатом', about: 'На каждый отклик отвечают за рабочий день: показать заказчику, оставить в запасе или вежливо отказать.', icon: 'headphones', kind: 'hiring',
    def: def({
      start: { kind: 'row', baseId: APPS, on: 'create', filter: all(when('apl_step', 'eq', 'new')) }, title: 'Отклик: {{row.apl_name}}',
      steps: [
        task('hrt_call', his, 'смотрит резюме и говорит с человеком: {{row.apl_name}}, {{row.apl_person.cdt_phone}}', workdays(1), [
          field('hrt_said', 'Что решили', 'list', { ...must, options: [choice('show', 'Подходит, показываем', 'green'), choice('keep', 'Хороший, но не сюда: в запас', 'gold'), choice('no', 'Не подходит', 'red')] }), field('hrt_note', 'Вывод для того, кто решает', 'long', { ...onlyFor('hrt_said', 'show'), hint: 'Опыт, сильные стороны, сколько хочет получать. Телефон и фамилию не пишите' }), field('hrt_why', 'Почему', 'list', { ...onlyFor('hrt_said', 'no'), options: WHY }),
          field('hrt_rule', 'Человек разрешил хранить его данные', 'bool', { ...onlyFor('hrt_said', 'keep'), onlyYes: true, default: ref('row.apl_person.rcp_agree'), hint: 'Без разрешения в запас не берут: спросите его' }),
        ], { late: 'lead' }),
        condition('hrt_what', 'Что решили?',
          branch('hrt_show', 'Показываем', all(when('data.hrt_said', 'eq', 'show')), step('hrt_go', 'show', { apl_note: ref('data.hrt_note'), apl_wait: val('client') })),
          branch('hrt_keep', 'В запас', all(when('data.hrt_said', 'eq', 'keep')), step('hrt_kept', 'keep', { apl_wait: CLEAR }), record('hrt_pool', 'update', CANDIDATES, 'ref:row.apl_person', { cdt_status: val('keep'), rcp_agree: val(true), rcp_next: { expr: 'плюсмесяцев(сегодня(); 6)' } }), refuse('hrt')),
          branch('hrt_no', 'Не подходит', null, ...drop('hrx', ref('data.hrt_why'), true))),
      ],
    }),
  }, bases),
  apply_show: process({
    group: 'people', gain: 'Видно, кто держит ответ: вы, заказчик или кандидат. Хорошие люди не уходят, пока кто-то молчит.',
    name: 'Показать кандидата', about: 'Заказчик открывает ссылку, читает вывод рекрутера без телефона кандидата и сразу отвечает: встретиться или нет. Молчит два дня? Менеджер звонит. Ищете себе? Решает управляющий.', icon: 'search', kind: 'hiring',
    def: def({
      start: { kind: 'row', baseId: APPS, on: 'change', filter: all(when('apl_step', 'eq', 'show')) }, title: 'Показываем: {{row.apl_name}}',
      steps: [
        condition('hrs_for', 'Ищем для заказчика?',
          branch('hrs_for_yes', 'Да', forClient, ...reply('hrs', {
            who: role('manager'), client: 'row.apl_job.vac_client', text: 'Здравствуйте! На вакансию «{{row.apl_job}}» есть кандидат. {{row.apl_note}}\n\nОтветьте, пожалуйста, в ближайшие два дня, хотите ли встретиться: хорошие люди долго не ждут.', page: 'Кандидат на вакансию «{{row.apl_job}}». {{row.apl_note}}. Встретимся?',
            ask: 'узнаёт у заказчика, встретится ли он с кандидатом: {{row.apl_name}}. {{data.hrs_how}} Ссылка, где он ответит сам, лежит в этой заявке', news: 'Заказчик ответил про кандидата «{{row.apl_name}}»: {{data.hrs_said}}', options: VERDICT,
          })),
          branch('hrs_for_no', 'Нет', null, task('hrs_look', role('owner'), 'решает, встретиться ли с кандидатом: {{row.apl_name}}. {{row.apl_note}}', workdays(2), verdict, { late: 'lead' }))),
        condition('hrs_what', 'Хотят встретиться?',
          branch('hrs_later', 'Нужно подумать', all(when('data.hrs_said', 'eq', 'think')), untilDay('hrs_rest', 'data.hrs_day'), condition('hrs_live', 'Кандидат ещё ждёт?', branch('hrs_live_no', 'Нет', all(when('row.apl_step', 'ne', 'show')), end('hrs_stop', 'Кандидат уже не ждёт', 'ok')), branch('hrs_live_yes', 'Да', null, back('hrs_retry', 'hrs_for')))),
          branch('hrs_no', 'Нет', all(when('data.hrs_said', 'eq', 'no')), record('hrs_note', 'update', APPS, 'source', { apl_said: ref('data.hrs_why') }), notify('hrs_tell', his, 'Не подошёл: {{row.apl_name}}. {{data.hrs_why}}'), ...drop('hrsn', val('pass'), true, [])),
          branch('hrs_yes', 'Да', null,
            record('hrs_turn', 'update', APPS, 'source', { apl_wait: val('person') }),
            task('hrs_plan', his, 'договаривается о собеседовании: {{row.apl_name}}, {{row.apl_person.cdt_phone}}. Удобно: {{data.hrs_when}}', workdays(1), [
              field('hrs_deal', 'Что сказал кандидат', 'list', { ...must, options: [choice('ok', 'Договорились', 'green'), choice('no', 'Отказался', 'red')] }), field('hrs_at', 'Когда собеседование', 'datetime', onlyFor('hrs_deal', 'ok')), field('hrs_place', 'Где встречаются', 'text', { ...onlyFor('hrs_deal', 'ok'), hint: 'Адрес или ссылка на звонок' }), field('hrs_cause', 'Почему отказался', 'list', { ...onlyFor('hrs_deal', 'no'), options: WHY }), keepIt('hrs', all(when('hrs_deal', 'eq', 'no'))),
            ], { late: 'lead' }),
            condition('hrs_agreed', 'Договорились?', branch('hrs_agreed_no', 'Нет', all(when('data.hrs_deal', 'eq', 'no')), ...drop('hrs_self', ref('data.hrs_cause'), false, kept('hrs'))), branch('hrs_agreed_yes', 'Да', null, step('hrs_set', 'meet', { apl_meet: ref('data.hrs_at'), apl_place: ref('data.hrs_place'), apl_wait: val('person') }))))),
      ],
    }),
  }, bases),
  apply_meet: process({
    group: null, name: 'Напомнить о собеседовании', about: 'За день кандидат получает напоминание, где и когда его ждут. Писать некуда? Ему звонит рекрутер.', icon: 'bell', kind: 'hiring',
    def: def({
      start: { kind: 'date', baseId: APPS, field: 'apl_meet', shift: { n: 1, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('apl_step', 'eq', 'meet'), when('apl_meet', 'gt', { ref: 'now' })) }, title: 'Собеседование скоро: {{row.apl_name}}',
      steps: [
        tell('hrm_say', 'row.apl_person', 'Здравствуйте! Напоминаем о собеседовании: {{row.apl_meet}}, {{row.apl_place}}. Планы изменились? Ответьте на это сообщение.', task('hrm_call', his, 'напоминает о собеседовании {{row.apl_meet}}: {{row.apl_name}}, {{row.apl_person.cdt_phone}}', { n: 4, unit: 'hour', work: true })),
      ],
    }),
  }, bases),
  apply_met: process({
    group: null, name: 'Как прошло собеседование', about: 'Через три часа после встречи рекрутер узнаёт мнение обеих сторон, пока всё свежо. Записали встречу задним числом? Спросит сразу.', icon: 'clipboard-check', kind: 'hiring',
    def: def({
      start: { kind: 'date', baseId: APPS, field: 'apl_meet', shift: { n: 3, unit: 'hour', dir: 'after' }, time: null, missed: true, filter: all(when('apl_step', 'eq', 'meet')) }, title: 'Собеседование: {{row.apl_name}}',
      steps: [
        record('hrm_turn', 'update', APPS, 'source', { apl_wait: val('client') }),
        task('hrm_ask', his, 'узнаёт у обеих сторон, как прошло собеседование: {{row.apl_name}}, {{row.apl_person.cdt_phone}}', workdays(1), [
          field('hrm_said', 'Чем закончилось', 'list', { ...must, options: [choice('take', 'Берут, кандидат согласен', 'green'), choice('more', 'Ещё одна встреча', 'gold'), choice('no', 'Не берут', 'red'), choice('self', 'Кандидат отказался или не пришёл', 'slate')] }), field('hrm_text', 'Что сказали', 'long'),
          field('hrm_first', 'Первый рабочий день', 'date', onlyFor('hrm_said', 'take')), field('hrm_at', 'Когда встреча', 'datetime', onlyFor('hrm_said', 'more')), field('hrm_place', 'Где встречаются', 'text', { ...onlyFor('hrm_said', 'more'), default: ref('row.apl_place') }), field('hrm_why', 'Почему', 'list', { showWhen: all(when('hrm_said', 'in', ['no', 'self'])), requiredWhen: all(when('hrm_said', 'in', ['no', 'self'])), options: WHY }), keepIt('hrm', all(when('hrm_said', 'in', ['no', 'self']))),
        ], { late: 'lead' }),
        record('hrm_note', 'update', APPS, 'source', { apl_said: ref('data.hrm_text') }),
        condition('hrm_what', 'Чем закончилось?',
          branch('hrm_take', 'Берут', all(when('data.hrm_said', 'eq', 'take')), step('hrm_offer', 'offer', { apl_day: ref('data.hrm_first'), apl_wait: val('person') })),
          branch('hrm_more', 'Ещё одна встреча', all(when('data.hrm_said', 'eq', 'more')), record('hrm_next', 'update', APPS, 'source', { apl_meet: ref('data.hrm_at'), apl_place: ref('data.hrm_place'), apl_wait: val('person') })),
          branch('hrm_self', 'Кандидат отказался', all(when('data.hrm_said', 'eq', 'self')), ...drop('hrms', ref('data.hrm_why'), false, kept('hrm'))), branch('hrm_no', 'Не берут', null, ...drop('hrmn', ref('data.hrm_why'), true, kept('hrm')))),
      ],
    }),
  }, bases),
  apply_start: process({
    group: null, name: 'Вышел на работу', about: 'В первый рабочий день рекрутер проверяет, вышел ли человек. Вышел: счёт заказчику уже в «Оплатах», гарантия посчитана, а заполненная вакансия закрыта. Замена по гарантии идёт без счёта.', icon: 'badge-check', kind: 'hiring',
    def: def({
      start: { kind: 'date', baseId: APPS, field: 'apl_day', shift: { n: 0, unit: 'day', dir: 'after' }, time: '11:00', missed: true, filter: all(when('apl_step', 'eq', 'offer')) }, title: 'Первый день: {{row.apl_name}}',
      steps: [
        task('hrd_ask', his, 'проверяет, вышел ли человек на работу: {{row.apl_name}}, {{row.apl_person.cdt_phone}}', workdays(1), [
          field('hrd_said', 'Человек вышел?', 'list', { ...must, options: [choice('yes', 'Вышел', 'green'), choice('later', 'Выйдет позже', 'gold'), choice('no', 'Не выйдет', 'red')] }), field('hrd_day', 'Когда выйдет', 'date', onlyFor('hrd_said', 'later')), field('hrd_why', 'Почему', 'list', { ...onlyFor('hrd_said', 'no'), options: WHY }), keepIt('hrd', all(when('hrd_said', 'eq', 'no'))),
        ], { late: 'lead' }),
        condition('hrd_what', 'Человек вышел?',
          branch('hrd_later', 'Позже', all(when('data.hrd_said', 'eq', 'later')), record('hrd_move', 'update', APPS, 'source', { apl_day: ref('data.hrd_day') }), end('hrd_wait', 'Выйдет позже', 'ok')), branch('hrd_no', 'Нет', all(when('data.hrd_said', 'eq', 'no')), ...drop('hrdn', ref('data.hrd_why'), false, kept('hrd'))), branch('hrd_yes', 'Да', null)),
        step('hrd_done', 'start', { apl_safe: { expr: 'если({row.apl_job.vac_days} > 0; плюсдней({row.apl_day}; {row.apl_job.vac_days}); "")' }, apl_wait: CLEAR }), record('hrd_person', 'update', CANDIDATES, 'ref:row.apl_person', { cdt_status: val('take'), rcp_next: CLEAR }),
        // Поле «Ещё нужно» пересчитается чуть позже, поэтому людей считаем здесь.
        howMany('hrd_count', 'Сколько вышло', APPS, all(when('apl_job', 'has', { ref: 'row.apl_job' }), when('apl_step', 'in', ['start', 'safe']))),
        condition('hrd_full', 'Вакансия заполнена?', branch('hrd_full_yes', 'Да', all(when('data.hrd_count', 'gte', { ref: 'row.apl_job.vac_count' })), record('hrd_close', 'update', JOBS, 'ref:row.apl_job', { vac_status: val('done'), vac_closed: ref('today') }), notify('hrd_tell', his, 'Вакансия закрыта: {{row.apl_job}}. Ответьте остальным кандидатам')), branch('hrd_full_no', 'Нет', null)),
        condition('hrd_pay', 'Нужен счёт?',
          branch('hrd_free', 'Замена по гарантии', all(when('row.apl_job.vac_free', 'gt', 0)), { id: 'hrd_used', kind: 'record', op: 'update', baseId: JOBS, target: 'ref:row.apl_job', filter: all(), set: [{ fieldId: 'vac_free', op: 'sub', value: val(1) }] }, notify('hrd_gift', role('manager'), 'Замена по гарантии вышла на работу, счёта нет: {{row.apl_name}}')),
          // Заказчик есть, а суммы нет: человек уже вышел, поэтому молчать об этом нельзя.
          branch('hrd_blank', 'Сумму не вписали', all(when('row.apl_job.vac_client', 'filled'), when('row.apl_job.vac_fee', 'empty')),
            task('hrd_price', role('manager'), 'вписывает, сколько заказчик платит за человека: {{row.apl_name}}, {{row.apl_job.vac_client}}', workdays(1), [field('hrd_fee', 'Наше вознаграждение за одного', 'money', { ...must, ...boss, hint: 'По этой сумме выставится счёт. Ноль, если без оплаты' })], { late: 'lead' }),
            record('hrd_put', 'update', JOBS, 'ref:row.apl_job', { vac_fee: ref('data.hrd_fee') }), back('hrd_retry', 'hrd_pay')),
          branch('hrd_bill', 'Да', all(when('row.apl_job.vac_client', 'filled'), when('row.apl_job.vac_fee', 'gt', 0)),
            // Сумма лежит в закрытом поле: рекрутер видит эту заявку, но в текстах на её месте пусто.
            { id: 'hrd_sum_step', kind: 'calc', field: field('hrd_sum', 'Счёт на сумму', 'money', boss), expr: '{row.apl_job.vac_fee} + 0' },
            bill('hrd_card', { what: { expr: 'текст("Подбор: "; {row.apl_name})' }, client: 'row.apl_job.vac_client', sum: 'data.hrd_sum', days: 5, more: { rcp_app: ref('step.hrd_done.rowId') } }),
            tell('hrd_say', 'row.apl_job.vac_client', 'Здравствуйте! Сегодня к вам вышел сотрудник на вакансию «{{row.apl_job}}». Счёт за подбор: {{data.hrd_sum}}, оплатить можно до {{step.hrd_card.pm_until}}. Через неделю спросим, всё ли хорошо.', task('hrd_send', role('manager'), 'отправляет счёт заказчику: {{row.apl_name}}, {{data.hrd_sum}}', workdays(1)))),
          branch('hrd_none', 'Нет', null)),
      ],
    }),
  }, bases),
  apply_safe: process({
    group: 'people', gain: 'Проблему видно в первую неделю, а не когда приходится искать замену бесплатно.',
    name: 'Гарантия на подбор', about: 'Через неделю и перед концом гарантии рекрутер спрашивает обе стороны, всё ли хорошо. Человек ушёл раньше: вакансия открывается снова, а замена будет без счёта. Гарантия прошла: пора спросить о новых вакансиях.', icon: 'shield', kind: 'hiring',
    def: def({
      start: { kind: 'date', baseId: APPS, field: 'apl_day', shift: { n: 7, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('apl_step', 'eq', 'start')) }, title: 'Как дела на новом месте: {{row.apl_name}}',
      steps: [
        task('hrg_ask', his, 'спрашивает кандидата и того, кто его взял, всё ли хорошо: {{row.apl_name}}, {{row.apl_person.cdt_phone}}', workdays(2), [
          field('hrg_said', 'Как дела', 'list', { ...must, options: [choice('ok', 'Всё хорошо', 'green'), choice('risk', 'Есть трудности', 'gold'), choice('gone', 'Человек ушёл', 'red')] }), field('hrg_note', 'Что беспокоит', 'text', onlyFor('hrg_said', 'risk')), field('hrg_why', 'Почему ушёл', 'list', { ...onlyFor('hrg_said', 'gone'), options: WHY }),
        ], { late: 'lead' }),
        condition('hrg_what', 'Как дела?',
          branch('hrg_gone', 'Человек ушёл', all(when('data.hrg_said', 'eq', 'gone')),
            step('hrg_off', 'gone', { apl_why: ref('data.hrg_why') }), record('hrg_open', 'update', JOBS, 'ref:row.apl_job', { vac_status: val('search'), vac_closed: CLEAR }), record('hrg_pool', 'update', CANDIDATES, 'ref:row.apl_person', { cdt_status: val('keep') }),
            condition('hrg_paid', 'Гарантия ещё действует?', branch('hrg_paid_yes', 'Да', all(when('row.apl_safe', 'gte', { ref: 'today' }), when('row.apl_job.vac_client', 'filled')), { id: 'hrg_free', kind: 'record', op: 'update', baseId: JOBS, target: 'ref:row.apl_job', filter: all(), set: [{ fieldId: 'vac_free', op: 'add', value: val(1) }] }), branch('hrg_paid_no', 'Нет', null)),
            notify('hrg_tell', role('manager'), 'Человек ушёл, ищем замену: {{row.apl_name}}'), end('hrg_end', 'Ушёл раньше, ищем замену', 'ok')),
          branch('hrg_risk', 'Есть трудности', all(when('data.hrg_said', 'eq', 'risk')), notify('hrg_warn', role('manager'), 'Могут расстаться раньше срока: {{row.apl_name}}. {{data.hrg_note}}'), pause('hrg_week', { n: 7, unit: 'day' }), back('hrg_again', 'hrg_ask')), branch('hrg_ok', 'Всё хорошо', null)),
        count('hrg_last', 'Последняя проверка', 'date', { expr: 'если(пусто({row.apl_safe}); сегодня(); плюсдней({row.apl_safe}; -10))' }),
        condition('hrg_more', 'Гарантия ещё долго?', branch('hrg_more_yes', 'Да', all(when('data.hrg_last', 'gt', { ref: 'today' })), untilDay('hrg_wait', 'data.hrg_last'), back('hrg_check', 'hrg_ask')), branch('hrg_more_no', 'Нет', null)),
        condition('hrg_near', 'Гарантия закончилась?', branch('hrg_near_no', 'Нет', all(when('row.apl_safe', 'gt', { ref: 'today' })), untilDay('hrg_final', 'row.apl_safe')), branch('hrg_near_yes', 'Да', null)),
        step('hrg_safe', 'safe'),
        condition('hrg_client', 'Искали для заказчика?', branch('hrg_client_yes', 'Да', forClient, task('hrg_new', role('manager'), 'звонит заказчику: гарантия прошла, спросите отзыв и новые вакансии. {{row.apl_job.vac_client}}, {{row.apl_name}}', workdays(3), [field('hrg_heard', 'Что сказал заказчик', 'long')])), branch('hrg_client_no', 'Нет', null)),
      ],
    }),
  }, bases),
  talent_back: process({
    group: 'people', gain: 'Хороший человек, который не подошёл сейчас, найдётся через полгода без платного объявления.',
    name: 'Вернуться к кандидату из запаса', about: 'В назначенный день рекрутер пишет человеку из запаса. Интересно? Подбираем вакансию. Не ищет? Новая дата. Просит удалить данные? Телефон, почта и резюме стираются.', icon: 'repeat', kind: 'hiring',
    def: onDate('hrb', {
      base: CANDIDATES, field: 'rcp_next', shift: { n: 0, unit: 'day', dir: 'before' }, open: [when('cdt_status', 'eq', 'keep')], title: 'Из запаса: {{row.cdt_name}}', who: someone('row.@owner', 'recruiter'), ask: 'спрашивает, интересны ли человеку предложения: {{row.cdt_name}}, {{row.cdt_phone}}. {{row.cdt_job}}', due: workdays(3), question: ['Что ответил', 'Что ответил?'],
      next: { id: 'next', label: 'Пока не ищет', color: 'gold', day: 'Когда написать снова' },
      ends: [
        { id: 'yes', label: 'Интересно, подбираем вакансию', color: 'green', form: [field('hrb_note', 'Что ищет', 'text')], set: { cdt_status: val('new'), rcp_next: CLEAR, cdt_note: ref('data.hrb_note') } },
        { id: 'erase', label: 'Просит удалить данные', color: 'red', set: { cdt_name: val('Данные удалены'), cdt_phone: CLEAR, cdt_email: CLEAR, cdt_file: CLEAR, cdt_about: CLEAR, cdt_note: CLEAR, rcp_next: CLEAR, rcp_agree: val(false), cdt_status: val('no') } },
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ carry: ['rcp_app'] }), bases, 'payment_in', 'payment_late', 'payment_some', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const live = is('apl_step', 'in', LIVE);
const searching = only(is('vac_status', 'eq', 'search'));
const SECRET = ['vac_fee', 'vac_free'];

export const recruitment: Builtin = {
  id: 'recruitment', icon: 'id-card', name: 'Подбор персонала',
  about: 'Видно, кто из кандидатов на каком этапе и кто сейчас держит ответ: вы, заказчик или сам человек. Каждому отвечают за рабочий день, счёт уходит в первый день работы, а гарантия и хорошие люди из запаса не забыты.',
  group: 'service', words: 'кадровое агентство рекрутер рекрутинг hr найм вакансия вакансии резюме кандидаты соискатели хедхантинг персонал сотрудников массовый набор',
  fits: ['Кадровое агентство', 'Найм в свою компанию', 'Массовый набор', 'Няни, сиделки и домашний персонал', 'Модельное и актёрское агентство'],
  lacks: 'Сайты с вакансиями сами сюда не подключаются: на них вы даёте ссылку на анкету. Полей о возрасте, семье и здоровье нет намеренно. Сколько хранить данные кандидатов, решают законы вашей страны. Процент рекрутерам сам не начисляется: правило вы включаете в разделе «Мотивация».', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Воронка кандидатов', about: 'Сколько кандидатов за 90 дней сейчас на каждом этапе и где вы их теряете', roles: ['recruiter', 'owner'], config: report('base', APPS, { view: 'funnel', period: period('days90'), funnel: { field: 'apl_step', stages: ['new', 'show', 'meet', 'offer', 'start', 'safe'] } }) },
        { name: 'Почему не взяли', about: 'Причины отказов за 90 дней: наши, заказчиков и самих кандидатов', roles: ['recruiter', 'manager', 'owner'], config: report('base', APPS, { view: 'shares', period: period('days90'), filter: only(is('apl_step', 'in', ['no', 'gone'])), groups: [by('apl_why')], measures: [amount('n', 'Кандидатов', undefined, 'down')] }) },
        { name: 'Сколько дней закрываем вакансию', about: 'Закрытые вакансии по рекрутерам за год и сколько дней в среднем искали', roles: ['owner'], config: report('base', JOBS, { view: 'table', period: period('year', 'vac_closed'), filter: only(is('vac_status', 'eq', 'done')), groups: [by('vac_who')], measures: [amount('n', 'Закрыто'), calc('days', 'Дней в среднем', 'avg', 'vac_took', undefined, 'down')] }) },
        { name: 'Кто держит ответ', about: 'По скольким кандидатам сейчас ждут вас, заказчика или самого человека', roles: ['recruiter', 'manager', 'owner'], config: report('base', APPS, { view: 'shares', period: period('all'), filter: only(live), groups: [by('apl_wait')], measures: [amount('n', 'Кандидатов')] }) },
        { name: 'Откуда приходят кандидаты', about: 'Какой источник за год привёл людей и скольких из них взяли', roles: ['owner'], config: report('base', CANDIDATES, { view: 'table', period: period('year'), groups: [by('rcp_from')], measures: [amount('n', 'Кандидатов'), amount('took', 'Взяли', only(is('cdt_status', 'eq', 'take')))] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Мои кандидаты', icon: 'users', roles: ['recruiter'],
          blocks: [tasks, start('apply_new'), rows('board', 'Кандидаты по этапам', APPS, 'board', 'apl_step', ['apl_name', 'apl_wait', 'apl_who'], only(is('apl_step', 'in', [...LIVE, 'start']))), weekly(rows('meets', 'Собеседования', APPS, 'calendar', 'apl_meet', ['apl_name', 'apl_place'], only(is('apl_step', 'eq', 'meet')))), rows('jobs', 'Кого ищем', JOBS, 'table', null, ['vac_name', 'vac_client', 'vac_left', 'vac_until', 'vac_who'], searching)],
        },
        {
          name: 'Вакансии и заказчики', icon: 'briefcase', roles: ['manager'],
          blocks: [
            tasks, start('vacancy_new'), rows('jobs', 'Вакансии в работе', JOBS, 'table', null, ['vac_name', 'vac_client', 'vac_left', 'vac_until', 'vac_who', 'vac_fee'], searching), rows('silent', 'Ждём ответа заказчика', APPS, 'table', null, ['apl_name', 'apl_step', 'apl_who'], only(live, is('apl_wait', 'eq', 'client'))),
            rows('owe', 'Кто ещё не заплатил', PAYMENTS, 'table', null, ['pm_client', 'pm_what', 'pm_sum', 'pm_until', 'pm_status'], only(is('pm_status', 'in', ['wait', 'late']))),
          ],
        },
        {
          name: 'Подбор сегодня', icon: 'target', roles: ['owner'],
          blocks: [
            show('open', 'third', 'Людей ещё нужно найти', report('base', JOBS, { view: 'number', period: period('all'), filter: searching, measures: [calc('n', 'Людей', 'sum', 'vac_left')] })), show('started', 'third', 'Вышли за месяц', report('base', APPS, { view: 'number', compare: 'prev', period: period('month', 'apl_day'), filter: only(is('apl_step', 'in', ['start', 'safe'])), measures: [amount('n', 'Человек')] })),
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })), tasks, start('vacancy_new'),
            rows('burn', 'Вакансии горят', JOBS, 'table', null, ['vac_name', 'vac_client', 'vac_left', 'vac_until', 'vac_who'], only(is('vac_status', 'eq', 'search'), is('vac_until', 'lt', { ref: 'today' }))), rows('safe', 'Гарантия', APPS, 'table', null, ['apl_name', 'apl_day', 'apl_safe', 'apl_who'], only(is('apl_step', 'eq', 'start'))),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: { hiring: { name: 'Подбор людей', icon: 'id-card', color: 'violet', about: 'Вакансии, кандидаты и собеседования' }, ...kinds('payments') },
      roles: { recruiter: { name: 'Рекрутер', color: 'violet', about: 'Ищет людей, говорит с ними, показывает и следит, как они вышли на работу', hireable: true }, manager: { ...ROLES.manager, about: 'Берёт вакансии у заказчиков, узнаёт их ответ и получает оплату' }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(customers, 'Компании и люди, которым вы ищете сотрудников'), vacancies: { ...base('Вакансии', 'briefcase', 'Кого ищем, для кого и сколько ещё нужно', jobs), views: { ...board('vac_status'), ...calendar('vac_until') } },
        candidates: { ...base('Кандидаты', 'users', 'Все, кто откликнулся: кто ищет сейчас, а кто остался в запасе', pool), views: board('cdt_status') },
        applications: { ...base('Кандидаты на вакансиях', 'id-card', 'Кто на какую вакансию идёт, на каком он этапе и кто держит ответ', apps), views: { po_etapam: { name: 'По этапам', type: 'board', config: { sort: [], columns: [], boardField: 'apl_step' } }, ...calendar('apl_meet', 'week') } }, payments: paymentBase(bases.payments),
      },
      inbox: INBOX, processes: flows(),
      rights: {
        // Рекрутер видит всех кандидатов: иначе одного человека покажут двое. Сколько платит заказчик, он не видит.
        recruiter: { ...v.rights('recruiter'), bases: { clients: nameOnly, vacancies: { ...look, edit: 'own', hidden: SECRET }, candidates: work, applications: work }, kinds: { hiring: run('all') } },
        manager: { ...v.rights('manager'), inbox: 'all', bases: { clients: work, vacancies: work, candidates: { ...look, hidden: ['cdt_phone', 'cdt_email', 'cdt_note', 'cdt_file'] }, applications: look, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { hiring: run('own'), payments: run('own') } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal'],
          bases: { clients: keep, vacancies: keep, candidates: keep, applications: keep, payments: keep, staff: look }, kinds: { hiring: lead, payments: lead },
        },
      },
    };
  },
};
