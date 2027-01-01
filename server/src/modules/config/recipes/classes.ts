// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Занятия в группе: расписание на две недели вперёд составляется само, мест не раздают больше, чем есть, а тот, кто ведёт, отмечает только отсутствующих.
// Подходит студии, школе, секции и мастерской с группами: меняются роли, кто как приходит и что сделать после занятия.
import { isObj } from '@crm/shared/config/doc';
import type { Condition, FieldDef, Filter, ListOption } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { by, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Executor, FormField, Operand, RecordStep, Ref, Step } from '@crm/shared/process';
import { trDeep } from '@crm/shared/translate';
import { all, any, back, branch, choice, CLEAR, condition, end, field, money as operation, must, notify, record, ref, say as tellEnd, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, client, def, kinds, paymentBase, PAYMENTS, payments, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { callMe, whoIs } from './pipeline.ts';
import { board, calendar, count, howMany, tell, unless, withClient } from './steps.ts';

export const GROUPS = 'bases.groups';
export const LESSONS = 'bases.lessons';
export const SEATS = 'bases.attendance';

// ——— Базы ———

/** Ключи дней начинаются с цифры дня: по порядку недели. */
const DAYS = [choice('d1', 'Пн', 'blue'), choice('d2', 'Вт', 'blue'), choice('d3', 'Ср', 'blue'), choice('d4', 'Чт', 'blue'), choice('d5', 'Пт', 'blue'), choice('d6', 'Сб', 'violet'), choice('d7', 'Вс', 'violet')];
/** Группа это строка расписания: по каким дням, во сколько, сколько мест и кто ведёт. Свои поля дописывают сверху: groups(field('en_price', …)). */
export const groups = (...more: FieldDef[]): FieldDef[] => [
  field('grp_name', 'Группа', 'text', { ...must, hint: 'Например, Йога, утро или Английский, начальный' }), field('grp_coach', 'Кто ведёт', 'user', { owner: true }),
  field('grp_days', 'По каким дням', 'multi', { options: DAYS, hint: 'Пусто: раз в неделю, в тот же день. Меняете дни? Впишите и ближайшее занятие' }),
  field('grp_next', 'Ближайшее занятие', 'datetime', { hint: 'Впишите день и время первого занятия, дальше расписание на две недели вперёд составится само. Меняете время? Впишите новое здесь: пустые занятия по прежнему расписанию уберутся. Другое время по другим дням? Заведите вторую строку' }),
  field('grp_minutes', 'Минут', 'number', { initial: { value: 60 } }), field('grp_places', 'Мест', 'number', { hint: 'Пусто: сколько угодно' }), field('grp_where', 'Где', 'text', { hint: 'Зал, кабинет или адрес' }),
  ...more,
  field('grp_until', 'Занимаемся до', 'date', { hint: 'Пусто: без конца' }), field('grp_pay', 'Ведущему за занятие', 'money', { hint: 'Начислится само, когда занятие прошло. Считает раздел «Мотивация» или платите оклад? Оставьте пустым' }),
  field('grp_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Занимается', 'green'), choice('pause', 'Перерыв', 'gold'), choice('off', 'Закончилась', 'slate')] }),
];
/** Цена одного посещения у группы и у занятия: по ней сам появляется счёт тому, кто пришёл на разовое. Нужны вместе. */
export const oncePrice = {
  group: field('grp_once', 'Разовое посещение, цена', 'money', { hint: 'Её видит тот, кто записывается по ссылке, и по ней появится строка в «Оплатах»' }), lesson: field('lsn_once', 'Разовое посещение, цена', 'money'),
};
/** Поле «Оплат»: за какое посещение платят. Отменили запись, и счёта уже не ждут. */
export const seatPay = field('att_pay', 'За посещение', 'link', { linkBaseId: SEATS, hint: 'Ставит процесс' });
export const groupBase = (list: FieldDef[] = groups(), about = 'Кто, когда и где занимается. По этим строкам само составляется расписание') => ({ ...base('Группы', 'users', about, list), views: board('grp_status') });

export const lessons = (...more: FieldDef[]): FieldDef[] => [
  field('lsn_title', 'Занятие', 'formula', { resultType: 'text', expr: 'текст({lsn_name}; ", "; когда({lsn_at}))' }), field('lsn_name', 'Название', 'text', must), field('lsn_group', 'Группа', 'link', { linkBaseId: GROUPS, hint: 'Пусто: разовое занятие' }),
  field('lsn_at', 'Начало', 'datetime', must), field('lsn_minutes', 'Минут', 'number'), field('lsn_coach', 'Кто ведёт', 'user', { owner: true, hint: 'Замена? Поменяйте здесь' }), field('lsn_where', 'Где', 'text'),
  field('lsn_places', 'Мест', 'number', { hint: 'Пусто: сколько угодно' }), field('lsn_busy', 'Записаны', 'rollup', { linkBaseId: SEATS, via: 'att_lesson', op: 'count', where: all(when('att_status', 'in', ['booked', 'came'])) }),
  field('lsn_free', 'Свободно мест', 'formula', { resultType: 'number', expr: 'если(пусто({lsn_places}); ""; макс({lsn_places} - {lsn_busy}; 0))' }),
  field('lsn_status', 'Статус', 'list', { initial: { value: 'plan' }, options: [choice('plan', 'По плану', 'blue'), choice('done', 'Прошло', 'green'), choice('cancel', 'Отменено', 'red'), choice('off', 'Снято с расписания', 'slate')], hint: 'Поставили «Отменено», и система сообщит всем, кто записан' }),
  field('lsn_told', 'Какое время знают люди', 'datetime', { hint: 'Ставит процесс. Поменяли начало, и он сообщит о новом времени всем, кто записан' }),
  ...more,
];
export const lessonBase = (list: FieldDef[] = lessons(), about = 'Расписание: что, когда, кто ведёт и сколько мест свободно') => ({ ...base('Занятия', 'calendar', about, list), views: { ...calendar('lsn_at', 'week'), ...board('lsn_status') } });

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
  field('att_sum', 'К оплате', 'money', { hint: 'За разовое или пробное. Ноль: бесплатно' }), field('att_ring', 'Сообщение не дошло', 'bool', { hint: 'Ставит процесс: таким людям звонят' }),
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
  /** Роль, которая решает, кому начислить плату, если тот, кто вёл, уже не работает. */
  boss?: string;
  /** О чём спросить нового человека: откуда узнал (нужно поле client.from) и можно ли ему писать (client.agree). */
  about?: About[];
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
type About = 'from' | 'agree';
const waitDay = (id: string, day: Ref): Step => ({ id, kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: day, filter: all() });

