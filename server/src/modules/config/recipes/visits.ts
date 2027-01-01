// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Запись на время: от ссылки для клиента до «пора прийти снова». Подходит салону, врачу, автосервису и репетитору: меняются только роли и свои поля.
import type { FieldDef, ListOption } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Ref, Step } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { all, back, branch, choice, CLEAR, condition, end, field, money as operation, must, notify, record, ref, say as tellEnd, task, val, when, workdays } from '../../../seed/processes.ts';
import { client, clientBase, CLIENTS, clients, def, kinds, paymentBase, payments, roles, serviceBase, SERVICES, services, service, visit, visitBase, VISITS, visits as rows, visitTime } from '../templates/common.ts';
import { role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { HOW_PAID, restForm, taken } from './money.ts';
import { count, invite, notToday, seenBy, tell, unless, withClient } from './steps.ts';

export { seenBy };

/** Что клиенту нужно знать о себе, чтобы процессы записи работали: возьмите эти поля в свою базу clients(...visitClient). */
export const visitClient = [client.agree, client.last, client.next, client.why, client.booked];

export interface VisitOptions {
  /** Роль, которая звонит, записывает и отмечает приход. */
  desk?: string;
  /** Роль, которая узнаёт о новой записи, когда мастер один. Обычно та же, что и desk. */
  told?: string;
  /** Роль, которая решает, кому начислить процент, если тот, к кому записали, уже не работает. */
  boss?: string;
  /** Записывают к человеку из поля «К кому». false: мастер один, и выбирать не из кого. */
  master?: boolean;
  /** Не писать имён в названиях заявок и уведомлениях: врач, психолог, юрист. */
  quiet?: boolean;
  /** Одним телефоном пользуются несколько человек: дети, семья, питомцы. */
  family?: boolean;
  /** Спросить нового клиента, откуда он узнал: нужно поле client.from. */
  from?: boolean;
  /** Кому видны оплата и сумма в заявке «Визит закончен». Нет значения: всем, кому видна заявка. */
  cash?: string[];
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
    priceHint?: string;
    /** «За что» в оплате. Обычно это услуга, а у врача просто приём: об оплате напоминают вслух и в уведомлениях. */
    what?: Operand;
    /** Что сделать, как только клиент пришёл, до записи оплаты. */
    first?: Step[];
  };
}
/** Доля одного бизнеса в общих процессах записи. По ним fit.ts собирает один процесс на двоих, когда рядом уже стоит другой шаблон. */
export interface VisitPart {
  /** Роль, к которой здесь записывают: по ней видно, чей это визит. */
  who: string;
  /** Как назвать ветку с такими визитами: «К врачу». */
  whose: string;
  options: VisitOptions;
  /** Настройки, когда рядом другой бизнес, если они отличаются: у того, кто принимает один, появляется поле «К кому». */
  beside?: VisitOptions;
  /** Поля баз, на которых работают эти процессы. */
  bases: Record<string, FieldDef[]>;
}

const came = all(when('bf_said', 'eq', 'came'));
/** Услугу могли не выбрать, а «За что» в оплате обязательно. */
const forWhat: Operand = { expr: 'если(пусто({row.vi_service.sv_name}); "Визит"; {row.vi_service.sv_name})' };
/** Сегодня и ещё столько дней, сколько указано у услуги. Не указано: поле остаётся пустым. */
const AFTER: Operand = { expr: 'если(пусто({row.vi_service.sv_again}); ""; плюсдней(сегодня(); {row.vi_service.sv_again}))' };
/** День, который назвал человек. Сегодняшний и прошедший станут завтрашним: сегодня клиент и так был. Не назвал: поле остаётся пустым. */
const NEXT: Operand = { expr: 'если(пусто({data.bf_next}); ""; если(дней(сегодня(); {data.bf_next}) < 1; плюсдней(сегодня(); 1); {data.bf_next}))' };
/** Ответ на вопрос «Можно напомнить?». Прежнее «можно» пустой ответ не отменяет. */
const may = (p: string, row: Ref): Operand => ({ expr: `если({data.${p}_agree}; {data.${p}_agree}; {${row}.cl_agree})` });
/** Тот, кто принял, ещё работает: у уволенного ролей нет. */
const works = all(when('row.vi_master.@role', 'filled'));
/** Отмена отпускает время: иначе в календаре оно осталось бы занятым. */
const freed = { vi_status: val('cancel'), vi_was: ref('row.vi_at'), vi_at: CLEAR } as const;

