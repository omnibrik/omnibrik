// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Занятия в группе: расписание на две недели вперёд составляется само, мест не раздают больше, чем есть, а тот, кто ведёт, отмечает только отсутствующих.
// Подходит студии, школе, секции и мастерской с группами: меняются роли, кто как приходит и что сделать после занятия.
import type { Condition, FieldDef, Filter, ListOption } from '@crm/shared/fields';
import { by, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Executor, FormField, Operand, RecordStep, Ref, Step } from '@crm/shared/process';
import { all, back, branch, choice, CLEAR, condition, end, field, money as operation, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, client, def, kinds, paymentBase, PAYMENTS, payments, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { callMe, whoIs } from './pipeline.ts';
import { board, calendar, count, howMany, tell, withClient } from './steps.ts';

export const GROUPS = 'bases.groups';
export const LESSONS = 'bases.lessons';
export const SEATS = 'bases.attendance';

// ——— Базы ———

/** Ключи дней начинаются с цифры дня: по порядку недели. */
const DAYS = [choice('d1', 'Пн', 'blue'), choice('d2', 'Вт', 'blue'), choice('d3', 'Ср', 'blue'), choice('d4', 'Чт', 'blue'), choice('d5', 'Пт', 'blue'), choice('d6', 'Сб', 'violet'), choice('d7', 'Вс', 'violet')];
/** Группа это строка расписания: по каким дням, во сколько, сколько мест и кто ведёт. Свои поля дописывают сверху: groups(field('en_price', …)). */
export const groups = (...more: FieldDef[]): FieldDef[] => [
  field('grp_name', 'Группа', 'text', { ...must, hint: 'Например, Йога, утро или Английский, начальный' }), field('grp_coach', 'Кто ведёт', 'user', { owner: true }),
  field('grp_days', 'По каким дням', 'multi', { options: DAYS, hint: 'Пусто: раз в неделю, в тот же день' }),
  field('grp_next', 'Ближайшее занятие', 'datetime', { hint: 'Впишите день и время первого занятия, не в прошлом. Дальше расписание на две недели вперёд составляется само. Другое время по другим дням? Заведите вторую строку' }),
  field('grp_minutes', 'Минут', 'number', { initial: { value: 60 } }), field('grp_places', 'Мест', 'number', { hint: 'Пусто: сколько угодно' }), field('grp_where', 'Где', 'text', { hint: 'Зал, кабинет или адрес' }),
  ...more,
  field('grp_until', 'Занимаемся до', 'date', { hint: 'Пусто: без конца' }), field('grp_pay', 'Ведущему за занятие', 'money', { hint: 'Начислится само, когда занятие прошло. Считает раздел «Мотивация» или платите оклад? Оставьте пустым' }),
  field('grp_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Занимается', 'green'), choice('pause', 'Перерыв', 'gold'), choice('off', 'Закончилась', 'slate')] }),
];
export const groupBase = (list: FieldDef[] = groups(), about = 'Кто, когда и где занимается. По этим строкам само составляется расписание') => ({ ...base('Группы', 'users', about, list), views: board('grp_status') });

export const lessons = (...more: FieldDef[]): FieldDef[] => [
  field('lsn_title', 'Занятие', 'formula', { resultType: 'text', expr: 'текст({lsn_name}; ", "; когда({lsn_at}))' }), field('lsn_name', 'Название', 'text', must), field('lsn_group', 'Группа', 'link', { linkBaseId: GROUPS, hint: 'Пусто: разовое занятие' }),
  field('lsn_at', 'Начало', 'datetime', must), field('lsn_minutes', 'Минут', 'number'), field('lsn_coach', 'Кто ведёт', 'user', { owner: true, hint: 'Замена? Поменяйте здесь' }), field('lsn_where', 'Где', 'text'),
  field('lsn_places', 'Мест', 'number', { hint: 'Пусто: сколько угодно' }), field('lsn_busy', 'Записаны', 'rollup', { linkBaseId: SEATS, via: 'att_lesson', op: 'count', where: all(when('att_status', 'in', ['booked', 'came'])) }),
  field('lsn_free', 'Свободно мест', 'formula', { resultType: 'number', expr: 'если(пусто({lsn_places}); ""; макс({lsn_places} - {lsn_busy}; 0))' }),
  field('lsn_status', 'Статус', 'list', { initial: { value: 'plan' }, options: [choice('plan', 'По плану', 'blue'), choice('done', 'Прошло', 'green'), choice('cancel', 'Отменено', 'red')], hint: 'Поставили «Отменено», и система сообщит всем, кто записан' }),
  ...more,
];
export const lessonBase = (list: FieldDef[] = lessons(), about = 'Расписание: что, когда, кто ведёт и сколько мест свободно') => ({ ...base('Занятия', 'calendar', about, list), views: { ...calendar('lsn_at'), ...board('lsn_status') } });