/**
 * Клиент для следующих шагов один и тот же, выбрали его из списка, нашли по телефону или завели сейчас: строка лежит в step.<id>_one.
 * В форме: whoIs(id) для своих или callMe(id) для человека по ссылке.
 */
export function guest(id: string, o: { chosen?: boolean; email?: boolean; family?: boolean; about?: About[] } = {}): Step[] {
  const [name, phone] = [`data.${id}_name`, `data.${id}_phone`];
  const more = { ...(o.family ? { cl_parent: ref(`data.${id}_parent`) } : {}), ...(o.about?.includes('from') ? { cl_from: ref(`data.${id}_heard`) } : {}), ...(o.about?.includes('agree') ? { cl_agree: ref(`data.${id}_agree`) } : {}) };
  // Сотрудник искал человека в списке и не нашёл, значит это другой, даже если телефон тот же.
  const add = withClient(id, { name, phone, ...(o.email ? { email: `data.${id}_email` } : {}), family: o.family || o.chosen, more });
  return [
    ...(o.chosen ? [condition(`${id}_who`, 'Клиент уже выбран?', branch(`${id}_chosen`, 'Да', all(when(`data.${id}_client`, 'filled'))), branch(`${id}_new`, 'Нет', null, ...add))] : add),
    find(`${id}_one`, CLIENTS, any(...(o.chosen ? [`data.${id}_client`] : []).concat(`step.${id}_find`, `step.${id}_client`).map((x) => when('@no', 'eq', { ref: `${x}.@no` })))),
  ];
}
const PARENT = { hint: 'Для ребёнка: с кем говорить по этому телефону' };
/** Откуда узнал и можно ли писать. mine: спрашивает сотрудник, а не сам человек по ссылке. */
const aboutForm = (id: string, list: About[] = [], mine?: Partial<FormField>): FormField[] => [
  ...(list.includes('from') ? [field(`${id}_heard`, mine ? 'Откуда узнал' : 'Откуда вы о нас узнали', 'list', { ...mine, options: client.from.options })] : []), ...(list.includes('agree') ? [field(`${id}_agree`, mine ? 'Можно писать и напоминать' : 'Можно писать мне и напоминать о занятиях', 'bool', mine)] : []),
];
/** Форма для своих: клиент из базы или новый, у детей ещё и кто приводит. Телефона может и не быть. */
export const guestForm = (id: string, family = false, about: About[] = []): FormField[] => {
  const fresh = { showWhen: all(when(`${id}_client`, 'empty')) };
  return [
    ...whoIs(id).filter((f) => f.id !== `${id}_email`).map(({ requiredWhen, ...f }) => (f.id === `${id}_phone` ? { ...f, hint: 'Один на семью? У каждого будет своя карточка. Нет телефона? Оставьте пустым' } : { ...f, ...(requiredWhen ? { requiredWhen } : {}) })),
    ...(family ? [field(`${id}_parent`, 'Кто приводит', 'text', { ...PARENT, ...fresh })] : []), ...aboutForm(id, about, fresh),
  ];
};

