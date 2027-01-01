// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Сотрудники от отклика до ежегодного разговора. Отпуск лежит рядом, в staff.ts.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, Step } from '@crm/shared/process';
import { all, approval, back, branch, choice, condition, end, field, money as operation, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { def, kinds, roles } from '../templates/common.ts';
import { ACCOUNT, base, CORE, role, staff as people } from '../templates/kit.ts';
import { book } from './book.ts';
import { GIVEN_BACK, settle } from './spending.ts';
import { board, calendar, fromLimit, LIMIT, tell } from './steps.ts';

const STAFF = 'bases.staff';
const staffFields: FieldDef[] = [...people.fields, field('prn_result', 'Испытательный срок', 'list', { options: [choice('pass', 'Прошёл', 'green'), choice('more', 'Продлили', 'gold'), choice('fail', 'Не прошёл', 'red')] })];
const TRIPS = 'bases.trips';
const trips: FieldDef[] = [
  field('trp_where', 'Куда', 'text', must), field('trp_who', 'Кто едет', 'user'), field('trp_from', 'С какого дня', 'date'), field('trp_to', 'По какой день', 'date'), field('trp_sum', 'Выдали с собой', 'money'), field('trp_spent', 'Потрачено', 'money'),
  field('trp_status', 'Статус', 'list', { initial: { value: 'plan' }, options: [choice('plan', 'Согласована', 'blue'), choice('done', 'Закончена', 'green')] }), field('trp_result', 'Чем закончилась', 'long'),
];
/** Кандидаты общие с шаблоном «Подбор персонала»: свои поля он дописывает сверху. */
export const CANDIDATES = 'bases.candidates';
export const candidates: FieldDef[] = [
  field('cdt_name', 'Имя', 'text', must), field('cdt_phone', 'Телефон', 'phone'), field('cdt_email', 'Почта', 'email'), field('cdt_job', 'На какую работу', 'text'), field('cdt_about', 'О себе', 'long'), field('cdt_file', 'Резюме', 'file'), field('cdt_meet', 'Встреча', 'datetime'),
  field('cdt_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Новый', 'slate'), choice('meet', 'Позвали на встречу', 'blue'), choice('take', 'Берём', 'green'), choice('keep', 'В запасе', 'gold'), choice('no', 'Отказали', 'red')] }), field('cdt_note', 'Почему так решили', 'long'),
];
const TALKS = 'bases.staff_talks';
const marks = [choice('great', 'Лучше, чем ждали', 'green'), choice('good', 'Хорошо', 'blue'), choice('help', 'Нужна помощь', 'gold')];
const talks: FieldDef[] = [
  field('stk_name', 'Сотрудник', 'text', must), field('stk_who', 'Кого оценивали', 'user'), field('stk_for', 'За какое время', 'text'), field('stk_mark', 'Как справляется', 'list', { options: marks }), field('stk_goals', 'Цели', 'long'), field('stk_talk', 'О чём договорились', 'long'), field('stk_day', 'Когда говорили', 'date'),
];
const fields = { staff: staffFields, trips, candidates, staff_talks: talks };

const candidate = (id: string, value: string, note = false): Step => record(id, 'update', CANDIDATES, 'step:cad_card', { cdt_status: val(value), ...(note ? { cdt_note: ref('data.cad_note') } : {}) });
/** Ответить вежливо и сразу: молчание запоминают дольше, чем отказ. */
const refuse = (n: 1 | 2): Step[] => [
  candidate(`cad_no${n}`, 'no', n === 2),
  tell(`cad_sorry${n}`, 'step.cad_card.rowId', 'Здравствуйте, {{data.cad_name}}! Спасибо за интерес к нам. Сейчас мы выбрали другого человека. Желаем найти хорошее место.', task(`cad_ring${n}`, role('owner'), 'сообщает об отказе: {{data.cad_name}}, {{data.cad_phone}}', workdays(2))),
];
const keep = (n: 1 | 2): Step[] => [
  candidate(`cad_keep${n}`, 'keep', n === 2),
  tell(`cad_kept${n}`, 'step.cad_card.rowId', 'Здравствуйте, {{data.cad_name}}! Спасибо за интерес к нам. Сейчас подходящей работы нет, но мы сохранили вашу анкету и напишем, когда такая работа появится.', task(`cad_call${n}`, role('owner'), 'сообщает, что анкета в запасе: {{data.cad_name}}, {{data.cad_phone}}', workdays(2))),
];
const toMeet = all(when('cad_first', 'eq', 'meet'));
const mentor: Executor = { kind: 'ref', ref: 'data.nhr_mentor', otherwise: starter };