export const TRIAL = choice('trial', 'Пробное', 'violet');
export const ONCE = choice('once', 'Разовое', 'blue');
/** Почему после пробного не остались. */
export const NOT_FIT: ListOption[] = [choice('price', 'Дорого', 'gold'), choice('time', 'Не подошло время', 'blue'), choice('like', 'Не понравилось', 'red'), choice('far', 'Далеко', 'teal'), choice('else', 'Выбрали других', 'violet'), choice('quiet', 'Не отвечают', 'slate')];
/** Кто записан и кто был. how: как приходят, stays: как называется «остался после пробного». */
export const seats = ({ how = [TRIAL, ONCE], stays = 'Остаётся' }: { how?: ListOption[]; stays?: string } = {}, ...more: FieldDef[]): FieldDef[] => [
  field('att_name', 'Кто', 'text', must), field('att_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('att_lesson', 'Занятие', 'link', { ...must, linkBaseId: LESSONS }), field('att_at', 'Когда', 'lookup', { via: 'att_lesson', of: 'lsn_at' }),
  field('att_kind', 'Как приходит', 'list', { options: how }),
  field('att_status', 'Статус', 'list', {
    initial: { value: 'booked' }, options: [choice('booked', 'Записан', 'gold'), choice('came', 'Был', 'green'), choice('missed', 'Не был', 'red'), choice('queue', 'Ждёт место', 'violet'), choice('cancel', 'Отменил', 'slate'), choice('off', 'Занятие отменили', 'slate')],
    hint: 'Предупредил, что не придёт? Поставьте «Отменил»: место освободится',
  }),
  field('att_care', 'Что важно знать', 'long', { personal: true, hint: 'Здоровье и пожелания. Видит тот, кто ведёт занятие' }), field('att_coach', 'Кто ведёт', 'user', { owner: true }), ...more,
  field('att_next', 'После пробного', 'list', { options: [choice('yes', stays, 'green'), choice('think', 'Думает', 'gold'), choice('no', 'Не подошло', 'red')] }), field('att_why', 'Почему нет', 'list', { options: NOT_FIT }), field('att_note', 'Комментарий', 'long'),
  field('att_ring', 'Сообщение не дошло', 'bool', { hint: 'Ставит процесс: таким людям звонят' }),
];
export const seatBase = (list: FieldDef[] = seats(), about = 'Кто на какое занятие записан и кто на нём был') => ({ ...base('Посещения', 'clipboard-check', about, list), views: board('att_status') });

/** Один отчёт в студии и в школе: сколько новичков осталось. */
export const trials = (forRoles: string[]) => ({
  name: 'Что после пробного', about: 'Сколько новичков остались, думают или отказались за 90 дней', roles: forRoles,
  config: report('base', SEATS, { view: 'shares', period: period('days90', 'att_at'), filter: only(is('att_kind', 'eq', 'trial'), is('att_next', 'filled')), groups: [by('att_next')], measures: [amount('n', 'Новичков')] }),
});

// ——— Процессы ———

/** Место занято: клиент, занятие и строка в «Посещениях» (step:<card>). */
export interface Seat {
  id: string;
  card: string;
  client: Ref;
  lesson: Ref;
  kind: Operand;
}
export interface ClassOptions {
  /** Роль, которая записывает и звонит. */
  desk?: string;
  /** Роль, которая отмечает, если у занятия не указано, кто ведёт. */
  coach?: string;
  /** Приходят дети: спрашивают имя ребёнка и того, кто приводит, а один телефон бывает на двоих. */
  family?: boolean;
  /** Как приходят: пробное, разовое, по абонементу. Один вариант: об этом не спрашивают. */
  how?: ListOption[];
  /** То же для своих, когда они записывают сами. */
  howDesk?: ListOption[];
  /** За эти варианты платят на месте: спросить сумму. */
  priced?: string[];
  /** Сколько мест у нового занятия. Обычно столько же, сколько у группы, а в школе только свободные. */
  places?: Ref;
  /** true: на занятие без мест тоже можно записаться, в лист ожидания. */
  queue?: boolean;
  /** Правило, с которым соглашаются в форме по ссылке. */
  rule?: string;
  /** Что сделать, когда место досталось: найти абонемент. */
  seated?: (seat: Seat) => Step[];
  /** Кто ходит всегда: добавить их в «Посещения» перед перекличкой и отменой. self: шаг, где найдено само занятие. */
  roster?: (self: string) => Step[];
  /** Свои поля в задаче после занятия, куда их записать, и что сделать с каждым, кто был (step.gdn_each) или не был. */
  mark?: { form?: FormField[]; set?: Record<string, Operand>; came?: Step[]; missed?: Step[] };
  /** Чего хотим после пробного и какой кнопкой это оформить. */
  stay?: { label: string; hint: string };
}

/** Строка, с которой началась заявка: по ней находят всё, что на неё ссылается. */
export const self = (id: string, baseId: string): Step => ({ id, kind: 'record', op: 'find', baseId, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] });
export const find = (id: string, baseId: string, filter: Filter): Step => ({ id, kind: 'record', op: 'find', baseId, target: 'filter', filter, set: [] });
export const every = (id: string, title: string, baseId: string, filter: Filter, ...steps: Step[]): Step => ({ id, kind: 'each', title, baseId, filter, order: 'old', limit: 2000, sum: null, branches: [branch(`${id}_one`, title, null, ...steps)] });
/** Поменять все подходящие строки сразу. */
export const change = (id: string, baseId: string, filter: Filter, set: Record<string, Operand | typeof CLEAR>, owner?: Executor): Step => ({ ...record(id, 'update', baseId, 'filter', set), filter, ...(owner ? { owner } : {}) }) as RecordStep;
const waitDay = (id: string, day: Ref): Step => ({ id, kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: day, filter: all() });