/** Здоровье из карточки и то, что человек написал сейчас: тот, кто ведёт занятие, видит и то и другое. */
const CARE: Operand = { expr: 'если(пусто({step.glk_one.cl_health}); {data.glk_note}; если(пусто({data.glk_note}) или {data.glk_note} = {step.glk_one.cl_health}; {step.glk_one.cl_health}; текст({step.glk_one.cl_health}; ". "; {data.glk_note})))' };
/** Тот же день по новому расписанию. Дни не названы: занятие раз в неделю, в день недели ближайшего. */
const WEEKLY = 'если(пусто({row.grp_days}); если(округлить(дней({row.grp_next}; {step.gwk_each.lsn_at}) / 7; 0) * 7 = дней({row.grp_next}; {step.gwk_each.lsn_at}); датавремя({step.gwk_each.lsn_at}; {row.grp_next}); ""); датавремя(ближайший(плюсдней({step.gwk_each.lsn_at}; -1); {row.grp_days}); {row.grp_next}))'; // без перевода: формула
/** Ближайший день группы, считая с сегодняшнего. */
const SOON = 'если(пусто({row.grp_days}); плюсдней({row.grp_next}; округлить(дней({row.grp_next}; сегодня()) / 7 + 0.49; 0) * 7); ближайший(плюсдней(сегодня(); -1); {row.grp_days}))'; // без перевода: формула
/** Тот же день недели и час, но уже прошедшие. */
const AGO = 'если(не пусто({row.grp_next}) и {row.grp_next} > {now}; датавремя(плюсдней({row.grp_next}; 0 - (округлить(дней(сегодня(); {row.grp_next}) / 7 + 0.49; 0) + 1) * 7); {row.grp_next}); {row.grp_next})'; // без перевода: формула
export const classRecipes = (o: ClassOptions = {}): Record<string, Recipe> => {
  const { desk = 'desk', coach = 'coach', boss = 'owner', about = [], family = false, how = [TRIAL, ONCE], howDesk = how, priced: pays = ['trial', 'once'], places = 'row.grp_places', queue = true, rule, seated, roster, mark = {}, stay = { label: 'Остаётся', hint: '' } } = o;
  const atDesk = role(desk);
  const priced = pays.filter((x) => howDesk.some((c) => c.id === x));
  /** Бывают разовые: у группы и у занятия есть их цена (oncePrice). */
  const single = how.some((c) => c.id === ONCE.id);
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

  /** Счёт за это посещение: сумма уже стоит в самой записи. Второго счёта не будет, сколько бы раз место ни занимали заново. */
  const due = (id: string, card: string, client: Ref, lesson: Ref, paid?: Ref): Step[] => {
    const owed = when(`step.${card}.att_sum`, 'gt', 0);
    const bill = (key: string, done: boolean): Step => record(`${id}_${key}`, 'create', PAYMENTS, 'source', {
      pm_what: ref(`${lesson}.lsn_title`), pm_client: ref(client), pm_sum: ref(`step.${card}.att_sum`), att_pay: ref(`step.${card}.rowId`), ...(done ? { pm_status: val('paid'), pm_paid: ref('today') } : { pm_until: { expr: `плюсдней({${lesson}.lsn_at}; 0)` }, pm_status: val('wait') }),
    });
    return priced.length ? [
      find(`${id}_billed`, PAYMENTS, all(when('att_pay', 'has', { ref: `step.${card}.rowId` }), when('pm_status', 'ne', 'cancel'))),
      condition(`${id}_money`, 'Нужно взять деньги?',
        branch(`${id}_money_no`, 'Нет', any(when(`step.${id}_billed.rowId`, 'filled'), when(`step.${card}.att_sum`, 'empty'), when(`step.${card}.att_sum`, 'lte', 0))),
        ...(paid ? [branch(`${id}_money_now`, 'Уже заплатил', all(owed, when(paid, 'eq', true)), bill('income', true))] : []), branch(`${id}_money_yes`, paid ? 'Заплатит на занятии' : 'Да', null, bill('bill', false))),
    ] : [];
  };
  /** Занять место. Сначала строка, потом счёт: двое, кто записался в одну секунду, последнее место не поделят. */
  const seat = ({ id, who, lesson, kind, care, sum, paid, say, outside, then = [] }: { id: string; who: string; lesson: Ref; kind: Operand; care?: Operand; sum?: Ref; paid?: Ref; say: { news: string; known: string; wait: string }; outside?: boolean; then?: Step[] }): Step[] => {
    const client = `step.${who}_one.rowId`;
    const mine = when('att_lesson', 'has', { ref: lesson });
    /** По ссылке человек прочтёт, чем всё закончилось. */
    const stop = (key: string, label: string): Step => (outside ? tellEnd(`${id}_${key}`, label) : end(`${id}_${key}`, label, 'ok'));
    return [
      find(`${id}_twice`, SEATS, all(mine, when('att_client', 'has', { ref: client }), when('att_status', 'in', ['booked', 'queue']))),
      condition(`${id}_already`, 'Уже записан на это занятие?', branch(`${id}_old`, 'Да', all(when(`step.${id}_twice.rowId`, 'filled')), stop('known', say.known)), branch(`${id}_fresh`, 'Нет', null)),
      {
        ...record(`${id}_card`, 'create', SEATS, 'source', { att_name: ref(`step.${who}_one.cl_name`), att_client: ref(client), att_lesson: ref(lesson), att_kind: kind, att_status: val('booked'), att_care: care ?? ref(`step.${who}_one.cl_health`), ...(sum ? { att_sum: ref(sum) } : {}) }),
        owner: { kind: 'ref', ref: `${lesson}.lsn_coach`, otherwise: { kind: 'role', roleId: `roles.${desk}`, team: 'any' } },
      } as Step,
      // С этой минуты о времени занятия кто-то знает: перенесут, и ему сообщат.
      record(`${id}_told`, 'update', LESSONS, `ref:${lesson}`, { lsn_told: ref(`${lesson}.lsn_at`) }),
      ...(single ? [condition(`${id}_once`, 'Разовое, а сумму не назвали?', branch(`${id}_once_yes`, 'Да', all(when(`step.${id}_card.att_kind`, 'eq', ONCE.id), when(`step.${id}_card.att_sum`, 'empty'), when(`${lesson}.lsn_once`, 'filled')), record(`${id}_price`, 'update', SEATS, `step:${id}_card`, { att_sum: ref(`${lesson}.lsn_once`) })), branch(`${id}_once_no`, 'Нет', null))] : []),
      howMany(`${id}_n`, 'Сколько записано', SEATS, all(mine, when('att_status', 'in', ['booked', 'came']))),
      condition(`${id}_room`, 'Место есть?',
        branch(`${id}_full`, 'Нет', all(when(`${lesson}.lsn_places`, 'filled'), when(`data.${id}_n`, 'gt', { ref: `${lesson}.lsn_places` })),
          record(`${id}_queue`, 'update', SEATS, `step:${id}_card`, { att_status: val('queue') }), notify(`${id}_tell`, atDesk, say.news),
          // Деньги уже взяли: их видно в «Оплатах», хотя место ещё не досталось.
          ...(paid ? [condition(`${id}_early`, 'Уже заплатил?', branch(`${id}_early_yes`, 'Да', all(when(paid, 'eq', true)), ...due(`${id}w`, `${id}_card`, client, lesson, paid)), branch(`${id}_early_no`, 'Нет', null))] : []), stop('wait', say.wait)),
        branch(`${id}_fine`, 'Да', null, ...(seated?.({ id, card: `${id}_card`, client, lesson, kind }) ?? []), ...due(id, `${id}_card`, client, lesson, paid), ...then)),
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

  /** Занятия этой группы с того дня, который вписали: новое расписание действует с него. Час могли поменять, поэтому считается весь день. */
  const old = (): Filter => all(when('lsn_group', 'has', { ref: 'step.gwk_self.rowId' }), plan, when('lsn_at', 'gte', { ref: 'data.gwk_from' }));
  const stopped = when('grp_status', 'in', ['pause', 'off']);
  const rest = (...more: Condition[]): Filter => all(when('lsn_group', 'has', { ref: 'step.grs_self.rowId' }), plan, when('lsn_at', 'gt', { ref: 'now' }), ...more);
  const some: Partial<FormField> = howDesk.length > 1 ? { showWhen: all(when('gds_kind', 'in', priced)) } : {};
  /** Людей, которые уже записаны, без человека не трогают. */
  const ask = (id: string, action: string): Step => task(id, atDesk, action, workdays(1), [
    field(`${id}_done`, 'Решено', 'bool', { ...must, onlyYes: true, hint: 'Отменяете? Поставьте занятию «Отменено»: каждый, кто записан, узнает об этом. Занятие всё-таки будет? Оставьте его как есть' }),
  ], { late: 'lead' });
  return {
    class_week: {
      name: 'Расписание составляется само', about: 'Один раз назвали дни и время группы, и занятия на две недели вперёд уже стоят в календаре. Так каждую неделю, пока группа занимается.', icon: 'calendar', kind: 'visits', words: 'сетка занятий повторять каждую неделю тренировки уроки группы календарь автоматически',
      def: def({
        start: { kind: 'date', baseId: GROUPS, field: 'grp_next', shift: { n: 14, unit: 'day', dir: 'before' }, time: null, missed: true, filter: all(when('grp_status', 'eq', 'on')) }, title: 'Расписание: {{row.grp_name}}',
        steps: [
          self('gwk_self', GROUPS), count('gwk_at', 'Начало занятия', 'datetime', '{row.grp_next}'), count('gwk_far', 'Составляем до', 'date', 'adddays(today(); 14)'), count('gwk_from', 'Первый день', 'date', 'adddays({row.grp_next}; 0)'),
          condition('gwk_live', 'Группа ещё занимается?', branch('gwk_ended', 'Нет', all(when('row.grp_until', 'filled'), when('data.gwk_from', 'gt', { ref: 'row.grp_until' })), record('gwk_clear', 'update', GROUPS, 'source', { grp_next: CLEAR }), end('gwk_end', 'Группа закончила занятия', 'ok')), branch('gwk_lives', 'Да', null)),
          // Ближайшее занятие вписали раньше, чем уже стоит в календаре: расписание поменяли. Лишнее снимается, а там, где люди уже записаны, решает человек.
          howMany('gwk_old', 'Занятий стояло раньше', LESSONS, old()),
          condition('gwk_moved', 'Расписание поменяли?', branch('gwk_moved_yes', 'Да', all(when('data.gwk_old', 'gt', 0)),
            { ...every('gwk_each', 'Сверить прежние занятия', LESSONS, old(),
              count('gwk_fit', 'Когда оно стоит по новому расписанию', 'datetime', WEEKLY), count('gwk_odd', 'Остались люди', 'number', '0'),
              condition('gwk_keep', 'Занятие подходит?', branch('gwk_keep_yes', 'Да', any(when('step.gwk_each.lsn_at', 'eq', { ref: 'data.gwk_fit' }), when('step.gwk_each.lsn_at', 'eq', { ref: 'row.grp_next' }))),
                branch('gwk_keep_ask', 'Нет, но люди записаны', all(when('step.gwk_each.lsn_busy', 'gt', 0)), { ...count('gwk_odd', 'Остались люди', 'number', '1'), id: 'gwk_odd_one' }),
                branch('gwk_keep_no', 'Нет', null, record('gwk_drop', 'update', LESSONS, 'step:gwk_each', { lsn_status: val('off') })))), sum: 'data.gwk_odd' } as Step), branch('gwk_moved_no', 'Нет', null)),
          // Второго такого же занятия не будет.
          find('gwk_same', LESSONS, all(when('lsn_group', 'has', { ref: 'step.gwk_self.rowId' }), when('lsn_at', 'eq', { ref: 'data.gwk_at' }), when('lsn_status', 'ne', 'off'))),
          condition('gwk_new', 'Такое занятие уже есть?', branch('gwk_old', 'Да', all(when('step.gwk_same.rowId', 'filled'))), branch('gwk_add', 'Нет', null,
            record('gwk_card', 'create', LESSONS, 'source', { lsn_name: ref('row.grp_name'), lsn_group: ref('step.gwk_self.rowId'), lsn_at: ref('data.gwk_at'), lsn_minutes: ref('row.grp_minutes'), lsn_coach: ref('row.grp_coach'), lsn_where: ref('row.grp_where'), lsn_places: ref(places), lsn_status: val('plan'), ...(single ? { lsn_once: ref('row.grp_once') } : {}), ...(roster ? { lsn_told: ref('data.gwk_at') } : {}) }))),
          count('gwk_day', 'День следующего занятия', 'date', 'nextday({data.gwk_at}; {row.grp_days})'), count('gwk_next', 'Следующее занятие', 'datetime', 'datetime({data.gwk_day}; {data.gwk_at})'),
          condition('gwk_what', 'Что дальше?',
            branch('gwk_over', 'Группа заканчивает', all(when('row.grp_until', 'filled'), when('data.gwk_day', 'gt', { ref: 'row.grp_until' })), record('gwk_stop', 'update', GROUPS, 'source', { grp_next: CLEAR })),
            branch('gwk_more', 'До занятия меньше двух недель', all(when('data.gwk_day', 'lte', { ref: 'data.gwk_far' })), { ...count('gwk_at', 'Начало занятия', 'datetime', '{data.gwk_next}'), id: 'gwk_step' }, back('gwk_loop', 'gwk_same')),
            branch('gwk_save', 'Ещё рано', null, record('gwk_set', 'update', GROUPS, 'source', { grp_next: ref('data.gwk_next') }))),
          condition('gwk_left', 'На прежние занятия кто-то записан?', branch('gwk_left_yes', 'Да', all(when('step.gwk_each.@sum', 'gt', 0)), ask('gwk_ask', 'решает, что делать с занятиями по прежнему расписанию: {{row.grp_name}}. На них уже записаны люди')), branch('gwk_left_no', 'Нет', null)),
        ],
      }),
    },
    class_rest: {
      name: 'Перерыв в группе', about: 'Поставили группе «Перерыв» или «Закончилась», и пустые занятия уходят из календаря. Вернули «Занимается», и расписание составляется снова с ближайшего дня.', icon: 'clock', kind: 'visits', words: 'каникулы пауза закрыть группу остановить занятия прошедшая дата',
      def: def({
        start: { kind: 'row', baseId: GROUPS, on: 'change', filter: { match: 'any', items: [all(stopped, when('grp_next', 'gt', { ref: 'now' })), all(stopped, when('grp_next', 'empty')), all(when('grp_status', 'eq', 'on'), when('grp_next', 'lt', { ref: 'now' }))] } }, title: 'Расписание группы: {{row.grp_name}}',
        steps: [
          self('grs_self', GROUPS),
          condition('grs_what', 'Что с группой?',
            // Вписали прошедший день или вернулись с перерыва: берём ближайший подходящий. Дальше расписание составит свой процесс.
            branch('grs_go', 'Занимается', all(when('row.grp_status', 'eq', 'on')),
              count('grs_day', 'Ближайший день', 'date', SOON), count('grs_at', 'Ближайшее занятие', 'datetime', 'datetime({data.grs_day}; {row.grp_next})'),
              condition('grs_late', 'Сегодня уже поздно?', branch('grs_late_yes', 'Да', all(when('data.grs_at', 'lte', { ref: 'now' })), { ...count('grs_at', 'Ближайшее занятие', 'datetime', 'datetime(nextday({data.grs_day}; {row.grp_days}); {row.grp_next})'), id: 'grs_at_next' }), branch('grs_late_no', 'Нет', null)),
              record('grs_set', 'update', GROUPS, 'source', { grp_next: ref('data.grs_at') })),
            branch('grs_stop', 'Не занимается', null,
              change('grs_off', LESSONS, rest(when('lsn_busy', 'eq', 0)), { lsn_status: val('off') }),
              // Время остаётся, а день уходит в прошлое: когда группа вернётся, ближайшее занятие найдётся само.
              record('grs_back', 'update', GROUPS, 'source', { grp_next: { expr: AGO } }),
              howMany('grs_n', 'На скольких есть люди', LESSONS, rest()),
              condition('grs_left', 'На занятия кто-то записан?', branch('grs_left_yes', 'Да', all(when('data.grs_n', 'gt', 0)), ask('grs_ask', 'решает, что делать с занятиями группы, которая не занимается: {{row.grp_name}}. На них уже записаны люди: {{data.grs_n}}')), branch('grs_left_no', 'Нет', null)))),
        ],
      }),
    },
    class_moved: {
      name: 'Занятие перенесли', about: 'Поменяли день или час занятия, и каждый, кто записан, узнаёт новое время. До кого сообщение не дошло, тому позвонят.', icon: 'calendar', kind: 'visits', words: 'перенос занятия другое время поменяли час предупредить группу',
      def: def({
        start: { kind: 'row', baseId: LESSONS, on: 'change', filter: all(plan, when('lsn_told', 'filled'), when('lsn_at', 'ne', { ref: 'row.lsn_told' }), when('lsn_at', 'gt', { ref: 'now' })) }, title: 'Перенос: {{row.lsn_title}}',
        steps: [
          self('gmv_self', LESSONS), record('gmv_told', 'update', LESSONS, 'source', { lsn_told: ref('row.lsn_at') }), ...(roster?.('gmv_self') ?? []),
          ...reach('gmv', 'Здравствуйте! Занятие перенесли на другое время: {{row.lsn_title}}. {{row.lsn_where}}. Не подходит? Ответьте на это сообщение.', 'звонит тем, кто не знает о новом времени: {{row.lsn_title}}. Сообщение не дошло до {{data.gmv_ring}}, они отмечены в базе «Посещения»', []),
        ],
      }),
    },
    class_link: {
      name: 'Запись на занятие по ссылке', about: 'Человек сам видит расписание и свободные места и записывается. Не знает, что выбрать? Ему позвонят и подберут. Больше людей, чем мест, не запишется.', icon: 'calendar', kind: 'visits', words: 'пробное занятие записаться онлайн групповая тренировка урок свободные места расписание на сайт',
      asks: { reply: { name: 'Сколько рабочих часов на звонок', at: 'glk_call.due.n', min: 1, max: 80 } },
      def: def({
        start: { kind: 'link' }, title: 'Запись на занятие: {{data.glk_name}}',
        form: [
          field('glk_lesson', 'Занятие', 'link', { linkBaseId: LESSONS, where: upcoming(), outside: { show: ['lsn_free', 'lsn_where', ...(single ? ['lsn_once'] : [])] }, hint: queue ? 'Мест ноль? Запишем в лист ожидания и позвоним, если место освободится. Не знаете, что выбрать? Оставьте пустым: мы подскажем' : 'Не знаете, что выбрать? Оставьте пустым: мы позвоним и подскажем' }), ...kindField('glk', 'Как вы придёте', how),
          ...callMe('glk').map((f) => (family && f.id === 'glk_name' ? { ...f, name: 'Имя и фамилия ученика' } : f)), ...(family ? [field('glk_parent', 'Кто приводит', 'text', PARENT)] : []),
          field('glk_note', family ? 'Возраст, уровень и что нам важно знать' : 'Что нам важно знать', 'long', { personal: true, ...(family ? {} : { hint: 'Например, больная спина или никогда не занимались' }) }), ...aboutForm('glk', about), ...(rule ? [field('glk_rule', rule, 'bool', { ...must, onlyYes: true })] : []),
        ],
        steps: [
          ...guest('glk', { email: true, family, about }),
          // Человек уже был у нас: карточка узнаёт новое, а прежнее не теряет.
          ...(family && !about.includes('agree') ? [] : [record('glk_keep', 'update', CLIENTS, 'step:glk_one', { ...(about.includes('agree') ? { cl_agree: { expr: 'если({data.glk_agree}; {data.glk_agree}; {step.glk_one.cl_agree})' } } : {}), ...(family ? {} : { cl_health: { expr: 'если(пусто({step.glk_one.cl_health}); {data.glk_note}; {step.glk_one.cl_health})' } }) })]),
          condition('glk_has', 'Занятие выбрано?',
            branch('glk_yes', 'Да', all(when('data.glk_lesson', 'filled')), ...seat({
              id: 'gls', who: 'glk', lesson: 'data.glk_lesson', kind: kindOf('glk', how), care: CARE, outside: true, say: { ...YOU, news: 'Мест нет, человек ждёт: {{data.glk_lesson}}' },
              // О новичке ресепшен узнаёт сразу: его нужно встретить.
              then: [condition('gls_new', 'Это новичок?', branch('gls_new_yes', 'Да', all(when('step.gls_card.att_kind', 'eq', 'trial')), notify('gls_new_tell', atDesk, 'Новичок записался на пробное: {{data.glk_lesson}}')), branch('gls_new_no', 'Нет', null))],
            }), tellEnd('glk_end', 'Вы записаны. Ждём вас')),
            branch('glk_no', 'Нет', null,
              task('glk_call', atDesk, 'помогает выбрать занятие: {{data.glk_name}}, {{data.glk_phone}}', { n: 1, unit: 'hour', work: true }, [
                field('glk_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записываем', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('later', 'Связаться позже', 'gold'), choice('no', 'Отказ', 'red')] }),
                field('glk_pick', 'На какое занятие', 'link', { linkBaseId: LESSONS, where: upcoming(), showWhen: all(when('glk_said', 'eq', 'yes')), requiredWhen: all(when('glk_said', 'eq', 'yes')) }),
                field('glk_day', 'Когда связаться', 'date', { showWhen: all(when('glk_said', 'eq', 'later')), requiredWhen: all(when('glk_said', 'eq', 'later')) }),
              ], { late: 'lead' }),
              condition('glk_what', 'Чем закончилось?',
                branch('glk_go', 'Записываем', all(when('data.glk_said', 'eq', 'yes')), ...seat({ id: 'glp', who: 'glk', lesson: 'data.glk_pick', kind: kindOf('glk', how), care: CARE, say: { ...THEY, news: 'Мест нет, человек ждёт: {{data.glk_pick}}' } })),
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
          ...guestForm('gds', family, about), field('gds_lesson', 'Занятие', 'link', { ...must, linkBaseId: LESSONS, where: { match: 'all', items: [plan, when('lsn_at', 'soon', 30), ...(queue ? [] : [room])] } }), ...kindField('gds', 'Как приходит', howDesk),
          ...(priced.length ? [
            field('gds_sum', 'Сколько платит', 'money', { hint: single ? 'Пусто: пробное бесплатно, а разовое по цене группы. Ноль: бесплатно' : 'Пусто: бесплатно', ...some }), field('gds_paid', 'Уже заплатил', 'bool', some),
          ] : []),
        ],
        steps: [
          ...guest('gds', { chosen: true, family, about }), ...seat({ id: 'gdt', who: 'gds', lesson: 'data.gds_lesson', kind: kindOf('gds', howDesk), ...(priced.length ? { sum: 'data.gds_sum', paid: 'data.gds_paid' } : {}), say: { ...THEY, news: 'Мест нет, человек ждёт: {{data.gds_lesson}}' } }),
        ],
      }),
    },
    class_remind: {
      name: 'Напомнить о занятии', about: 'Перед занятием каждый, кто записан, получает сообщение. До новичка оно не дошло? Ему позвонят: пробное чаще всего пропускают именно они.', icon: 'bell', kind: 'visits', words: 'напоминание завтра тренировка урок пробное неявка подтвердить',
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
          count('gdn_at', 'Когда было занятие', 'datetime', '{row.lsn_at}'),
          // Занятие перенесли или отменили уже после начала: отмечать по нему нечего.
          unless('gdn_same', 'Перенесли или отменили', any(when('lsn_at', 'ne', { ref: 'data.gdn_at' }), when('lsn_status', 'ne', 'plan')), [task('gdn_mark', his, 'отмечает, кого не было: {{row.lsn_title}}. Ждали: {{data.gdn_all}}', workdays(1), [
            field('gdn_absent', 'Кого не было', 'link', { linkBaseId: SEATS, where: here('gdn_self', booked), hint: 'Можно выбрать нескольких. Были все? Оставьте пустым' }),
            field('gdn_word', 'Что сказать новичку', 'long', { showWhen: all(when('gdn_new', 'gt', 0)), hint: 'Какой уровень и что посоветуете: это передадут ему после пробного' }), ...(mark.form ?? []),
          ], { late: 'lead' })], { then: [end('gdn_moved', 'Занятие перенесли или отменили', 'ok')] }),
          condition('gdn_said', 'О новичке написали?', branch('gdn_said_yes', 'Да', all(when('data.gdn_word', 'filled')), change('gdn_note', SEATS, here('gdn_self', booked, trial), { att_note: ref('data.gdn_word') })), branch('gdn_said_no', 'Нет', null)),
          every('gdn_each', 'Отметить каждого', SEATS, here('gdn_self', booked), condition('gdn_was', 'Был на занятии?',
            branch('gdn_missed', 'Нет', all(when('data.gdn_absent', 'has', { ref: 'step.gdn_each.rowId' })), record('gdn_miss', 'update', SEATS, 'step:gdn_each', { att_status: val('missed') }), ...(mark.missed ?? [])),
            branch('gdn_came', 'Да', null, record('gdn_ok', 'update', SEATS, 'step:gdn_each', { att_status: val('came') }),
              condition('gdn_known', 'Клиент указан?', branch('gdn_has', 'Да', all(when('step.gdn_each.att_client', 'filled')), record('gdn_last', 'update', CLIENTS, 'ref:step.gdn_each.att_client', { cl_last: ref('today') })), branch('gdn_no', 'Нет', null)), ...(mark.came ?? [])))),
          record('gdn_done', 'update', LESSONS, 'source', { lsn_status: val('done'), ...mark.set }),
          condition('gdn_pays', 'Платим за занятие?',
            branch('gdn_pay', 'Да', all(when('row.lsn_group.grp_pay', 'gt', 0), when('row.lsn_coach', 'filled')), condition('gdn_works', 'Кто ведёт, ещё работает?',
              branch('gdn_here', 'Да', all(when('row.lsn_coach.@role', 'filled')), { ...operation('gdn_money', 'accrual', null, null, ref('row.lsn_group.grp_pay'), '{{row.lsn_title}}'), who: { kind: 'ref', ref: 'row.lsn_coach' } }),
              branch('gdn_left', 'Нет', null,
                task('gdn_ask', role(boss), 'решает, кому начислить за занятие: {{row.lsn_title}}. {{row.lsn_coach}} больше не работает', workdays(2), [field('gdn_to', 'Кто провёл занятие', 'user', { ...must, default: ref('row.lsn_coach'), hint: 'Начисление получит этот человек. Провёл другой? Выберите его' })]),
                { ...operation('gdn_other', 'accrual', null, null, ref('row.lsn_group.grp_pay'), '{{row.lsn_title}}'), who: { kind: 'ref', ref: 'data.gdn_to' } }))), branch('gdn_free', 'Нет', null)),
        ],
      }),
    },
    class_off: {
      name: 'Занятие отменили', about: 'Поставили «Отменено», и каждый, кто записан, узнаёт об этом. До кого сообщение не дошло, тому позвонят. Занятия с абонемента не спишутся.', icon: 'circle-x', kind: 'visits', words: 'тренер заболел преподаватель отмена урока обзвонить группу предупредить всех',
      def: def({
        start: { kind: 'row', baseId: LESSONS, on: 'change', filter: all(when('lsn_status', 'eq', 'cancel')) }, title: 'Отмена: {{row.lsn_title}}',
        steps: [
          self('gof_self', LESSONS),
          // Занятия не будет, и платить за него не просят. Кто заплатил заранее, с тем об этом говорят по телефону.
          ...(priced.length ? [every('gof_bills', 'Снять счета за это занятие', SEATS, here('gof_self', when('att_status', 'in', ['booked', 'queue']), when('att_sum', 'gt', 0)), change('gof_bill', PAYMENTS, all(when('att_pay', 'has', { ref: 'step.gof_bills.rowId' }), when('pm_status', 'in', ['wait', 'late'])), { pm_status: val('cancel') }))] : []),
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
          ...(priced.length ? [self('gfr_self', SEATS), change('gfr_bill_off', PAYMENTS, all(when('att_pay', 'has', { ref: 'step.gfr_self.rowId' }), when('pm_status', 'in', ['wait', 'late'])), { pm_status: val('cancel') })] : []),
          howMany('gfr_n', 'Сколько ждут', SEATS, all(when('att_lesson', 'has', { ref: 'row.att_lesson' }), when('att_status', 'eq', 'queue'))),
          condition('gfr_need', 'Есть кому предложить?', branch('gfr_yes', 'Да', all(when('data.gfr_n', 'gt', 0), when('row.att_lesson.lsn_at', 'gt', { ref: 'now' }))), branch('gfr_no', 'Нет', null, end('gfr_quiet', 'Предлагать некому', 'ok'))),
          task('gfr_call', atDesk, 'предлагает освободившееся место: {{row.att_lesson}}. Ждут: {{data.gfr_n}}', { n: 2, unit: 'hour', work: true }, [field('gfr_who', 'Кто пойдёт', 'link', { linkBaseId: SEATS, where: all(when('att_lesson', 'has', { ref: 'row.att_lesson' }), when('att_status', 'eq', 'queue')), hint: 'Никому не подошло? Оставьте пустым' })], { late: 'lead' }),
          condition('gfr_what', 'Кто-то пойдёт?', branch('gfr_go', 'Да', all(when('data.gfr_who', 'filled')), record('gfr_set', 'update', SEATS, 'ref:data.gfr_who', { att_status: val('booked') }),
            // Дальше то же, что у всех, кому место досталось сразу: абонемент или счёт за разовое.
            ...(seated?.({ id: 'gfr', card: 'gfr_set', client: 'step.gfr_set.att_client', lesson: 'row.att_lesson', kind: ref('step.gfr_set.att_kind') }) ?? []), ...due('gfr', 'gfr_set', 'step.gfr_set.att_client', 'row.att_lesson')), branch('gfr_none', 'Нет', null)),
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

// ——— Те же занятия, но свои ———

/** Чем базы, поля и процессы школы отличаются от студии. */
const SCHOOL = {
  bases: { groups: 'school_groups', lessons: 'school_lessons', attendance: 'school_journal' } as Record<string, string>,
  keys: { grp: 'scg', lsn: 'scl', att: 'scj' } as Record<string, string>,
  names: { groups: ['Группы', 'Учебные группы'], lessons: ['Занятия', 'Уроки'], attendance: ['Посещения', 'Журнал уроков'] } as Record<string, [was: string, now: string]>,
};
/**
 * У студии люди записываются на каждое занятие, у школы состав постоянный: перекличка, счета и формы у них разные. Стояли бы они на одних базах, второй шаблон
 * работал бы наполовину, потому что занятие ведёт только один процесс. Поэтому у школы свои «Учебные группы», «Уроки» и «Журнал уроков»: пишется она теми же словами,
 * а здесь меняются адреса и ключи. Переводит сразу: строк с новыми ключами словарь уже не узнает.
 */
export function asSchool<T extends Record<string, unknown>>(parts: T): T {
  const said = Object.values(SCHOOL.names).map((pair) => pair.map((name) => tr('«{name}»', { name: tr(name) })) as [string, string]);
  const text = (s: string): string => said.reduce((x, [was, now]) => x.replaceAll(was, now), s
    .replace(/\b(grp|lsn|att)_/g, (_, k: string) => `${SCHOOL.keys[k]}_`).replace(/\bbases\.(groups|lessons|attendance)\b/g, (_, k: string) => `bases.${SCHOOL.bases[k]}`).replace(/\bclass_(?=[a-z])/g, 'lesson_'));
  const walk = (v: unknown, at: string): unknown => (typeof v === 'string' ? text(v) : Array.isArray(v) ? v.map((x) => walk(x, at))
    : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [at === 'bases' && Object.hasOwn(SCHOOL.bases, k) ? SCHOOL.bases[k] : text(k), walk(x, k)])) : v);
  const out = walk(trDeep(parts), '') as { bases: Record<string, { name: string }> };
  for (const [key, own] of Object.entries(SCHOOL.bases)) out.bases[own].name = tr(SCHOOL.names[key][1]);
  return out as unknown as T;
}

const fields: Record<string, FieldDef[]> = { clients: clients(client.health, client.last), groups: groups(oncePrice.group), lessons: lessons(oncePrice.lesson), attendance: seats(), payments: payments(seatPay) };
export const classes = book('visits', () => classRecipes(), fields, () => ({
  kinds: kinds('visits', 'clients'), roles: roles('desk', 'coach', 'owner'),
  bases: { clients: clientBase(fields.clients), groups: groupBase(fields.groups), lessons: lessonBase(fields.lessons), attendance: seatBase(), payments: paymentBase(fields.payments) },
}));
