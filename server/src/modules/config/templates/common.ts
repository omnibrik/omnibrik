// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Общие детали: базы «Клиенты», «Услуги», «Товары», «Оплаты» и роли с одними адресами во всех шаблонах. Поставили два шаблона, а клиенты одни.
// Свои поля шаблон добавляет сверху: clients(client.address, field('ag_status', …)). Адрес занятый здесь второй раз не придумывают.
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { NO_BASE, type BaseGrant } from '@crm/shared/rights';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { all, choice, field, must, when } from '../../../seed/processes.ts';
import { base } from './kit.ts';

export const def = (d: Partial<ProcessDef>): ProcessDef => ({ ...emptyDef(), ...d });

// ——— Клиенты ———

export const CLIENTS = 'bases.clients';
/** Поля клиента. Первые четыре есть всегда, остальные берут те, кому они нужны. */
export const client = {
  name: field('cl_name', 'Имя', 'text', { ...must, hint: 'Человек или компания' }),
  phone: field('cl_phone', 'Телефон', 'phone'),
  email: field('cl_email', 'Почта', 'email'),
  note: field('cl_note', 'Заметка', 'long'),
  contact: field('cl_contact', 'С кем говорим', 'text', { hint: 'Если клиент это компания' }),
  who: field('cl_who', 'Кто это', 'list', { options: [choice('person', 'Человек', 'blue'), choice('company', 'Компания', 'violet')] }),
  address: field('cl_address', 'Адрес', 'text'),
  tax: field('cl_tax', 'Налоговый номер', 'text'),
  from: field('cl_from', 'Откуда узнал', 'list', {
    options: [choice('advice', 'По совету', 'green'), choice('site', 'Сайт', 'blue'), choice('social', 'Соцсети', 'violet'), choice('maps', 'Карты и поиск', 'teal'), choice('ads', 'Реклама', 'gold'), choice('again', 'Уже был у нас', 'slate')],
  }),
  agree: field('cl_agree', 'Можно писать о новостях', 'bool'),
  born: field('cl_born', 'День рождения', 'date', { personal: true }),
  /** Когда снова позвать: дату ставит процесс или человек, по ней приходит напоминание. */
  next: field('cl_next', 'Когда написать', 'date'),
  why: field('cl_why', 'О чём написать', 'text'),
  /** Последний визит или покупка: дату ставит процесс, по ней зовут тех, кто давно не был. */
  last: field('cl_last', 'Был последний раз', 'date', { hint: 'Ставит процесс, когда визит прошёл' }),
  /** Сколько записей впереди. Кто уже записан, того не зовут. Нужна база «Записи». */
  booked: field('cl_booked', 'Записан вперёд', 'rollup', { linkBaseId: 'bases.visits', via: 'vi_client', op: 'count', where: all(when('vi_status', 'in', ['wait', 'sure'])), hint: 'Сколько визитов ждём. Считается само' }),
  /** Для врача, мастера, косметолога: видно только тому, кому открыты личные данные. */
  health: field('cl_health', 'Аллергии и особенности', 'long', { personal: true, hint: 'Лекарства, краска, клей, болезни: всё, о чём нужно помнить во время работы' }),
  parent: field('cl_parent', 'Кто приводит', 'text', { hint: 'Для ребёнка: с кем говорить по этому телефону' }),
};
/** Поле с ключом общего встаёт на его место: goods({ ...good.price, ...must }), так шаблон делает общее поле обязательным. */
const mix = (first: FieldDef[], more: FieldDef[], last: FieldDef[] = []): FieldDef[] => {
  const own = (f: FieldDef) => more.find((x) => x.id === f.id) ?? f;
  return [...first.map(own), ...more.filter((x) => ![...first, ...last].some((f) => f.id === x.id)), ...last.map(own)];
};
export const clients = (...more: FieldDef[]): FieldDef[] => mix([client.name, client.phone, client.email], more, [client.note]);
export const clientBase = (list: FieldDef[] = clients(), about = 'Кто у вас покупает и как с ним связаться') => base('Клиенты', 'users', about, list);
/** Письма и сообщения во «Входящих» узнают клиента по телефону и почте. */
export const INBOX = { base: CLIENTS, phone: 'cl_phone', email: 'cl_email' };
/** Видит клиентов, но не видит, как с ними связаться: мастеру, складу, исполнителю. */
export const nameOnly: BaseGrant = { ...NO_BASE, view: 'all', hidden: ['cl_phone', 'cl_email'] };