/**
 * Клиент для следующих шагов один и тот же, выбрали его из списка, нашли по телефону или завели сейчас: строка лежит в step.<id>_one.
 * В форме: whoIs(id) для своих или callMe(id) для человека по ссылке.
 */
export function guest(id: string, o: { chosen?: boolean; email?: boolean; family?: boolean } = {}): Step[] {
  const [name, phone] = [`data.${id}_name`, `data.${id}_phone`];
  const known: Condition[] = [when('cl_phone', 'eq', { ref: phone }), ...(o.family ? [when('cl_name', 'eq', { ref: name })] : [])];
  const add = withClient(id, { name, phone, ...(o.email ? { email: `data.${id}_email` } : {}), ...(o.family ? { family: true, more: { cl_parent: ref(`data.${id}_parent`) } } : {}) });
  return [
    ...(o.chosen ? [condition(`${id}_who`, 'Клиент уже выбран?', branch(`${id}_chosen`, 'Да', all(when(`data.${id}_client`, 'filled'))), branch(`${id}_new`, 'Нет', null, ...add))] : add),
    find(`${id}_one`, CLIENTS, o.chosen ? { match: 'any', items: [when('@no', 'eq', { ref: `data.${id}_client.@no` }), all(...known)] } : all(...known)),
  ];
}
const PARENT = { hint: 'Для ребёнка: с кем говорить по этому телефону' };
/** Форма для своих: клиент из базы или новый, у детей ещё и кто приводит. */
export const guestForm = (id: string, family = false): FormField[] => [...whoIs(id), ...(family ? [field(`${id}_parent`, 'Кто приводит', 'text', { ...PARENT, showWhen: all(when(`${id}_client`, 'empty')) })] : [])];

