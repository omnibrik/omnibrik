// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Запись на время: от ссылки для клиента до «пора прийти снова». Подходит салону, врачу, автосервису и репетитору: меняются только роли и свои поля.
import type { FieldDef, ListOption } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Ref, Step } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { all, branch, choice, CLEAR, condition, end, field, hours, money as operation, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { client, clientBase, CLIENTS, clients, def, kinds, paymentBase, PAYMENTS, payments, roles, serviceBase, SERVICES, services, service, visit, visitBase, VISITS, visits as rows, visitTime } from '../templates/common.ts';
import { role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { invite, tell, withClient } from './steps.ts';

/** Что клиенту нужно знать о себе, чтобы процессы записи работали: возьмите эти поля в свою базу clients(...visitClient). */
export const visitClient = [client.agree, client.last, client.next, client.why, client.booked];

export interface VisitOptions {
  /** Роль, которая звонит, записывает и отмечает приход. */
  desk?: string;
  /** Роль, которая узнаёт о новой записи, когда мастер один. Обычно та же, что и desk. */
  told?: string;
  /** Записывают к человеку из поля «К кому». false: мастер один, и выбирать не из кого. */
  master?: boolean;
  /** Не писать имён в названиях заявок и уведомлениях: врач, психолог, юрист. */
  quiet?: boolean;
  /** Одним телефоном пользуются несколько человек: дети, семья, питомцы. */
  family?: boolean;
  /** Свои поля в форме записи и куда их записать: { form: [field('bk_car', 'Машина', 'text')], set: { au_car: 'bk_car' } }. Ключи начинаются с bk_. */
  ask?: { form: FormField[]; set: Record<string, string> };
  /** То же, но спрашивают только свои, когда записывают сами: этап лечения, назначение врача. Клиент по ссылке этого не видит. Вопрос с тем же ключом, что в ask, заменяет его. */
  askDesk?: { form: FormField[]; set: Record<string, string> };
  /** Что сделать с новой записью, пока о ней ещё не сообщили: найти питомца, машину. card: шаг, который её создал, p и n: начало и конец id для своих шагов. */
  booked?: (x: { p: 'bk' | 'bd'; n: 1 | 2 | 3; card: string; client: Ref }) => Step[];
  /** Правило, с которым клиент соглашается, когда записывается сам: «Отменить запись можно не позже чем за сутки». */
  rule?: string;
  /** false: день следующего визита не спрашивают. Тогда не нужны ни процесс visit_again, ни поля cl_next, cl_why и cl_booked. */
  again?: boolean;
  /** День следующего визита система предлагает сама, по услуге: нужно поле service.again. Другого дня человек не назовёт, и клиента позовут в этот. */
  every?: boolean;
  /** Кто не пришёл, того на следующий день зовёт visit_again. Отдельный процесс visit_missed тогда не нужен. */
  lost?: boolean;
  /** Что написать клиенту, когда пора прийти снова. */
  recall?: string;
  /** Своё напоминание: что написать клиенту и что сделать сотруднику, если писать некуда. Например, с тем, как подготовиться к визиту. */
  remind?: { text: string; call: string };
  /** Сумму визита записать и в саму запись: нужна для отчётов и процесса visit_share. Добавьте поле visit.sum. */
  sum?: boolean;
  /** Кто отмечает, как прошёл визит. Обычно ресепшен: там же берут оплату. */
  closes?: Executor;
  /** Свои поля в задаче «Как прошёл визит», свои варианты оплаты и что сделать, когда клиент пришёл или не пришёл. */
  close?: { form?: FormField[]; paid?: ListOption[]; set?: Record<string, Operand>; came?: Step[]; missed?: Step[];
    /** При каких из своих вариантов оплаты тоже спросить сумму. */
    priced?: string[];
    /** Какую сумму предложить. Обычно это цена услуги. */
    price?: Operand;
    /** «За что» в оплате. Обычно это услуга, а у врача просто приём: об оплате напоминают вслух и в уведомлениях. */
    what?: Operand;
  };
}

const came = all(when('bf_said', 'eq', 'came'));
const later = all(when('bf_said', 'eq', 'came'), when('bf_paid', 'eq', 'later'));
/** Услугу могли не выбрать, а «За что» в оплате обязательно. */
const forWhat: Operand = { expr: 'если(пусто({row.vi_service.sv_name}); "Визит"; {row.vi_service.sv_name})' };
/** Сегодня и ещё столько дней, сколько указано у услуги. Не указано: поле остаётся пустым. */
const AFTER: Operand = { expr: 'если(пусто({row.vi_service.sv_again}); ""; плюсдней(сегодня(); {row.vi_service.sv_again}))' };
/** Отмена отпускает время: иначе в календаре оно осталось бы занятым. */
const freed = { vi_status: val('cancel'), vi_was: ref('row.vi_at'), vi_at: CLEAR } as const;

export const visitRecipes = (o: VisitOptions = {}): Record<string, Recipe> => {
  const { desk = 'desk', told = desk, master = true, quiet = false, family = false, again = true, every = false, lost = false, sum = false, rule, ask, askDesk, closes, close } = o;
  const recall = o.recall ?? 'Здравствуйте! Вы просили напомнить о следующем визите. Ответьте на это сообщение, и мы подберём удобное время.';
  const atDesk = role(desk);
  /** Название заявки или задачи: с именем и без него. */
  const say = (open: string, closed: string) => (quiet ? closed : open);
  /** Мастер из записи, а если его там нет, ресепшен. */
  const his: Executor = master ? { kind: 'ref', ref: 'row.vi_master', otherwise: { kind: 'role', roleId: `roles.${desk}`, team: 'any' } } : atDesk;
  const booking = (p: string, outside: boolean): FormField[] => [
    field(`${p}_service`, 'Услуга', 'link', { ...must, linkBaseId: SERVICES, ...(outside ? { where: all(when('sv_open', 'eq', true)), outside: { show: ['sv_price', 'sv_minutes'] } } : {}) }),
    ...(master ? [field(`${p}_master`, 'К кому', 'user')] : []),
    field(`${p}_at`, 'Когда', 'datetime', { ...must, slot: { ...newSlot(), same: `${VISITS}.vi_at`, ...(master ? { by: `${p}_master` } : {}), service: `${p}_service` } }),
    ...[...(ask?.form ?? []).filter((f) => outside || !askDesk?.form.some((x) => x.id === f.id)), ...(outside ? [] : (askDesk?.form ?? []))].map((f) => ({ ...f, id: f.id.replace(/^bk_/, `${p}_`) })),
    field(`${p}_note`, outside ? 'Что нам знать заранее' : 'Комментарий', 'long'),
  ];
  const news = {
    bk: say('Новая запись: {{data.bk_service}}, {{data.bk_at}}', 'Новая запись: {{data.bk_at}}'), bd: say('Новая запись: {{data.bd_service}}, {{data.bd_at}}', 'Новая запись: {{data.bd_at}}'),
  };
  /** Строка в «Записях» и уведомление тому, к кому записали. */
  const card = (p: 'bk' | 'bd', name: Ref | { expr: string }) => (row: Ref, n: 1 | 2 | 3): Step[] => [
    record(`${p}_card${n}`, 'create', VISITS, 'source', {
      vi_name: typeof name === 'string' ? ref(name) : name, vi_client: ref(row), vi_service: ref(`data.${p}_service`), ...(master ? { vi_master: ref(`data.${p}_master`) } : {}), vi_at: ref(`data.${p}_at`), vi_status: val('wait'), vi_note: ref(`data.${p}_note`),
      ...Object.fromEntries(Object.entries({ ...ask?.set, ...(p === 'bd' ? askDesk?.set : {}) }).map(([k, id]) => [k, ref(`data.${id.replace(/^bk_/, `${p}_`)}`)])),
    }),
    ...(o.booked?.({ p, n, card: `${p}_card${n}`, client: row }) ?? []),
    notify(`${p}_tell${n}`, master ? { kind: 'ref', ref: `step.${p}_card${n}.@owner`, otherwise: { kind: 'role', roleId: `roles.${desk}`, team: 'any' } } : role(told), news[p]),
  ];
  const priced = all(when('bf_said', 'eq', 'came'), when('bf_paid', 'in', ['now', 'later', ...(close?.priced ?? [])]));
  return {
    visit_link: {
      name: 'Запись по ссылке', about: 'Клиент сам выбирает услугу и свободное время. Двое на одно время не запишутся, а звонить и переписываться не нужно.', icon: 'calendar', kind: 'visits', words: 'онлайн запись записаться самостоятельно бронирование время календарь ссылка',
      def: def({
        start: { kind: 'link' }, title: say('Запись: {{data.bk_name}}, {{data.bk_at}}', 'Запись: {{data.bk_at}}'),
        form: [field('bk_name', 'Как вас зовут', 'text', must), field('bk_phone', 'Телефон', 'phone', must), field('bk_email', 'Почта', 'email', { hint: 'Пришлём напоминание' }), ...booking('bk', true), ...(rule ? [field('bk_rule', rule, 'bool', { ...must, onlyYes: true })] : [])],
        steps: [...withClient('bk', { name: 'data.bk_name', phone: 'data.bk_phone', email: 'data.bk_email', family }, card('bk', 'data.bk_name')), end('bk_end', 'Вы записаны. Ждём вас', 'ok')],
      }),
    },
    visit_desk: {
      name: 'Записать клиента', about: 'Позвонили или пришли сами: имя, услуга, свободное время, и запись стоит в календаре. Постоянный клиент в базе не задвоится.', icon: 'calendar', kind: 'visits', words: 'звонок по телефону ресепшен администратор новая запись календарь',
      def: def({
        title: say('Запись: {{data.bd_service}}, {{data.bd_at}}', 'Запись: {{data.bd_at}}'),
        form: [
          field('bd_client', 'Клиент', 'link', { linkBaseId: CLIENTS, hint: 'Пришёл впервые? Оставьте пустым и впишите имя' }),
          field('bd_name', 'Как зовут', 'text', { showWhen: all(when('bd_client', 'empty')), requiredWhen: all(when('bd_client', 'empty')) }), field('bd_phone', 'Телефон', 'phone', { showWhen: all(when('bd_client', 'empty')), requiredWhen: all(when('bd_client', 'empty')) }),
          ...booking('bd', false),
        ],
        steps: [condition('bd_who', 'Клиент уже выбран?',
          branch('bd_chosen', 'Да', all(when('data.bd_client', 'filled')), ...card('bd', 'data.bd_client.cl_name')('data.bd_client', 3)),
          branch('bd_new', 'Нет', null, ...withClient('bd', { name: 'data.bd_name', phone: 'data.bd_phone', family }, card('bd', 'data.bd_name'))))],
      }),
    },
    visit_remind: {
      name: 'Напомнить о записи', about: 'За сутки до визита клиент получает сообщение. Писать некуда? Тогда сотрудник получает задачу позвонить. Меньше пустых часов.', icon: 'bell', kind: 'visits', words: 'напоминание неявка подтвердить визит приём завтра позвонить',
      def: def({
        // Сервер мог стоять выключенным: о прошедшей записи напоминать поздно.
        start: { kind: 'date', baseId: VISITS, field: 'vi_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: null, filter: all(when('vi_status', 'eq', 'wait'), when('vi_at', 'gt', { ref: 'now' })) }, title: say('Напомнить о записи: {{row.vi_name}}, {{row.vi_at}}', 'Напомнить о записи: {{row.vi_at}}'),
        steps: [
          tell('br_say', 'row.vi_client', o.remind?.text ?? 'Здравствуйте! Напоминаем о записи: {{row.vi_at}}. Если планы изменились, ответьте на это сообщение, и мы подберём другое время.',
            task('br_call', atDesk, o.remind?.call ?? say('напоминает клиенту о записи: {{row.vi_name}}, {{row.vi_at}}', 'напоминает клиенту о записи: {{row.vi_at}}'), hours(3), [
              field('br_said', 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Придёт', 'green'), choice('move', 'Перенесли на другое время', 'blue'), choice('no', 'Не придёт', 'red'), choice('none', 'Не дозвонились', 'gold')], hint: 'Переносите? Поставьте новое время в карточке записи, и о нём тоже напомнят' }),
            ]),
            condition('br_what', 'Что ответил клиент?',
              branch('br_yes', 'Придёт', all(when('data.br_said', 'eq', 'yes')), record('br_sure', 'update', VISITS, 'source', { vi_status: val('sure') })),
              branch('br_no', 'Не придёт', all(when('data.br_said', 'eq', 'no')), record('br_free', 'update', VISITS, 'source', freed)),
              branch('br_rest', 'Остальное', null))),
        ],
      }),
    },
    visit_close: {
      name: 'Визит закончен', about: 'Через час после начала спрашивает, пришёл ли клиент и заплатил ли он. Деньги и долги попадают в «Оплаты», а в карточке клиента видно, когда он был.', icon: 'clipboard-check', kind: 'visits', words: 'пришёл оплата визит приём прошёл отметить посещение касса',
      def: def({
        start: { kind: 'date', baseId: VISITS, field: 'vi_at', shift: { n: 1, unit: 'hour', dir: 'after' }, time: null, missed: true, filter: all(when('vi_status', 'in', ['wait', 'sure', 'came'])) }, title: say('Визит: {{row.vi_name}}, {{row.vi_at}}', 'Визит: {{row.vi_at}}'),
        steps: [
          task('bf_mark', closes ?? atDesk, say('отмечает, как прошёл визит: {{row.vi_name}}, {{row.vi_at}}', 'отмечает, как прошёл визит: {{row.vi_at}}'), workdays(1), [
            field('bf_said', 'Клиент пришёл?', 'list', { ...must, options: [choice('came', 'Пришёл', 'green'), choice('missed', 'Не пришёл', 'red'), choice('cancel', 'Отменил заранее', 'slate')] }),
            field('bf_paid', 'Оплата', 'list', { showWhen: came, requiredWhen: came, options: [choice('now', 'Оплатил сейчас', 'green'), choice('later', 'Оплатит позже', 'gold'), ...(close?.paid ?? []), choice('none', 'Без оплаты', 'slate')] }),
            field('bf_sum', 'Сумма', 'money', { default: close?.price ?? ref('row.vi_service.sv_price'), showWhen: priced, requiredWhen: priced }),
            field('bf_until', 'Оплатить до', 'date', { showWhen: later, requiredWhen: later }),
            ...(close?.form ?? []),
            ...(again ? [field('bf_next', 'Когда позвать снова', 'date', { showWhen: came, hint: 'В этот день придёт напоминание', ...(every ? { default: AFTER } : {}) })] : []),
          ], { late: 'lead' }),
          condition('bf_what', 'Клиент пришёл?',
            branch('bf_came', 'Пришёл', all(when('data.bf_said', 'eq', 'came')),
              record('bf_done', 'update', VISITS, 'source', { vi_status: val('came'), ...(sum ? { vi_sum: ref('data.bf_sum') } : {}), ...(close?.set ?? {}) }),
              condition('bf_known', 'Клиент указан?', branch('bf_has', 'Да', all(when('row.vi_client', 'filled')),
                record('bf_card', 'update', CLIENTS, 'ref:row.vi_client', { cl_last: ref('today'), ...(again ? { cl_next: ref('data.bf_next'), cl_why: ref('row.vi_service.sv_name') } : {}) })), branch('bf_no', 'Нет', null)),
              condition('bf_money', 'Как с оплатой?',
                branch('bf_now', 'Оплатил сейчас', all(when('data.bf_paid', 'eq', 'now')), record('bf_income', 'create', PAYMENTS, 'source', { pm_what: close?.what ?? forWhat, pm_client: ref('row.vi_client'), pm_sum: ref('data.bf_sum'), pm_status: val('paid'), pm_paid: ref('today') })),
                branch('bf_later', 'Оплатит позже', all(when('data.bf_paid', 'eq', 'later')), record('bf_debt', 'create', PAYMENTS, 'source', { pm_what: close?.what ?? forWhat, pm_client: ref('row.vi_client'), pm_sum: ref('data.bf_sum'), pm_until: ref('data.bf_until'), pm_status: val('wait') })),
                branch('bf_free', 'Остальное', null)),
              ...(close?.came ?? [])),
            branch('bf_missed', 'Не пришёл', all(when('data.bf_said', 'eq', 'missed')), record('bf_miss', 'update', VISITS, 'source', { vi_status: val('missed') }),
              ...(lost ? [condition('bf_lost', 'Есть кого позвать?', branch('bf_call', 'Да', all(when('row.vi_client', 'filled')), record('bf_soon', 'update', CLIENTS, 'ref:row.vi_client', { cl_next: { expr: 'плюсдней(сегодня(); 1)' }, cl_why: { expr: 'текст("Не пришёл: "; {row.vi_service.sv_name})' } })), branch('bf_nobody', 'Нет', null))] : []),
              ...(close?.missed ?? [])),
            branch('bf_cancel', 'Отменил заранее', null, record('bf_off', 'update', VISITS, 'source', freed))),
        ],
      }),
    },
    visit_missed: {
      name: 'Не пришёл: записать снова', about: 'Отметили «Не пришёл», и клиенту звонят в течение рабочего дня: записывают снова или договариваются, когда напомнить.', icon: 'rotate-ccw', kind: 'visits', words: 'неявка пропустил визит вернуть перезаписать',
      def: def({
        start: { kind: 'row', baseId: VISITS, on: 'change', filter: all(when('vi_status', 'eq', 'missed'), when('vi_client', 'filled')) }, title: say('Не пришёл: {{row.vi_name}}, {{row.vi_at}}', 'Не пришёл: {{row.vi_at}}'),
        steps: [
          task('bm_call', atDesk, say('узнаёт, что случилось, и предлагает новое время: {{row.vi_name}}, {{row.vi_at}}', 'узнаёт, что случилось, и предлагает новое время: {{row.vi_at}}'), workdays(1), [
            field('bm_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записали снова', 'green'), choice('later', 'Просил напомнить позже', 'gold'), choice('no', 'Больше не придёт', 'slate')] }),
            field('bm_day', 'Когда напомнить', 'date', { showWhen: all(when('bm_said', 'eq', 'later')), requiredWhen: all(when('bm_said', 'eq', 'later')) }),
          ]),
          condition('bm_what', 'Напомнить позже?',
            branch('bm_later', 'Да', all(when('data.bm_said', 'eq', 'later')), record('bm_next', 'update', CLIENTS, 'ref:row.vi_client', { cl_next: ref('data.bm_day'), cl_why: ref('row.vi_service.sv_name') })),
            branch('bm_done', 'Нет', null)),
        ],
      }),
    },
    visit_cancel: {
      name: 'Отмена освобождает время', about: 'Поставили «Отменил», и время сразу снова свободно: на него может записаться другой. Когда была запись, остаётся в карточке.', icon: 'circle-x', kind: 'visits', words: 'отменить запись освободить время перенос',
      def: def({
        start: { kind: 'row', baseId: VISITS, on: 'change', filter: all(when('vi_status', 'eq', 'cancel'), when('vi_at', 'filled')) }, title: say('Отмена: {{row.vi_name}}, {{row.vi_at}}', 'Отмена: {{row.vi_at}}'),
        steps: [...(master ? [notify('bx_tell', his, say('Запись отменили: {{row.vi_name}}, {{row.vi_at}}', 'Запись отменили: {{row.vi_at}}'))] : []), record('bx_free', 'update', VISITS, 'source', freed)],
      }),
    },
    visit_again: {
      name: 'Пора прийти снова', about: 'В день, который назвали в прошлый раз, клиента зовут снова: сообщением или звонком. Кто уже записался сам, того не тревожат.', icon: 'calendar', kind: 'visits', words: 'повторный визит осмотр обслуживание коррекция напомнить клиенту позвать',
      def: def({
        start: { kind: 'date', baseId: CLIENTS, field: 'cl_next', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('cl_next', 'filled'), when('cl_booked', 'eq', 0)) }, title: say('Пора прийти снова: {{row.cl_name}}', 'Пора прийти снова'),
        steps: invite('ba', atDesk, recall, say('зовёт на следующий визит: {{row.cl_name}}. {{row.cl_why}}', 'зовёт клиента на следующий визит'), 'Записали'),
      }),
    },
    visit_share: {
      name: 'Процент с визита', about: 'Клиент пришёл, сумма известна, и доля того, кто принял, сразу начислена. Один раз за визит: ни правка записи, ни оплата долга второй раз её не начислят.', icon: 'percent', kind: 'visits', words: 'зарплата мастеру врачу начисление комиссия доля сдельно выработка',
      def: def({
        start: { kind: 'row', baseId: VISITS, on: 'change', filter: all(when('vi_status', 'eq', 'came'), when('vi_master', 'filled'), when('vi_sum', 'gt', 0), when('vi_earned', 'empty')) }, title: 'Процент с визита: {{row.vi_at}}',
        steps: [condition('bs_has', 'У услуги указан процент?',
          branch('bs_yes', 'Да', all(when('row.vi_service.sv_share', 'gt', 0)),
            // Сначала отметка в записи, потом начисление: по ней видно, что доля уже посчитана.
            record('bs_mark', 'update', VISITS, 'source', { vi_earned: { expr: 'округлить({row.vi_sum} * {row.vi_service.sv_share} / 100; 2)' } }),
            { ...operation('bs_money', 'accrual', null, null, ref('row.vi_earned'), '{{row.vi_service}}, {{row.vi_at}}'), who: { kind: 'ref', ref: 'row.vi_master' } }),
          branch('bs_no', 'Нет', null, end('bs_end', 'У этой услуги процента нет', 'ok')))],
      }),
    },
  };
};
const fields: Record<string, FieldDef[]> = {
  clients: clients(...visitClient), price_list: services(service.open, service.share), payments: payments(), visits: rows(visitTime({ by: 'vi_master', roles: ['roles.master'] }), visit.sum, visit.earned),
};
export const visits = book('visits', () => visitRecipes({ sum: true }), fields, () => ({
  kinds: kinds('visits'), roles: roles('desk', 'master'),
  bases: { clients: clientBase(fields.clients), price_list: serviceBase(fields.price_list), payments: paymentBase(fields.payments), visits: visitBase(fields.visits) },
}));