// ——— Услуги ———

export const SERVICES = 'bases.price_list';
export const service = {
  name: field('sv_name', 'Услуга', 'text', must),
  price: field('sv_price', 'Цена', 'money'),
  minutes: field('sv_minutes', 'Минут', 'number', { hint: 'Сколько длится' }),
  about: field('sv_about', 'Описание', 'long'),
  open: field('sv_open', 'Показывать клиентам', 'bool'),
  share: field('sv_share', 'Исполнителю, %', 'number', { hint: 'Какую часть суммы получает тот, кто принял. Пусто: ничего не начислят. Проценты считает раздел «Мотивация»? Тогда оставьте пустым, иначе человек получит дважды' }),
  again: field('sv_again', 'Звать снова через, дней', 'number'),
  prep: field('cn_prep', 'Как подготовиться', 'text', { hint: 'Уйдёт клиенту вместе с напоминанием. Например, не есть 6 часов' }),
  /** Кого предложат клиенту. Нужны visitTime({ …, serviceWho: ['sv_who'] }) и база «Сотрудники» из CORE. */
  who: field('sv_who', 'Кто делает', 'link', { linkBaseId: 'bases.staff', hint: 'Пусто: любой, к кому записывают. Нужного человека нет в списке? Откройте его на странице «Сотрудники» и нажмите «Создать карточку»' }),
};
export const services = (...more: FieldDef[]): FieldDef[] => mix([service.name, service.price, service.minutes], more, [service.about]);
export const serviceBase = (list: FieldDef[] = services(), about = 'Что вы делаете и сколько это стоит') => base('Услуги', 'list-checks', about, list);

// ——— Записи ———

export const VISITS = 'bases.visits';
/** Одна база записей для салона, врача, автосервиса и репетитора: кто, на что, к кому и когда. Своё поле дописывают сверху: visits(time, field('nl_color', …)). */
export const visit = {
  name: field('vi_name', 'Кто', 'text', { ...must, hint: 'Имя видно в календаре' }),
  client: field('vi_client', 'Клиент', 'link', { linkBaseId: CLIENTS, hint: 'По нему придёт напоминание' }),
  service: field('vi_service', 'Услуга', 'link', { linkBaseId: SERVICES }),
  /** К кому записывают. Этот сотрудник и отвечает за запись: с правом «Свои» мастер видит только своих клиентов. Нет такого поля: время одно на всех, мастер один. */
  master: field('vi_master', 'К кому', 'user', { owner: true }),
  status: field('vi_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Ждём', 'gold'), choice('sure', 'Подтвердил', 'blue'), choice('came', 'Пришёл', 'green'), choice('missed', 'Не пришёл', 'red'), choice('cancel', 'Отменил', 'slate')] }),
  note: field('vi_note', 'Комментарий', 'long'),
  /** Отменённая запись время отпускает, а когда она была, должно быть видно. */
  was: field('vi_was', 'На какое время было', 'datetime', { hint: 'Ставит отмена: само время снова свободно' }),
  /** Для процента и отчётов: visitRecipes({ sum: true }) пишет сюда сумму визита. */
  sum: field('vi_sum', 'Сумма', 'money', { hint: 'Ставит процесс «Визит закончен»' }),
  /** Второй раз итог не запишут, даже если время потом поправили. Отметка отдельная: статус и время человек меняет и сам. */
  closed: field('vi_closed', 'Итог записан', 'bool', { hint: 'Ставит процесс «Визит закончен», один раз' }),
  earned: field('vi_earned', 'Начислено исполнителю', 'money', { hint: 'Ставит процесс «Процент с визита», один раз' }),
  done: field('vi_done', 'Что сделано', 'long', { personal: true, hint: 'Чтобы помнить к следующему разу' }),
  files: field('vi_files', 'Фото и файлы', 'file', { personal: true }),
};
/**
 * Время записи: длительность берётся из услуги. visitTime() для одного мастера, visitTime({ by: 'vi_master', roles: ['roles.master'] }), когда мастеров несколько.
 * serviceWho: ['ключ поля'] ограничит услугу теми, кто её делает.
 */