export const classRecipes = (o: ClassOptions = {}): Record<string, Recipe> => {
  const { desk = 'desk', coach = 'coach', family = false, how = [TRIAL, ONCE], howDesk = how, priced: pays = ['trial', 'once'], places = 'row.grp_places', queue = true, rule, seated, roster, mark = {}, stay = { label: 'Остаётся', hint: '' } } = o;
  const atDesk = role(desk);
  const priced = pays.filter((x) => howDesk.some((c) => c.id === x));
  /** Тот, кто ведёт это занятие. */
  const his: Executor = { kind: 'ref', ref: 'row.lsn_coach', otherwise: { kind: 'role', roleId: `roles.${coach}`, team: 'any' } };
  const plan = when('lsn_status', 'eq', 'plan');
  const room: Filter = { match: 'any', items: [when('lsn_places', 'empty'), when('lsn_free', 'gt', 0)] };
  /** Записи этого занятия: self это шаг, где оно найдено. */
  const here = (from: string, ...more: Condition[]): Filter => all(when('att_lesson', 'has', { ref: `step.${from}.rowId` }), ...more);
  const booked = when('att_status', 'eq', 'booked');
  const trial = when('att_kind', 'eq', 'trial');
  const kindOf = (id: string, list: ListOption[]): Operand => (list.length > 1 ? ref(`data.${id}_kind`) : val(list[0].id));
  const kindField = (id: string, name: string, list: ListOption[]): FormField[] => (list.length > 1 ? [field(`${id}_kind`, name, 'list', { ...must, options: list })] : []);

  /** Занять место. Сначала строка, потом счёт: двое, кто записался в одну секунду, последнее место не поделят. */
  const seat = ({ id, who, lesson, kind, care, say, then = [] }: { id: string; who: string; lesson: Ref; kind: Operand; care?: Ref; say: { news: string; known: string; wait: string }; then?: Step[] }): Step[] => {
    const client = `step.${who}_one.rowId`;
    const mine = when('att_lesson', 'has', { ref: lesson });
    return [
      find(`${id}_twice`, SEATS, all(mine, when('att_client', 'has', { ref: client }), when('att_status', 'in', ['booked', 'queue']))),
      condition(`${id}_already`, 'Уже записан на это занятие?', branch(`${id}_old`, 'Да', all(when(`step.${id}_twice.rowId`, 'filled')), end(`${id}_known`, say.known, 'ok')), branch(`${id}_fresh`, 'Нет', null)),
      {
        ...record(`${id}_card`, 'create', SEATS, 'source', { att_name: ref(`step.${who}_one.cl_name`), att_client: ref(client), att_lesson: ref(lesson), att_kind: kind, att_status: val('booked'), att_care: ref(care ?? `step.${who}_one.cl_health`) }),
        owner: { kind: 'ref', ref: `${lesson}.lsn_coach`, otherwise: { kind: 'role', roleId: `roles.${desk}`, team: 'any' } },
      } as Step,
      howMany(`${id}_n`, 'Сколько записано', SEATS, all(mine, when('att_status', 'in', ['booked', 'came']))),
      condition(`${id}_room`, 'Место есть?',
        branch(`${id}_full`, 'Нет', all(when(`${lesson}.lsn_places`, 'filled'), when(`data.${id}_n`, 'gt', { ref: `${lesson}.lsn_places` })),
          record(`${id}_queue`, 'update', SEATS, `step:${id}_card`, { att_status: val('queue') }), notify(`${id}_tell`, atDesk, say.news), end(`${id}_wait`, say.wait, 'ok')),
        branch(`${id}_fine`, 'Да', null, ...(seated?.({ id, card: `${id}_card`, client, lesson, kind }) ?? []), ...then)),
    ];
  };
  const YOU = { known: 'Место уже за вами: запись на это занятие есть', wait: 'Мест на это занятие уже нет. Мы записали вас в лист ожидания и свяжемся, если место освободится' };
  const THEY = { known: 'Этот человек уже записан на это занятие', wait: 'Мест уже нет. Человек стоит в листе ожидания' };
  const upcoming = (more: Condition[] = []) => ({ match: 'all', items: [plan, when('lsn_at', 'gt', { ref: 'now' }), when('lsn_at', 'soon', 14), ...more, ...(queue ? [] : [room])] }) as Filter;
  /** Кому не ушло сообщение, тем звонят: одна задача со списком, а не десять. */
  const reach = (id: string, text: string, call: string, who: Condition[]): Step[] => [
    change(`${id}_clean`, SEATS, here(`${id}_self`, booked), { att_ring: val(false) }),
    every(`${id}_each`, 'Написать каждому, кто записан', SEATS, here(`${id}_self`, booked), tell(`${id}_say`, `step.${id}_each.att_client`, text, record(`${id}_mark`, 'update', SEATS, `step:${id}_each`, { att_ring: val(true) }))),
    howMany(`${id}_ring`, 'Скольким позвонить', SEATS, here(`${id}_self`, booked, when('att_ring', 'eq', true), ...who)),
    condition(`${id}_need`, 'Есть кому звонить?', branch(`${id}_yes`, 'Да', all(when(`data.${id}_ring`, 'gt', 0)), task(`${id}_call`, atDesk, call, { n: 3, unit: 'hour', work: true })), branch(`${id}_no`, 'Нет', null)),
  ];

  return {
    class_week: {
      name: 'Расписание составляется само', about: 'Один раз назвали дни и время группы, и занятия на две недели вперёд уже стоят в календаре. Так каждую неделю, пока группа занимается.', icon: 'calendar', kind: 'visits', words: 'сетка занятий повторять каждую неделю тренировки уроки группы календарь автоматически',
      def: def({
        start: { kind: 'date', baseId: GROUPS, field: 'grp_next', shift: { n: 14, unit: 'day', dir: 'before' }, time: null, missed: true, filter: all(when('grp_status', 'eq', 'on')) }, title: 'Расписание: {{row.grp_name}}',
        steps: [
          self('gwk_self', GROUPS), count('gwk_at', 'Начало занятия', 'datetime', '{row.grp_next}'), count('gwk_far', 'Составляем до', 'date', 'adddays(today(); 14)'),
          // Дату в карточке группы могли вернуть назад: второго такого же занятия не будет.
          find('gwk_same', LESSONS, all(when('lsn_group', 'has', { ref: 'step.gwk_self.rowId' }), when('lsn_at', 'eq', { ref: 'data.gwk_at' }))),
          condition('gwk_new', 'Такое занятие уже есть?', branch('gwk_old', 'Да', all(when('step.gwk_same.rowId', 'filled'))), branch('gwk_add', 'Нет', null,
            record('gwk_card', 'create', LESSONS, 'source', { lsn_name: ref('row.grp_name'), lsn_group: ref('step.gwk_self.rowId'), lsn_at: ref('data.gwk_at'), lsn_minutes: ref('row.grp_minutes'), lsn_coach: ref('row.grp_coach'), lsn_where: ref('row.grp_where'), lsn_places: ref(places), lsn_status: val('plan') }))),
          count('gwk_day', 'День следующего занятия', 'date', 'nextday({data.gwk_at}; {row.grp_days})'), count('gwk_next', 'Следующее занятие', 'datetime', 'datetime({data.gwk_day}; {data.gwk_at})'),
          condition('gwk_what', 'Что дальше?',
            branch('gwk_over', 'Группа заканчивает', all(when('row.grp_until', 'filled'), when('data.gwk_day', 'gt', { ref: 'row.grp_until' })), record('gwk_stop', 'update', GROUPS, 'source', { grp_next: CLEAR })),
            branch('gwk_more', 'До занятия меньше двух недель', all(when('data.gwk_day', 'lte', { ref: 'data.gwk_far' })), { ...count('gwk_at', 'Начало занятия', 'datetime', '{data.gwk_next}'), id: 'gwk_step' }, back('gwk_loop', 'gwk_same')),
            branch('gwk_save', 'Ещё рано', null, record('gwk_set', 'update', GROUPS, 'source', { grp_next: ref('data.gwk_next') }))),
        ],
      }),
    },
    class_link: {
      name: 'Запись на занятие по ссылке', about: 'Человек сам видит расписание и свободные места и записывается. Не знает, что выбрать? Ему позвонят и подберут. Больше людей, чем мест, не запишется.', icon: 'calendar', kind: 'visits', words: 'пробное занятие записаться онлайн групповая тренировка урок свободные места расписание на сайт',
      asks: { reply: { name: 'Сколько рабочих часов на звонок', at: 'glk_call.due.n', min: 1, max: 80 } },
      def: def({
        start: { kind: 'link' }, title: 'Запись на занятие: {{data.glk_name}}',
        form: [
          field('glk_lesson', 'Занятие', 'link', { linkBaseId: LESSONS, where: upcoming(), outside: { show: ['lsn_free', 'lsn_where'] }, hint: 'Не знаете, что выбрать? Оставьте пустым: мы позвоним и подскажем' }), ...kindField('glk', 'Как вы придёте', how),
          ...callMe('glk').map((f) => (family && f.id === 'glk_name' ? { ...f, name: 'Имя и фамилия ученика' } : f)), ...(family ? [field('glk_parent', 'Кто приводит', 'text', PARENT)] : []),
          field('glk_note', family ? 'Возраст, уровень и что нам важно знать' : 'Что нам важно знать', 'long', { personal: true, ...(family ? {} : { hint: 'Например, больная спина или никогда не занимались' }) }), ...(rule ? [field('glk_rule', rule, 'bool', { ...must, onlyYes: true })] : []),
        ],
        steps: [
          ...guest('glk', { email: true, family }),
          condition('glk_has', 'Занятие выбрано?',
            branch('glk_yes', 'Да', all(when('data.glk_lesson', 'filled')), ...seat({
              id: 'gls', who: 'glk', lesson: 'data.glk_lesson', kind: kindOf('glk', how), care: 'data.glk_note', say: { ...YOU, news: 'Мест нет, человек ждёт: {{data.glk_lesson}}' },
              // О новичке ресепшен узнаёт сразу: его нужно встретить.
              then: [condition('gls_new', 'Это новичок?', branch('gls_new_yes', 'Да', all(when('step.gls_card.att_kind', 'eq', 'trial')), notify('gls_new_tell', atDesk, 'Новичок записался на пробное: {{data.glk_lesson}}')), branch('gls_new_no', 'Нет', null))],
            }), end('glk_end', 'Вы записаны. Ждём вас', 'ok')),
            branch('glk_no', 'Нет', null,
              task('glk_call', atDesk, 'помогает выбрать занятие: {{data.glk_name}}, {{data.glk_phone}}', { n: 1, unit: 'hour', work: true }, [
                field('glk_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записываем', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('later', 'Связаться позже', 'gold'), choice('no', 'Отказ', 'red')] }),
                field('glk_pick', 'На какое занятие', 'link', { linkBaseId: LESSONS, where: upcoming(), showWhen: all(when('glk_said', 'eq', 'yes')), requiredWhen: all(when('glk_said', 'eq', 'yes')) }),
                field('glk_day', 'Когда связаться', 'date', { showWhen: all(when('glk_said', 'eq', 'later')), requiredWhen: all(when('glk_said', 'eq', 'later')) }),
              ], { late: 'lead' }),
              condition('glk_what', 'Чем закончилось?',
                branch('glk_go', 'Записываем', all(when('data.glk_said', 'eq', 'yes')), ...seat({ id: 'glp', who: 'glk', lesson: 'data.glk_pick', kind: kindOf('glk', how), care: 'data.glk_note', say: { ...THEY, news: 'Мест нет, человек ждёт: {{data.glk_pick}}' } })),
                branch('glk_none', 'Не дозвонились', all(when('data.glk_said', 'eq', 'none')), { id: 'glk_rest', kind: 'wait', mode: 'time', due: workdays(1), until: null, filter: all() }, back('glk_retry', 'glk_call')),
                branch('glk_later', 'Связаться позже', all(when('data.glk_said', 'eq', 'later')), waitDay('glk_wait', 'data.glk_day'), back('glk_again', 'glk_call')),
                branch('glk_lost', 'Отказ', null, end('glk_off', 'Отказ'))))),
        ],
      }),
    },
    class_desk: {
      name: 'Записать на занятие', about: 'Позвонили или подошли: выбрали человека и занятие, и место за ним. Видно, сколько мест осталось, а лишнего система не запишет.', icon: 'calendar', kind: 'visits', words: 'записать в группу тренировка урок пробное разовое посещение ресепшен',
      def: def({
        title: 'Запись: {{data.gds_lesson}}',
        form: [
          ...guestForm('gds', family), field('gds_lesson', 'Занятие', 'link', { ...must, linkBaseId: LESSONS, where: { match: 'all', items: [plan, when('lsn_at', 'soon', 30), ...(queue ? [] : [room])] } }), ...kindField('gds', 'Как приходит', howDesk),
          ...(priced.length ? [
            field('gds_sum', 'Сколько платит', 'money', { hint: 'Пусто: бесплатно', ...(howDesk.length > 1 ? { showWhen: all(when('gds_kind', 'in', priced)) } : {}) }), field('gds_paid', 'Уже заплатил', 'bool', { showWhen: all(when('gds_sum', 'gt', 0)) }),
          ] : []),
        ],
        steps: [
          ...guest('gds', { chosen: true, family }), ...seat({ id: 'gdt', who: 'gds', lesson: 'data.gds_lesson', kind: kindOf('gds', howDesk), say: { ...THEY, news: 'Мест нет, человек ждёт: {{data.gds_lesson}}' } }),
          ...(priced.length ? [condition('gds_money', 'Нужно взять деньги?',
            branch('gds_now', 'Уже заплатил', all(when('data.gds_sum', 'gt', 0), when('data.gds_paid', 'eq', true)), record('gds_income', 'create', PAYMENTS, 'source', { pm_what: ref('data.gds_lesson.lsn_title'), pm_client: ref('step.gds_one.rowId'), pm_sum: ref('data.gds_sum'), pm_status: val('paid'), pm_paid: ref('today') })),
            branch('gds_then', 'Заплатит на занятии', all(when('data.gds_sum', 'gt', 0)), record('gds_debt', 'create', PAYMENTS, 'source', { pm_what: ref('data.gds_lesson.lsn_title'), pm_client: ref('step.gds_one.rowId'), pm_sum: ref('data.gds_sum'), pm_until: { expr: 'плюсдней({data.gds_lesson.lsn_at}; 0)' }, pm_status: val('wait') })),
            branch('gds_free', 'Нет', null))] : []),
        ],
      }),
    },
    class_remind: {
      name: 'Напомнить о занятии', about: 'Накануне каждый, кто записан, получает сообщение. До новичка оно не дошло? Ему позвонят: пробное чаще всего пропускают именно они.', icon: 'bell', kind: 'visits', words: 'напоминание завтра тренировка урок пробное неявка подтвердить',
      asks: { days: { name: 'За сколько дней напомнить', at: 'start.shift.n', min: 1, max: 14 } },
      def: def({
        start: { kind: 'date', baseId: LESSONS, field: 'lsn_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: null, filter: all(plan, when('lsn_busy', 'gt', 0), when('lsn_at', 'gt', { ref: 'now' })) }, title: 'Напомнить о занятии: {{row.lsn_title}}',
        steps: [
          self('grm_self', LESSONS), change('grm_his', SEATS, here('grm_self', booked), { att_coach: ref('row.lsn_coach') }),
          ...reach('grm', 'Здравствуйте! Ждём вас: {{row.lsn_title}}. {{row.lsn_where}}. Не получается прийти? Ответьте на это сообщение.', 'напоминает новичкам о занятии: {{row.lsn_title}}. Сообщение не дошло до {{data.grm_ring}}, они отмечены в базе «Посещения»', [trial]),
        ],
      }),
    },
    class_done: {
      name: 'Занятие прошло', about: 'Кто вёл, тот отмечает только отсутствующих: это минута. Остальным посещение засчитается само, а ведущему начислится плата за занятие.', icon: 'clipboard-check', kind: 'visits', words: 'журнал посещаемость перекличка отметить кто был списать занятие явка тренеру преподавателю оплата',
      def: def({
        start: { kind: 'date', baseId: LESSONS, field: 'lsn_at', shift: { n: 1, unit: 'hour', dir: 'after' }, time: null, missed: true, filter: all(plan) }, title: 'Занятие: {{row.lsn_title}}',
        steps: [
          self('gdn_self', LESSONS), ...(roster?.('gdn_self') ?? []), change('gdn_his', SEATS, here('gdn_self', booked), { att_coach: ref('row.lsn_coach') }),
          howMany('gdn_all', 'Сколько ждали', SEATS, here('gdn_self', booked)), howMany('gdn_new', 'Сколько новичков', SEATS, here('gdn_self', booked, trial)),
          condition('gdn_any', 'Кого-то ждали?', branch('gdn_none', 'Нет', all(when('data.gdn_all', 'eq', 0)), record('gdn_empty', 'update', LESSONS, 'source', { lsn_status: val('done') }), end('gdn_stop', 'На занятие никто не записан', 'ok')), branch('gdn_some', 'Да', null)),
          task('gdn_mark', his, 'отмечает, кого не было: {{row.lsn_title}}. Ждали: {{data.gdn_all}}', workdays(1), [
            field('gdn_absent', 'Кого не было', 'link', { linkBaseId: SEATS, where: here('gdn_self', booked), hint: 'Можно выбрать нескольких. Были все? Оставьте пустым' }),
            field('gdn_word', 'Что сказать новичку', 'long', { showWhen: all(when('gdn_new', 'gt', 0)), hint: 'Какой уровень и что посоветуете: это передадут ему после пробного' }), ...(mark.form ?? []),
          ], { late: 'lead' }),
          condition('gdn_said', 'О новичке написали?', branch('gdn_said_yes', 'Да', all(when('data.gdn_word', 'filled')), change('gdn_note', SEATS, here('gdn_self', booked, trial), { att_note: ref('data.gdn_word') })), branch('gdn_said_no', 'Нет', null)),
          every('gdn_each', 'Отметить каждого', SEATS, here('gdn_self', booked), condition('gdn_was', 'Был на занятии?',
            branch('gdn_missed', 'Нет', all(when('data.gdn_absent', 'has', { ref: 'step.gdn_each.rowId' })), record('gdn_miss', 'update', SEATS, 'step:gdn_each', { att_status: val('missed') }), ...(mark.missed ?? [])),
            branch('gdn_came', 'Да', null, record('gdn_ok', 'update', SEATS, 'step:gdn_each', { att_status: val('came') }),
              condition('gdn_known', 'Клиент указан?', branch('gdn_has', 'Да', all(when('step.gdn_each.att_client', 'filled')), record('gdn_last', 'update', CLIENTS, 'ref:step.gdn_each.att_client', { cl_last: ref('today') })), branch('gdn_no', 'Нет', null)), ...(mark.came ?? [])))),
          record('gdn_done', 'update', LESSONS, 'source', { lsn_status: val('done'), ...mark.set }),
          condition('gdn_pays', 'Платим за занятие?',
            branch('gdn_pay', 'Да', all(when('row.lsn_group.grp_pay', 'gt', 0), when('row.lsn_coach', 'filled')), { ...operation('gdn_money', 'accrual', null, null, ref('row.lsn_group.grp_pay'), '{{row.lsn_title}}'), who: { kind: 'ref', ref: 'row.lsn_coach' } }), branch('gdn_free', 'Нет', null)),
        ],
      }),
    },
    class_off: {
      name: 'Занятие отменили', about: 'Поставили «Отменено», и каждый, кто записан, узнаёт об этом. До кого сообщение не дошло, тому позвонят. Занятия с абонемента не спишутся.', icon: 'circle-x', kind: 'visits', words: 'тренер заболел преподаватель отмена урока обзвонить группу предупредить всех',
      def: def({
        start: { kind: 'row', baseId: LESSONS, on: 'change', filter: all(when('lsn_status', 'eq', 'cancel')) }, title: 'Отмена: {{row.lsn_title}}',
        steps: [
          self('gof_self', LESSONS),
          condition('gof_ahead', 'Занятие ещё впереди?',
            branch('gof_soon', 'Да', all(when('row.lsn_at', 'gt', { ref: 'now' })), ...(roster?.('gof_self') ?? []),
              ...reach('gof', 'Здравствуйте! Занятие отменяется: {{row.lsn_title}}. Извините, что так вышло. Ответьте на это сообщение, и мы подберём другое время.', 'звонит тем, кто не знает об отмене: {{row.lsn_title}}. Сообщение не дошло до {{data.gof_ring}}, они отмечены в базе «Посещения»', [])),
            branch('gof_past', 'Нет', null)),
          change('gof_all', SEATS, here('gof_self', when('att_status', 'in', ['booked', 'queue'])), { att_status: val('off') }),
        ],
      }),
    },
    class_free: {
      name: 'Освободилось место в группе', about: 'Кто-то отменил запись, и место не пропадает: его предлагают тем, кто ждёт. Ждать некому? Никого не потревожат.', icon: 'clock', kind: 'visits', words: 'лист ожидания очередь на занятие отменил свободное место тренировка',
      def: def({
        start: { kind: 'row', baseId: SEATS, on: 'change', filter: all(when('att_status', 'eq', 'cancel')) }, title: 'Освободилось место: {{row.att_lesson}}',
        steps: [
          howMany('gfr_n', 'Сколько ждут', SEATS, all(when('att_lesson', 'has', { ref: 'row.att_lesson' }), when('att_status', 'eq', 'queue'))),
          condition('gfr_need', 'Есть кому предложить?', branch('gfr_yes', 'Да', all(when('data.gfr_n', 'gt', 0), when('row.att_lesson.lsn_at', 'gt', { ref: 'now' }))), branch('gfr_no', 'Нет', null, end('gfr_quiet', 'Предлагать некому', 'ok'))),
          task('gfr_call', atDesk, 'предлагает освободившееся место: {{row.att_lesson}}. Ждут: {{data.gfr_n}}', { n: 2, unit: 'hour', work: true }, [field('gfr_who', 'Кто пойдёт', 'link', { linkBaseId: SEATS, where: all(when('att_lesson', 'has', { ref: 'row.att_lesson' }), when('att_status', 'eq', 'queue')), hint: 'Никому не подошло? Оставьте пустым' })], { late: 'lead' }),
          condition('gfr_what', 'Кто-то пойдёт?', branch('gfr_go', 'Да', all(when('data.gfr_who', 'filled')), record('gfr_set', 'update', SEATS, 'ref:data.gfr_who', { att_status: val('booked') })), branch('gfr_none', 'Нет', null)),
        ],
      }),
    },
    class_trial: {
      name: 'После пробного занятия', about: 'Новичок не уходит молча: в тот же день с ним говорят, понравилось ли, и предлагают остаться. Думает? Вернутся к разговору в названный день. Не пришёл на пробное? Тоже позвонят.', icon: 'star', kind: 'clients', words: 'пробный урок первое посещение предложить абонемент записать в группу новичок не пришёл',
      def: def({
        start: { kind: 'row', baseId: SEATS, on: 'change', filter: all(when('att_kind', 'eq', 'trial'), when('att_status', 'in', ['came', 'missed']), when('att_next', 'empty')) }, title: 'После пробного: {{row.att_name}}',
        steps: [
          task('gtr_call', atDesk, 'говорит с новичком после пробного: {{row.att_name}}, {{row.att_client.cl_phone}}. {{row.att_status}}. {{row.att_note}}', { n: 4, unit: 'hour', work: true }, [
            field('gtr_said', 'Что решил', 'list', { ...must, options: [choice('yes', stay.label, 'green'), choice('think', 'Думает', 'gold'), choice('no', 'Не подошло', 'red')], ...(stay.hint ? { hint: stay.hint } : {}) }),
            field('gtr_day', 'Когда вернуться к разговору', 'date', { showWhen: all(when('gtr_said', 'eq', 'think')), requiredWhen: all(when('gtr_said', 'eq', 'think')) }),
            field('gtr_why', 'Почему нет', 'list', { options: NOT_FIT, showWhen: all(when('gtr_said', 'eq', 'no')), requiredWhen: all(when('gtr_said', 'eq', 'no')) }),
          ], { late: 'lead' }),
          record('gtr_save', 'update', SEATS, 'source', { att_next: ref('data.gtr_said'), att_why: ref('data.gtr_why') }),
          condition('gtr_what', 'Думает?', branch('gtr_think', 'Да', all(when('data.gtr_said', 'eq', 'think')), waitDay('gtr_wait', 'data.gtr_day'), back('gtr_again', 'gtr_call')), branch('gtr_done', 'Нет', null)),
        ],
      }),
    },
  };
};

const fields: Record<string, FieldDef[]> = { clients: clients(client.health, client.last), groups: groups(), lessons: lessons(), attendance: seats(), payments: payments() };
export const classes = book('visits', () => classRecipes(), fields, () => ({
  kinds: kinds('visits', 'clients'), roles: roles('desk', 'coach'),
  bases: { clients: clientBase(fields.clients), groups: groupBase(), lessons: lessonBase(), attendance: seatBase(), payments: paymentBase(fields.payments) },
}));