export const visitRecipes = (o: VisitOptions = {}): Record<string, Recipe> => {
  const { desk = 'desk', told = desk, boss = 'owner', master = true, quiet = false, family = false, from = false, again = true, every = false, lost = false, sum = false, rule, ask, askDesk, closes, close, cash } = o;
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
  /** Откуда узнал и можно ли писать. Без этого система никого не позовёт сама: каждому придётся звонить. */
  const about = (p: string, more: Partial<FormField> = {}): FormField[] => [...(from ? [field(`${p}_from`, p === 'bk' ? 'Откуда вы о нас узнали' : 'Откуда узнал', 'list', { ...more, options: client.from.options })] : []), field(`${p}_agree`, p === 'bk' ? 'Можно напомнить мне, когда пора прийти снова' : 'Можно писать и напоминать', 'bool', more)];
  const person = (p: string) => ({ ...(from ? { cl_from: ref(`data.${p}_from`) } : {}), cl_agree: ref(`data.${p}_agree`) });
  const news = {
    bk: say('Новая запись: {{data.bk_service}}, {{data.bk_at}}', 'Новая запись: {{data.bk_at}}'), bd: say('Новая запись: {{data.bd_service}}, {{data.bd_at}}', 'Новая запись: {{data.bd_at}}'),
  };
  /** Строка в «Записях» и уведомление тому, к кому записали. */
  const card = (p: 'bk' | 'bd', name: Ref | { expr: string }) => (row: Ref, n: 1 | 2 | 3): Step[] => [
    // Клиент уже был, а разрешил писать только сейчас.
    ...(n === 1 ? [record(`${p}_keep`, 'update', CLIENTS, `step:${p}_find`, { cl_agree: may(p, `step.${p}_find`) })] : []),
    record(`${p}_card${n}`, 'create', VISITS, 'source', {
      vi_name: typeof name === 'string' ? ref(name) : name, vi_client: ref(row), vi_service: ref(`data.${p}_service`), ...(master ? { vi_master: ref(`data.${p}_master`) } : {}), vi_at: ref(`data.${p}_at`), vi_status: val('wait'), vi_note: ref(`data.${p}_note`),
      ...Object.fromEntries(Object.entries({ ...ask?.set, ...(p === 'bd' ? askDesk?.set : {}) }).map(([k, id]) => [k, ref(`data.${id.replace(/^bk_/, `${p}_`)}`)])),
    }),
    ...(o.booked?.({ p, n, card: `${p}_card${n}`, client: row }) ?? []),
    notify(`${p}_tell${n}`, master ? { kind: 'ref', ref: `step.${p}_card${n}.@owner`, otherwise: { kind: 'role', roleId: `roles.${desk}`, team: 'any' } } : role(told), news[p]),
  ];
  const priced = all(when('bf_said', 'eq', 'came'), when('bf_paid', 'in', ['now', 'part', 'later', ...(close?.priced ?? [])]));
  const fresh = { showWhen: all(when('bd_client', 'empty')) };
  const purse: Partial<FormField> = cash ? seenBy(...cash) : {};
  /** Время записи, с которым начали. Поменялось или его убрали: прежняя задача уже не об этом визите. */
  const sameTime = (p: string, name: string, ...steps: Step[]): Step[] => [count(`${p}_at`, 'На какое время', 'datetime', '{row.vi_at}'), unless(`${p}_same`, 'Время поменяли', all(when('vi_at', 'ne', { ref: `data.${p}_at` })), steps, { then: [end(`${p}_moved`, name, 'ok')] })];
  const off = (id: string): Step[] => (master ? [notify(id, his, say('Запись отменили: {{row.vi_name}}, {{row.vi_at}}', 'Запись отменили: {{row.vi_at}}'))] : []);
  /** Ошиблись, и клиент всё-таки был: поставили в карточке «Пришёл», и задача об оплате приходит снова. */
  const wrong = (id: string): Step => ({
    id, kind: 'wait', mode: 'change', title: 'Ждёт неделю: вдруг клиент всё-таки был', due: { n: 1, unit: 'day' }, until: null, within: { n: 7, unit: 'day' }, filter: all(when('vi_status', 'eq', 'came'), when('vi_closed', 'eq', false), when('vi_at', 'eq', { ref: 'data.bf_at' })),
    branches: [
      branch(`${id}_yes`, 'Дождались', null, ...(lost ? [condition(`${id}_lost`, 'Клиент указан?', branch(`${id}_lost_yes`, 'Да', all(when('row.vi_client', 'filled')), record(`${id}_calm`, 'update', CLIENTS, 'ref:row.vi_client', { cl_next: CLEAR, cl_why: CLEAR })), branch(`${id}_lost_no`, 'Нет', null))] : []), back(`${id}_back`, 'bf_same')),
      branch(`${id}_no`, 'Не дождались', null),
    ],
  });
  return {
    visit_link: {
      name: 'Запись по ссылке', about: 'Клиент сам выбирает услугу и свободное время. Двое на одно время не запишутся, а звонить и переписываться не нужно.', icon: 'calendar', kind: 'visits', words: 'онлайн запись клиент сам записывается записаться самостоятельно бронирование время календарь ссылка',
      def: def({
        start: { kind: 'link' }, title: say('Запись: {{data.bk_name}}, {{data.bk_at}}', 'Запись: {{data.bk_at}}'),
        form: [field('bk_name', 'Как вас зовут', 'text', must), field('bk_phone', 'Телефон', 'phone', must), field('bk_email', 'Почта', 'email', { hint: 'Пришлём напоминание' }), ...booking('bk', true), ...about('bk'), ...(rule ? [field('bk_rule', rule, 'bool', { ...must, onlyYes: true })] : [])],
        steps: [...withClient('bk', { name: 'data.bk_name', phone: 'data.bk_phone', email: 'data.bk_email', family, more: person('bk') }, card('bk', 'data.bk_name')), tellEnd('bk_end', 'Вы записаны. Ждём вас')],
      }),
    },
    visit_desk: {
      name: 'Записать клиента', about: 'Позвонили или пришли сами: имя, услуга, свободное время, и запись стоит в календаре. Постоянный клиент в базе не задвоится.', icon: 'calendar', kind: 'visits', words: 'звонок по телефону ресепшен администратор новая запись календарь',
      def: def({
        title: say('Запись: {{data.bd_service}}, {{data.bd_at}}', 'Запись: {{data.bd_at}}'),
        form: [
          field('bd_client', 'Клиент', 'link', { linkBaseId: CLIENTS, hint: 'Пришёл впервые? Оставьте пустым и впишите имя' }),
          field('bd_name', 'Как зовут', 'text', { ...fresh, requiredWhen: fresh.showWhen }), field('bd_phone', 'Телефон', 'phone', { ...fresh, hint: 'Один на семью? У каждого будет своя карточка. Нет телефона? Оставьте пустым, но напомнить будет некуда' }),
          ...booking('bd', false), ...about('bd', fresh),
        ],
        steps: [condition('bd_who', 'Клиент уже выбран?',
          branch('bd_chosen', 'Да', all(when('data.bd_client', 'filled')), ...card('bd', 'data.bd_client.cl_name')('data.bd_client', 3)),
          // Сотрудник искал человека в списке и не нашёл, значит это другой, даже если телефон тот же: мама записывает дочь.
          branch('bd_new', 'Нет', null, ...withClient('bd', { name: 'data.bd_name', phone: 'data.bd_phone', family: true, more: person('bd') }, card('bd', 'data.bd_name'))))],
      }),
    },
    visit_remind: {
      name: 'Напомнить о записи', about: 'Перед визитом, в рабочий день, клиент получает сообщение. Писать некуда? Тогда сотрудник получает задачу позвонить. Меньше пустых часов.', icon: 'bell', kind: 'visits', words: 'напоминание неявка подтвердить визит приём завтра позвонить',
      asks: { days: { name: 'За сколько рабочих дней напомнить', at: 'start.shift.n', min: 1, max: 14 } },
      def: def({
        // Сервер мог стоять выключенным: о прошедшей записи напоминать поздно.
        start: { kind: 'date', baseId: VISITS, field: 'vi_at', shift: { n: 1, unit: 'workday', dir: 'before' }, time: null, filter: all(when('vi_status', 'in', ['wait', 'sure']), when('vi_at', 'gt', { ref: 'now' })) }, title: say('Напомнить о записи: {{row.vi_name}}, {{row.vi_at}}', 'Напомнить о записи: {{row.vi_at}}'),
        steps: [
          tell('br_say', 'row.vi_client', o.remind?.text ?? 'Здравствуйте! Напоминаем о записи: {{row.vi_at}}. Если планы изменились, ответьте на это сообщение, и мы подберём другое время.',
            // Срок это сам визит: ночью и в выходной задача не просрочится, а ближайшие стоят в списке первыми.
            ...sameTime('br', 'Запись перенесли или отменили', task('br_call', atDesk, o.remind?.call ?? say('напоминает клиенту о записи: {{row.vi_name}}, {{row.vi_at}}', 'напоминает клиенту о записи: {{row.vi_at}}'), { ref: 'row.vi_at' }, [
              field('br_said', 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Придёт', 'green'), choice('no', 'Не придёт', 'red'), choice('none', 'Не дозвонились', 'gold')], hint: 'Просит другое время? Поставьте его в карточке записи: эта задача закроется сама, а о новом времени тоже напомнят' }),
            ])),
            condition('br_what', 'Что ответил клиент?',
              branch('br_yes', 'Придёт', all(when('data.br_said', 'eq', 'yes')), record('br_sure', 'update', VISITS, 'source', { vi_status: val('sure') })),
              branch('br_no', 'Не придёт', all(when('data.br_said', 'eq', 'no')), ...off('br_tell'), record('br_free', 'update', VISITS, 'source', freed)),
              branch('br_rest', 'Остальное', null))),
        ],
      }),
    },
    visit_close: {
      name: 'Визит закончен', about: 'Через час после начала спрашивает, пришёл ли клиент и заплатил ли он. Деньги и долги попадают в «Оплаты», а в карточке клиента видно, когда он был.', icon: 'clipboard-check', kind: 'visits', words: 'пришёл оплата визит приём прошёл отметить посещение касса',
      def: def({
        start: { kind: 'date', baseId: VISITS, field: 'vi_at', shift: { n: 1, unit: 'hour', dir: 'after' }, time: null, missed: true, filter: all(when('vi_status', 'in', ['wait', 'sure', 'came']), when('vi_closed', 'eq', false)) }, title: say('Визит: {{row.vi_name}}, {{row.vi_at}}', 'Визит: {{row.vi_at}}'),
        steps: [
          ...sameTime('bf', 'Запись перенесли или отменили', task('bf_mark', closes ?? atDesk, say('отмечает, как прошёл визит: {{row.vi_name}}, {{row.vi_at}}', 'отмечает, как прошёл визит: {{row.vi_at}}'), workdays(1), [
            field('bf_said', 'Клиент пришёл?', 'list', { ...must, options: [choice('came', 'Пришёл', 'green'), choice('missed', 'Не пришёл', 'red'), choice('cancel', 'Отменил заранее', 'slate')], hint: master ? 'Перенесли? Поставьте новое время в карточке записи, и эта задача закроется сама. Принял другой? Поменяйте там «К кому»' : 'Перенесли? Поставьте новое время в карточке записи, и эта задача закроется сама' }),
            field('bf_paid', 'Оплата', 'list', { ...purse, showWhen: came, requiredWhen: came, options: [...HOW_PAID, ...(close?.paid ?? []), choice('none', 'Без оплаты', 'slate')] }),
            field('bf_sum', 'Сумма', 'money', { ...purse, ...(close?.priceHint ? { hint: close.priceHint } : {}), default: close?.price ?? ref('row.vi_service.sv_price'), showWhen: priced, requiredWhen: priced }),
            ...restForm('bf', purse),
            ...(close?.form ?? []),
            ...(again ? [field('bf_next', 'Когда позвать снова', 'date', { showWhen: came, hint: 'В этот день придёт напоминание', ...(every ? { default: AFTER } : {}) })] : []),
          ], { late: 'lead' })),
          condition('bf_what', 'Клиент пришёл?',
            branch('bf_came', 'Пришёл', all(when('data.bf_said', 'eq', 'came')), ...(close?.first ?? []),
              record('bf_done', 'update', VISITS, 'source', { vi_status: val('came'), vi_closed: val(true), ...(sum ? { vi_sum: ref('data.bf_sum') } : {}), ...(close?.set ?? {}) }),
              condition('bf_known', 'Клиент указан?', branch('bf_has', 'Да', all(when('row.vi_client', 'filled')),
                record('bf_card', 'update', CLIENTS, 'ref:row.vi_client', { cl_last: ref('today'), ...(again ? { cl_next: NEXT, cl_why: ref('row.vi_service.sv_name') } : {}) })), branch('bf_no', 'Нет', null)),
              taken('bf', { what: close?.what ?? forWhat, client: 'row.vi_client' }),
              ...(close?.came ?? [])),
            branch('bf_missed', 'Не пришёл', all(when('data.bf_said', 'eq', 'missed')), record('bf_miss', 'update', VISITS, 'source', { vi_status: val('missed') }),
              ...(lost ? [condition('bf_lost', 'Есть кого позвать?', branch('bf_call', 'Да', all(when('row.vi_client', 'filled')), record('bf_soon', 'update', CLIENTS, 'ref:row.vi_client', { cl_next: { expr: 'плюсдней(сегодня(); 1)' }, cl_why: { expr: 'текст("Не пришёл: "; {row.vi_service.sv_name})' } })), branch('bf_nobody', 'Нет', null))] : []),
              ...(close?.missed ?? []), wrong('bf_wrong')),
            branch('bf_cancel', 'Отменил заранее', null, ...off('bf_tell'), record('bf_off', 'update', VISITS, 'source', freed))),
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
            branch('bm_later', 'Да', all(when('data.bm_said', 'eq', 'later')), record('bm_next', 'update', CLIENTS, 'ref:row.vi_client', { cl_next: notToday('data.bm_day'), cl_why: ref('row.vi_service.sv_name') })),
            branch('bm_done', 'Нет', null)),
        ],
      }),
    },
    visit_cancel: {
      name: 'Отмена освобождает время', about: 'Поставили «Отменил», и время сразу снова свободно: на него может записаться другой. Когда была запись, остаётся в карточке.', icon: 'circle-x', kind: 'visits', words: 'отменить запись освободить время перенос',
      def: def({
        start: { kind: 'row', baseId: VISITS, on: 'change', filter: all(when('vi_status', 'eq', 'cancel'), when('vi_at', 'filled')) }, title: say('Отмена: {{row.vi_name}}, {{row.vi_at}}', 'Отмена: {{row.vi_at}}'),
        steps: [...off('bx_tell'), record('bx_free', 'update', VISITS, 'source', freed)],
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
            condition('bs_works', 'Кто принимает, ещё работает?',
              branch('bs_here', 'Да', works, { ...operation('bs_money', 'accrual', null, null, ref('row.vi_earned'), '{{row.vi_service}}, {{row.vi_at}}'), who: { kind: 'ref', ref: 'row.vi_master' } }),
              // Мастера уволили, а запись осталась за ним: сам процесс не знает, кто принял вместо него.
              branch('bs_left', 'Нет', null,
                task('bs_ask', role(boss), 'решает, кому начислить за визит {{row.vi_at}}: {{row.vi_master}} больше не работает', workdays(2), [field('bs_to', 'Кто принял', 'user', { ...must, default: ref('row.vi_master'), hint: 'Начисление получит этот человек. Принял другой? Выберите его' })]),
                { ...operation('bs_other', 'accrual', null, null, ref('row.vi_earned'), '{{row.vi_service}}, {{row.vi_at}}'), who: { kind: 'ref', ref: 'data.bs_to' } }))),
          branch('bs_no', 'Нет', null, end('bs_end', 'У этой услуги процента нет', 'ok')))],
      }),
    },
  };
};
/** Чем названа оплата, когда у каждого бизнеса своё «За что». */
const FOR = field('bf_for', 'За что', 'text');
/**
 * Настройки на несколько бизнесов сразу: каждый получает свои вопросы, а свои шаги только после своих визитов. null: на всех один процесс не собрать.
 * Так бывает, когда визиты не различить (в двух шаблонах принимает врач) или запись требует своего: без клички питомца не записаться.
 */