export const team = book('people', () => ({
  trip: {
    name: 'Командировка', about: 'Поездка согласована, деньги выданы, а после возвращения не забыты ни итоги, ни чеки. Остаток возвращают, перерасход доплачивают.', icon: 'plane', kind: 'staff', every: true, words: 'поездка служебная билеты гостиница суточные командировочные отчёт',
    def: def({
      title: 'Командировка: {{req.starter}}, {{data.trv_where}}',
      form: [field('trv_where', 'Куда', 'text', must), field('trv_why', 'Зачем', 'long', must), field('trv_from', 'С какого дня', 'date', must), field('trv_to', 'По какой день', 'date', must), field('trv_sum', 'Сколько денег нужно с собой', 'money', { hint: 'Пусто, если платить не придётся' })],
      steps: [
        condition('trv_right', 'Даты по порядку?', branch('trv_yes', 'Да', all(when('data.trv_to', 'gte', { ref: 'data.trv_from' }))), branch('trv_no', 'Нет', null, end('trv_stop', 'Последний день раньше первого. Подайте заявку ещё раз'))),
        approval('trv_ok', role('owner'), 'согласует поездку: {{req.starter}}, {{data.trv_where}}, с {{data.trv_from}} по {{data.trv_to}}', workdays(2)),
        record('trv_card', 'create', TRIPS, 'source', { trp_where: ref('data.trv_where'), trp_who: ref('req.starter'), trp_from: ref('data.trv_from'), trp_to: ref('data.trv_to'), trp_sum: ref('data.trv_sum'), trp_status: val('plan') }),
        condition('trv_money', 'Нужны деньги с собой?',
          branch('trv_some', 'Да', all(when('data.trv_sum', 'gt', 0)), task('trv_give', role('accountant'), 'выдаёт деньги на поездку: {{req.starter}}, {{data.trv_sum}}', workdays(1), [], { late: 'lead' }), operation('trv_out', 'expense', 'categories.prochie_rashody', ACCOUNT, ref('data.trv_sum'), 'Командировка: {{data.trv_where}}')),
          branch('trv_none', 'Нет', null)),
        { id: 'trv_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.trv_to', filter: all() },
        task('trv_report', starter, 'рассказывает, чем закончилась поездка: {{data.trv_where}}', workdays(3), [field('trv_result', 'Чем закончилась', 'long', must), field('trv_spent', 'Сколько всего потратили', 'money', { ...must, default: val(0), hint: 'Вместе со своими деньгами. Ноль, если не тратили' }), field('trv_files', 'Чеки', 'file')], { late: 'lead' }),
        condition('trv_paid', 'Были расходы?', branch('trv_costs', 'Да', all(when('data.trv_spent', 'gt', 0)), approval('trv_check', role('accountant'), 'проверяет чеки за поездку: {{req.starter}}, потрачено {{data.trv_spent}}', workdays(2), 'trv_report')), branch('trv_free', 'Нет', null)),
        ...settle('trs', 'data.trv_sum', 'data.trv_spent'),
        record('trv_done', 'update', TRIPS, 'step:trv_card', { trp_spent: ref('data.trv_spent'), trp_result: ref('data.trv_result'), trp_status: val('done') }),
      ],
    }),
  },
  candidate: {
    name: 'Кандидат: от отклика до решения', about: 'Отклики собираются в одном месте, и каждому ответят: позовут на встречу, оставят в запасе или вежливо откажут. Когда срок хранения выйдет, анкету напомнят удалить.', icon: 'user', kind: 'staff', words: 'вакансия резюме собеседование подбор найм отклик соискатель персонал анкета рекрутинг нанять найти сотрудника',
    asks: { days: { name: 'Через сколько дней удалить анкету', hint: 'Считается от отказа или от дня, когда кандидата оставили в запасе', at: 'cad_store.due.n', min: 1, max: 1000 } },
    def: def({
      start: { kind: 'link' }, title: 'Кандидат: {{data.cad_name}}, {{data.cad_job}}',
      form: [
        field('cad_name', 'Как вас зовут', 'text', must), field('cad_phone', 'Телефон', 'phone', must), field('cad_email', 'Почта', 'email'), field('cad_job', 'Кем хотите работать', 'text', must), field('cad_about', 'Расскажите о себе', 'long'), field('cad_file', 'Резюме', 'file'),
        field('cad_rule', 'Можно хранить мою анкету, пока вы решаете, и какое-то время после, на случай другой работы', 'bool', { ...must, onlyYes: true }),
      ],
      steps: [
        { ...record('cad_card', 'create', CANDIDATES, 'source', { cdt_name: ref('data.cad_name'), cdt_phone: ref('data.cad_phone'), cdt_email: ref('data.cad_email'), cdt_job: ref('data.cad_job'), cdt_about: ref('data.cad_about'), cdt_file: ref('data.cad_file'), cdt_status: val('new') }), owner: role('owner') },
        task('cad_look', role('owner'), 'смотрит отклик: {{data.cad_name}}, {{data.cad_job}}', workdays(2), [
          field('cad_first', 'Что решили', 'list', { ...must, options: [choice('meet', 'Позвать на встречу', 'green'), choice('keep', 'В запас', 'gold'), choice('no', 'Не подходит', 'slate')] }), field('cad_when', 'Когда встреча', 'datetime', { showWhen: toMeet, requiredWhen: toMeet }), field('cad_place', 'Где встречаемся', 'text', { showWhen: toMeet, requiredWhen: toMeet, hint: 'Адрес или ссылка на звонок' }),
        ], { late: 'lead' }),
        condition('cad_what', 'Что решили?',
          branch('cad_not', 'Не подходит', all(when('data.cad_first', 'eq', 'no')), ...refuse(1)),
          branch('cad_later', 'В запас', all(when('data.cad_first', 'eq', 'keep')), ...keep(1)),
          branch('cad_go', 'Позвать на встречу', null,
            record('cad_plan', 'update', CANDIDATES, 'step:cad_card', { cdt_status: val('meet'), cdt_meet: ref('data.cad_when') }),
            tell('cad_invite', 'step.cad_card.rowId', 'Здравствуйте, {{data.cad_name}}! Спасибо за отклик. Приглашаем на встречу {{data.cad_when}}, {{data.cad_place}}. Время не подходит? Ответьте на это сообщение.', task('cad_ring', role('owner'), 'зовёт на встречу {{data.cad_when}}: {{data.cad_name}}, {{data.cad_phone}}', workdays(1))),
            { id: 'cad_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.cad_when', filter: all() },
            task('cad_talk', role('owner'), 'решает после встречи: {{data.cad_name}}, {{data.cad_job}}', workdays(2), [
              field('cad_last', 'Берём?', 'list', { ...must, options: [choice('take', 'Берём', 'green'), choice('keep', 'В запас', 'gold'), choice('no', 'Отказ', 'red')] }), field('cad_note', 'Почему так решили', 'long', { ...must, hint: 'Кандидат этого не увидит' }),
            ], { late: 'lead' }),
            condition('cad_final', 'Берём?',
              branch('cad_reject', 'Отказ', all(when('data.cad_last', 'eq', 'no')), ...refuse(2)),
              branch('cad_reserve', 'В запас', all(when('data.cad_last', 'eq', 'keep')), ...keep(2)),
              branch('cad_take', 'Берём', null, candidate('cad_yes', 'take', true), end('cad_hired', 'Берём. Теперь запустите «Приём на работу»', 'ok'))))),
        // Кандидат разрешил хранить анкету не навсегда. За это время его могли взять или удалить раньше: тогда напоминать не о чем.
        { id: 'cad_store', kind: 'wait', mode: 'time', due: { n: 180, unit: 'day' }, until: null, filter: all() },
        condition('cad_left', 'Анкета ещё лежит?', branch('cad_left_yes', 'Да', all(when('step.cad_card.cdt_status', 'in', ['no', 'keep'])), task('cad_forget', role('owner'), 'удаляет анкету из базы «Кандидаты», срок хранения вышел: {{data.cad_name}}', workdays(5), [], { late: 'lead' })), branch('cad_left_no', 'Нет', null)),
      ],
    }),
  },
  new_hire: {
    name: 'Приём на работу', about: 'К первому дню готовы договор, место и вход в CRM, а потом кто-то спросит, как дела. Ставку выше вашего порога утверждает управляющий.', icon: 'user', kind: 'staff', words: 'новый сотрудник принять оформить нанять найм онбординг адаптация первый день договор стажёр',
    asks: { limit: { ...LIMIT('nhr_big'), name: 'С какой ставки в месяц нужно согласие', hint: 'Ноль: согласовать каждого' }, week: { name: 'Через сколько дней спросить, как дела', at: 'nhr_week.due.n', min: 1, max: 90 } },
    def: def({
      title: 'Приём: {{data.nhr_name}}, {{data.nhr_job}}',
      form: [
        field('nhr_name', 'ФИО', 'text', must), field('nhr_phone', 'Телефон', 'phone'), field('nhr_job', 'Должность', 'text', must), field('nhr_rate', 'Ставка в месяц', 'money'), field('nhr_date', 'Первый день', 'date', must), field('nhr_docs', 'Документы', 'file', { personal: true }), field('nhr_mentor', 'Кто поможет освоиться', 'user'),
        field('nhr_role', 'Роль в CRM', 'text', { pick: 'role', hint: 'Нужен вход в CRM? Выберите роль. Для этого у вас должно быть право управлять сотрудниками' }),
      ],
      steps: [
        fromLimit('nhr_big', 'data.nhr_rate', approval('nhr_ok', role('owner'), 'согласует приём: {{data.nhr_name}}, {{data.nhr_job}}, ставка {{data.nhr_rate}}', workdays(1))),
        record('nhr_card', 'create', STAFF, 'source', { st_name: ref('data.nhr_name'), st_status: val('works'), st_job: ref('data.nhr_job'), st_hired: ref('data.nhr_date'), st_rate: ref('data.nhr_rate'), st_phone: ref('data.nhr_phone'), st_docs: ref('data.nhr_docs') }),
        condition('nhr_login', 'Нужен вход в CRM?',
          branch('nhr_yes', 'Да', all(when('data.nhr_role', 'filled')), { id: 'nhr_user', kind: 'action', action: 'user.create', title: 'Создать вход в CRM', inputs: { name: ref('data.nhr_name'), roleId: ref('data.nhr_role') } }, record('nhr_link', 'update', STAFF, 'step:nhr_card', { st_user: ref('step.nhr_user.userId') })),
          branch('nhr_no', 'Нет', null)),
        { ...task('nhr_ready', starter, 'готовит всё к первому дню {{data.nhr_date}}: {{data.nhr_name}}', workdays(2), [field('nhr_contract', 'Подписанный договор', 'file'), field('nhr_place', 'Рабочее место готово', 'bool'), field('nhr_keys', 'Ключи, форма и доступы готовы', 'bool')], { late: 'lead' }), due: { ref: 'data.nhr_date' } },
        { id: 'nhr_first', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.nhr_date', filter: all() },
        notify('nhr_meet', mentor, 'Сегодня первый день: {{data.nhr_name}}, {{data.nhr_job}}. Встретьте и помогите освоиться'),
        { id: 'nhr_week', kind: 'wait', mode: 'time', due: { n: 7, unit: 'day' }, until: null, filter: all() },
        task('nhr_ask', mentor, 'узнаёт, как дела у новичка: {{data.nhr_name}}', workdays(2), [field('nhr_mood', 'Как идёт', 'list', { ...must, options: [choice('good', 'Всё хорошо', 'green'), choice('hard', 'Есть трудности', 'gold')] }), field('nhr_note', 'Что рассказывает', 'long', { requiredWhen: all(when('nhr_mood', 'eq', 'hard')) })]),
        condition('nhr_how', 'Есть трудности?', branch('nhr_bad', 'Да', all(when('data.nhr_mood', 'eq', 'hard')), notify('nhr_tell', role('owner'), 'Новичку трудно: {{data.nhr_name}}. {{data.nhr_note}}')), branch('nhr_fine', 'Нет', null)),
      ],
    }),
  },
  probation: {
    name: 'Испытательный срок', about: 'Решение принимают вовремя, а не когда срок уже прошёл. Сначала говорит сотрудник, потом решает управляющий.', icon: 'clock', kind: 'staff', words: 'испытание стажировка новичок оставить решение адаптация срок',
    asks: { days: { name: 'Через сколько дней после приёма решать', hint: 'Лучше за неделю-две до конца срока', at: 'start.shift.n', min: 1, max: 365 }, more: { name: 'На сколько дней продлевать', at: 'prb_wait.due.n', min: 1, max: 180 } },
    def: def({
      start: { kind: 'date', baseId: STAFF, field: 'st_hired', shift: { n: 75, unit: 'day', dir: 'after' }, time: '10:00', filter: all(when('st_status', 'eq', 'works')) }, title: 'Испытательный срок: {{row.st_name}}',
      steps: [
        condition('prb_login', 'Есть вход в CRM?', branch('prb_has', 'Да', all(when('row.st_user', 'filled')), task('prb_self', { kind: 'ref', ref: 'row.st_user', otherwise: { kind: 'role', roleId: 'roles.owner', team: 'any' } }, 'рассказывает, как идёт работа', workdays(3), [field('prb_good', 'Что получается', 'long', must), field('prb_need', 'Чего не хватает', 'long')])), branch('prb_none', 'Нет', null)),
        task('prb_decide', role('owner'), 'решает после разговора, остаётся ли {{row.st_name}}', workdays(3), [field('prb_said', 'Что решили', 'list', { ...must, options: [choice('pass', 'Остаётся', 'green'), choice('more', 'Продлить срок', 'gold'), choice('fail', 'Расстаёмся', 'red')] }), field('prb_note', 'Что сказали сотруднику', 'long', must)], { late: 'lead' }),
        condition('prb_what', 'Что решили?',
          branch('prb_more', 'Продлить срок', all(when('data.prb_said', 'eq', 'more')), record('prb_mark1', 'update', STAFF, 'source', { prn_result: val('more') }), { id: 'prb_wait', kind: 'wait', mode: 'time', due: { n: 30, unit: 'day' }, until: null, filter: all() }, back('prb_again', 'prb_login')),
          branch('prb_fail', 'Расстаёмся', all(when('data.prb_said', 'eq', 'fail')), record('prb_mark2', 'update', STAFF, 'source', { prn_result: val('fail') }), end('prb_end', 'Расстаёмся. Дальше поможет процесс «Увольнение»', 'ok')),
          branch('prb_pass', 'Остаётся', null, record('prb_mark3', 'update', STAFF, 'source', { prn_result: val('pass') }))),
      ],
    }),
  },
  staff_review: {
    name: 'Оценка сотрудника', about: 'Разговор о работе раз в полгода, а не при увольнении: сотрудник отвечает на вопросы, вы договариваетесь о целях, и обе стороны видят одно и то же.', icon: 'award', kind: 'staff', words: 'аттестация встреча один на один цели обратная связь развитие ревью итоги года',
    def: def({
      title: 'Оценка: {{data.rvw_who}}, {{data.rvw_for}}', form: [field('rvw_who', 'С кем говорим', 'user', must), field('rvw_for', 'За какое время', 'text', { ...must, hint: 'Например, полгода' })],
      steps: [
        task('rvw_self', { kind: 'ref', ref: 'data.rvw_who' }, 'отвечает на вопросы о своей работе за {{data.rvw_for}}', workdays(5), [field('rvw_proud', 'Что получилось лучше всего', 'long', must), field('rvw_hard', 'Что мешает', 'long'), field('rvw_wish', 'Чему хочется научиться', 'long')], { late: 'lead' }),
        task('rvw_talk', starter, 'говорит с сотрудником и записывает итоги: {{data.rvw_who}}', workdays(5), [field('rvw_mark', 'Как справляется', 'list', { ...must, options: marks }), field('rvw_deal', 'О чём договорились', 'long', must), field('rvw_goals', 'Цели до следующего разговора', 'long', must)]),
        approval('rvw_agree', { kind: 'ref', ref: 'data.rvw_who' }, 'подтверждает, что итоги записаны верно. Цели: {{data.rvw_goals}}', workdays(3), 'rvw_talk'),
        record('rvw_card', 'create', TALKS, 'source', { stk_name: ref('data.rvw_who'), stk_who: ref('data.rvw_who'), stk_for: ref('data.rvw_for'), stk_mark: ref('data.rvw_mark'), stk_goals: ref('data.rvw_goals'), stk_talk: ref('data.rvw_deal'), stk_day: ref('today') }),
      ],
    }),
  },
  birthday_staff: {
    name: 'День рождения сотрудника', about: 'Накануне управляющий узнаёт, кого завтра поздравить. Год рождения в сообщении не пишется.', icon: 'gift', kind: 'staff', words: 'поздравить именинник коллега праздник подарок',
    def: def({
      start: { kind: 'date', baseId: STAFF, field: 'st_birth', shift: { n: 1, unit: 'day', dir: 'before' }, time: '10:00', yearly: true, filter: all(when('st_status', 'ne', 'dismissed')) }, title: 'День рождения: {{row.st_name}}',
      steps: [notify('bds_tell', role('owner'), 'Завтра день рождения: {{row.st_name}}')],
    }),
  },
}), fields, () => ({
  accounts: CORE.accounts, categories: { prochie_rashody: CORE.categories.prochie_rashody, ...GIVEN_BACK }, kinds: kinds('staff'), roles: roles('owner', 'accountant'),
  bases: {
    staff: base(people.name, people.icon, 'Карточки людей: по ним работают кадры и зарплаты', staffFields),
    trips: { ...base('Командировки', 'plane', 'Кто, куда и когда едет', trips), views: calendar('trp_from') }, candidates: { ...base('Кандидаты', 'users', 'Кто хочет у вас работать и что вы ответили', candidates), views: board('cdt_status') }, staff_talks: base('Разговоры о работе', 'award', 'Цели и договорённости с сотрудниками', talks),
  },
}));