export const visitTime = (rules: Partial<SlotRules> = {}): FieldDef => field('vi_at', 'Время', 'datetime', { slot: { ...newSlot(), step: 30, service: 'vi_service', serviceMinutes: 'sv_minutes', ...rules } });
export const visits = (time: FieldDef = visitTime(), ...more: FieldDef[]): FieldDef[] => mix([visit.name, visit.client, visit.service, ...(time.slot?.by === visit.master.id ? [visit.master] : []), time, visit.status], more, [visit.note, visit.was, visit.closed]);
export const visitBase = (list: FieldDef[] = visits(), about = 'Кто, когда и на что записан') => ({
  ...base('Записи', 'calendar', about, list), views: { kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'vi_at', calendar: 'day' } }, po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'vi_status' } } },
});

// ——— Товары ———

export const GOODS = 'bases.goods';
export const good = {
  name: field('gd_name', 'Название', 'text', must),
  code: field('gd_code', 'Артикул', 'text', { unique: true }),
  price: field('gd_price', 'Цена', 'money'),
  left: field('gd_left', 'Остаток', 'number', { hint: 'Меняют процессы: приход, продажа, списание' }),
  min: field('gd_min', 'Пора заказать, когда осталось', 'number'),
  need: field('gd_need', 'Сколько не хватает до запаса', 'formula', { resultType: 'number', expr: 'макс({gd_min} - {gd_left}; 0)' }),
  cost: field('gd_cost', 'Закупочная цена', 'money'),
  status: field('gd_status', 'Статус', 'list', { options: [choice('sale', 'В продаже', 'green'), choice('order', 'Под заказ', 'gold'), choice('off', 'Снят', 'slate')] }),
  photo: field('gd_photo', 'Фото', 'file'),
};
export const goods = (...more: FieldDef[]): FieldDef[] => mix([good.name, good.code, good.price, good.left], more);
export const goodsBase = (list: FieldDef[] = goods(), about = 'Что продаём и сколько осталось') => base('Товары', 'package', about, list);

// ——— Оплаты ———

export const PAYMENTS = 'bases.payments';
export const pay = {
  what: field('pm_what', 'За что', 'text', { ...must, hint: 'Например, предоплата или аренда за май' }),
  client: field('pm_client', 'Клиент', 'link', { linkBaseId: CLIENTS }),
  sum: field('pm_sum', 'Сумма', 'money', must),
  until: field('pm_until', 'Оплатить до', 'date'),
  status: field('pm_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Ждём', 'gold'), choice('paid', 'Оплачено', 'green'), choice('late', 'Просрочено', 'red'), choice('cancel', 'Отменено', 'slate')] }),
  paid: field('pm_paid', 'Когда оплатили', 'date'),
  promise: field('pm_promise', 'Обещал оплатить', 'date'),
  how: field('pm_how', 'Чем заплатил', 'list', { options: [choice('cash', 'Наличные', 'green'), choice('card', 'Карта', 'blue'), choice('transfer', 'Перевод', 'violet')] }),
  file: field('pm_file', 'Счёт и подтверждение', 'file'),
  /** Сколько уже попало в финансы. По ней, а не по дате оплаты видно, что доход записан, и по ней же видно, что сумму потом поправили. */
  booked: field('pm_booked', 'Записано в доход', 'money', { hint: 'Ставит процесс «Оплата пришла»: столько попало в финансы. Сами не меняйте' }),
};
export const payments = (...more: FieldDef[]): FieldDef[] => mix([pay.what, pay.client, pay.sum, pay.until, pay.status, pay.paid, pay.promise], more, [pay.file, pay.booked]);
export const paymentBase = (list: FieldDef[] = payments(), about = 'Кто, за что и до какого числа должен заплатить') => ({
  ...base('Оплаты', 'receipt', about, list), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'pm_status' } }, sroki: { name: 'Сроки', type: 'calendar', config: { sort: [], columns: [], dateField: 'pm_until' } } },
});

// ——— Роли ———