export function besideVisits(parts: VisitPart[]): VisitOptions | null {
  if (parts.length === 1) return parts[0].options;
  const list = parts.map((p) => p.beside ?? p.options);
  if (list.some((o) => o.ask || o.booked) || new Set(parts.map((p) => p.who)).size < parts.length) return null;
  const some = (key: 'quiet' | 'family' | 'every' | 'lost' | 'sum' | 'from') => list.some((o) => o[key]);
  const closes = list.map((o) => o.close ?? {});
  /** Настройка, которая есть у одного. Разошлись: берётся общая. */
  const one = <T>(values: (T | undefined)[], other?: T): T | undefined => { const own = [...new Map(values.filter((v) => v !== undefined).map((v) => [JSON.stringify(v), v])).values()]; return own.length > 1 ? other : own[0]; };
  const his = (p: VisitPart) => all(when('row.vi_master.@role', 'has', `roles.${p.who}`));
  const apart = (id: string, key: 'came' | 'missed') => parts.flatMap((p, n) => (closes[n][key]?.length ? [condition(`${id}_${p.who}`, 'К кому была запись?', branch(`${id}_${p.who}_yes`, p.whose, his(p), ...closes[n][key]!), branch(`${id}_${p.who}_no`, 'К другим', null))] : []));
  const named = parts.filter((_, n) => closes[n].what);
  const call = (p: VisitPart) => (p.beside ?? p.options).close!.what as { value: string };
  const asks = list.flatMap((o) => (o.askDesk ? [o.askDesk] : []));
  return {
    // Звонит и отмечает приход тот, кто делает это у всех: помощник бывает только у того, кто принимал один.
    desk: list.find((o) => o.desk === undefined) ? undefined : list[0].desk,
    quiet: some('quiet'), family: some('family'), every: some('every'), lost: some('lost'), sum: some('sum'), from: some('from'), again: list.some((o) => o.again !== false),
    rule: list.find((o) => o.rule)?.rule, recall: one(list.map((o) => o.recall), 'Здравствуйте! Ждём вас снова. Ответьте на это сообщение, и мы подберём удобное время.'), remind: one(list.map((o) => o.remind)),
    ...(asks.length ? { askDesk: { form: asks.flatMap((a) => a.form), set: Object.assign({}, ...asks.map((a) => a.set)) } } : {}),
    close: {
      form: closes.flatMap((c) => c.form ?? []), paid: closes.flatMap((c) => c.paid ?? []), priced: closes.flatMap((c) => c.priced ?? []), set: Object.assign({}, ...closes.map((c) => c.set)), price: one(closes.map((c) => c.price)), priceHint: closes.find((c) => c.priceHint)?.priceHint,
      ...(named.length ? {
        what: ref('data.bf_for'),
        first: [condition('bf_whose', 'К кому была запись?', ...named.map((p) => branch(`bf_whose_${p.who}`, p.whose, his(p), { id: `bf_for_${p.who}`, kind: 'calc', field: FOR, expr: JSON.stringify(call(p).value) } as Step)), branch('bf_whose_rest', 'К другим', null, { id: 'bf_for_rest', kind: 'calc', field: FOR, expr: (forWhat as { expr: string }).expr }))],
      } : {}),
      came: apart('bf_then', 'came'), missed: apart('bf_lack', 'missed'),
    },
  };
}
const fields: Record<string, FieldDef[]> = {
  clients: clients(...visitClient), price_list: services(service.open, service.share), payments: payments(), visits: rows(visitTime({ by: 'vi_master', roles: ['roles.master'] }), visit.sum, visit.earned),
};
export const visits = book('visits', () => visitRecipes({ sum: true }), fields, () => ({
  kinds: kinds('visits'), roles: roles('desk', 'master', 'owner'),
  bases: { clients: clientBase(fields.clients), price_list: serviceBase(fields.price_list), payments: paymentBase(fields.payments), visits: visitBase(fields.visits) },
}));