/** Одно и то же дело в разных шаблонах делает одна роль. Свою заводят, только если такой здесь нет, и под другим названием. */
export const ROLES = {
  manager: { name: 'Менеджер', color: 'orange', about: 'Ведёт клиентов: заявки, звонки, договорённости', hireable: true },
  owner: { name: 'Управляющий', color: 'gold', about: 'Согласует, видит деньги и всю работу' },
  desk: { name: 'Ресепшен', color: 'blue', about: 'Записывает, встречает и принимает оплату', hireable: true },
  master: { name: 'Мастер', color: 'teal', about: 'Выполняет работу и отмечает, что сделано', hireable: true },
  doctor: { name: 'Врач', color: 'teal', about: 'Принимает пациентов, пишет, что сделано, и назначает лечение', hireable: true },
  coach: { name: 'Тренер', color: 'teal', about: 'Ведёт занятия и отмечает, кто пришёл', hireable: true },
  teacher: { name: 'Преподаватель', color: 'teal', about: 'Ведёт группы: отмечает, кто был, пишет тему и задание', hireable: true },
  maker: { name: 'Специалист', color: 'teal', about: 'Выполняет задачи по проектам', hireable: true },
  accountant: { name: 'Бухгалтер', color: 'green', about: 'Проводит оплаты и следит за счетами', hireable: true },
  helper: { name: 'Помощник', color: 'teal', about: 'Записывает, напоминает и отвечает клиентам', hireable: true },
  packer: { name: 'Склад', color: 'violet', about: 'Принимает товар, собирает и отправляет', hireable: true },
  receiver: { name: 'Приёмщик', color: 'blue', about: 'Принимает и выдаёт, договаривается о цене и берёт оплату', hireable: true },
} as const;
export type CommonRole = keyof typeof ROLES;
/** roles('manager', 'owner') или с другим описанием: { ...roles('owner'), master: { ...ROLES.master, about: '…' } }. */
export const roles = (...keys: CommonRole[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, ROLES[k]]));

// ——— Виды процессов и статьи ———

export const KINDS = {
  sales: { name: 'Продажи', icon: 'shopping-cart', color: 'orange', about: 'Заявки, сделки и заказы' },
  visits: { name: 'Запись и приём', icon: 'calendar', color: 'blue', about: 'Кто, когда и к кому придёт' },
  clients: { name: 'Клиенты', icon: 'users', color: 'violet', about: 'Отзывы, напоминания и повторные обращения' },
  payments: { name: 'Оплаты', icon: 'wallet', color: 'green', about: 'Счета, платежи и долги' },
  supply: { name: 'Закупки и склад', icon: 'package', color: 'teal', about: 'Что купить, принять и списать' },
  staff: { name: 'Сотрудники', icon: 'id-card', color: 'pink', about: 'Отпуска, просьбы и порядок в команде' },
  paperwork: { name: 'Документы', icon: 'file-text', color: 'slate', about: 'Договоры, согласования и сроки' },
  quality: { name: 'Контроль качества', icon: 'clipboard-check', color: 'gold', about: 'Проверки и замечания' },
  support: { name: 'Поддержка', icon: 'message-circle', color: 'cyan', about: 'Обращения и ответы на них' },
  work: { name: 'Задачи', icon: 'list-checks', color: 'indigo', about: 'Поручения и напоминания' },
  jobs: { name: 'Выполнение заказов', icon: 'wrench', color: 'teal', about: 'Выезды, работа и сдача клиенту' },
} as const;
export const kinds = (...keys: (keyof typeof KINDS)[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, KINDS[k]]));
export const CATEGORIES = {
  sales: { name: 'Продажи', kind: 'income' },
  service: { name: 'Оплата услуг', kind: 'income' },
  purchases: { name: 'Закупки', kind: 'expense' },
  refunds: { name: 'Возвраты клиентам', kind: 'expense' },
  materials: { name: 'Материалы', kind: 'expense' },
  contractors: { name: 'Подрядчики', kind: 'expense' },
  transport: { name: 'Транспорт', kind: 'expense' },
} as const;
export const categories = (...keys: (keyof typeof CATEGORIES)[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, CATEGORIES[k]]));

// ——— Отчёты ———

/** Отчёты по общим базам. Отчёт узнают по названию, поэтому в двух шаблонах одинаково названный отчёт должен совпадать весь: берите его отсюда. */
export const REPORTS = {
  paid: {
    name: 'Оплаты по месяцам', about: 'Сколько денег пришло от клиентов в каждом месяце этого года',
    config: report('base', PAYMENTS, { view: 'bars', period: period('year', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), groups: [by('pm_paid', 'month')], measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] }),
  },
  debts: {
    name: 'Кто должен', about: 'Сколько ждёте от каждого клиента и по скольким платежам',
    config: report('base', PAYMENTS, { view: 'table', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), groups: [by('pm_client')], limit: 50, measures: [calc('sum', 'Ждём', 'sum', 'pm_sum'), count('late', 'Просрочено', only(is('pm_status', 'eq', 'late')), 'down')] }),
  },
  visits: {
    name: 'Как проходят записи', about: 'Сколько клиентов пришли, не пришли и отменили за последние 30 дней',
    config: report('base', VISITS, { view: 'shares', period: period('days30', 'vi_at'), groups: [by('vi_status')], measures: [count('n', 'Записей')] }),
  },
  services: {
    name: 'Какие услуги берут', about: 'На что записываются чаще всего за последние 90 дней',
    config: report('base', VISITS, { view: 'table', period: period('days90', 'vi_at'), groups: [by('vi_service')], limit: 20, measures: [count('n', 'Записей'), count('came', 'Пришли', only(is('vi_status', 'eq', 'came')))] }),
  },
  /** Нужны поля visit.master и visit.sum. */
  masters: {
    name: 'Кто сколько принял', about: 'Сколько клиентов принял каждый в этом месяце, на какую сумму и сколько платят в среднем',
    config: report('base', VISITS, { view: 'rating', compare: 'prev', period: period('month', 'vi_at'), filter: only(is('vi_status', 'eq', 'came')), groups: [by('vi_master')], measures: [calc('sum', 'На сумму', 'sum', 'vi_sum'), count('n', 'Клиентов'), calc('avg', 'В среднем', 'avg', 'vi_sum')] }),
  },
  /** Нужно поле client.from. */
  from: {
    name: 'Откуда приходят клиенты', about: 'Кто появился за последние 90 дней и откуда о вас узнал: видно, какая реклама работает',
    config: report('base', CLIENTS, { view: 'shares', period: period('days90'), groups: [by('cl_from')], measures: [count('n', 'Клиентов')] }),
  },
} as const;
/** reports('paid', 'debts') в views({ reports: seen(['owner'], 'paid', 'debts') }): кому из ролей какие отчёты открыты. */
export const seen = (roles: string[], ...keys: (keyof typeof REPORTS)[]) => keys.map((k) => ({ ...REPORTS[k], roles }));

// ——— Узнавание ———

/** Базы, которые узнают и по названию: у компании уже могут быть свои «Клиенты». Остальные базы узнают только по адресу. */
export const SHARED = ['clients', 'price_list', 'goods', 'payments'];
/**
 * Прежние адреса. Компания, которая поставила старый шаблон, не должна получить вторую базу «Клиенты» или второе поле «Телефон»:
 * установка находит их здесь. Прежние адреса не удаляют: старые системы живут годами. «Клиентов» P2P здесь нет намеренно: там люди
 * для сделок, каждого нового проверяет старший смены, а ник не повторяется.
 */
export const WAS: Record<string, string[]> = {
  'bases.clients': ['bases.ws_clients', 'bases.doc_clients'],
  cl_name: ['sc_name', 'ac_name', 'wc_name', 'dc_name'], cl_phone: ['sc_phone', 'ac_phone', 'wc_phone', 'dc_phone'], cl_email: ['wc_email', 'dc_email'], cl_note: ['sc_note', 'ac_note', 'wc_note'],
  cl_address: ['sc_address', 'dc_address'], cl_contact: ['ac_contact'], cl_tax: ['dc_tax'], ag_state: ['ac_status'],
  'bases.goods': ['bases.stock_goods'],
  gd_name: ['sg_name', 'sk_name'], gd_code: ['sg_code', 'sk_code'], gd_price: ['sg_price', 'sk_price'], gd_left: ['sg_stock', 'sk_left'], gd_min: ['sk_min'], gd_need: ['sk_need'], gd_status: ['sg_status'], gd_photo: ['sg_photo'],
  'bases.rent_things': ['bases.ws_bikes'], rth_name: ['wb_name'], rth_code: ['wb_code'], rth_price: ['wb_price'], rth_status: ['wb_status'],
  'roles.owner': ['roles.head'], 'roles.master': ['roles.ws_master'], 'roles.receiver': ['roles.ws_desk'],
};
