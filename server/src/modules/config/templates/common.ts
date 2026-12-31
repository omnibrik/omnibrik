// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Общие детали: базы «Клиенты», «Услуги», «Товары», «Оплаты» и роли с одними адресами во всех шаблонах. Поставили два шаблона, а клиенты одни.
// Свои поля шаблон добавляет сверху: clients(client.address, field('ag_status', …)). Адрес занятый здесь второй раз не придумывают.
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { NO_BASE, type BaseGrant } from '@crm/shared/rights';
import { choice, field, must } from '../../../seed/processes.ts';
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
  share: field('sv_share', 'Мастеру, %', 'number'),
  again: field('sv_again', 'Звать снова через, дней', 'number'),
};
export const services = (...more: FieldDef[]): FieldDef[] => mix([service.name, service.price, service.minutes], more, [service.about]);
export const serviceBase = (list: FieldDef[] = services(), about = 'Что вы делаете и сколько это стоит') => base('Услуги', 'list-checks', about, list);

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
  /** По этой отметке, а не по дате оплаты видно, что доход уже в финансах: дату человек вписывает и сам. */
  booked: field('pm_booked', 'Доход записан', 'bool', { hint: 'Ставит процесс «Оплата пришла», когда записал доход в финансы. Сами её не меняйте' }),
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
  maker: { name: 'Специалист', color: 'teal', about: 'Выполняет задачи по проектам', hireable: true },
  accountant: { name: 'Бухгалтер', color: 'green', about: 'Проводит оплаты и следит за счетами', hireable: true },
  packer: { name: 'Склад', color: 'violet', about: 'Принимает товар, собирает и отправляет', hireable: true },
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
} as const;
export const kinds = (...keys: (keyof typeof KINDS)[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, KINDS[k]]));
export const CATEGORIES = {
  sales: { name: 'Продажи', kind: 'income' },
  service: { name: 'Оплата услуг', kind: 'income' },
  purchases: { name: 'Закупки', kind: 'expense' },
  refunds: { name: 'Возвраты клиентам', kind: 'expense' },
} as const;
export const categories = (...keys: (keyof typeof CATEGORIES)[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, CATEGORIES[k]]));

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
  'roles.owner': ['roles.head'], 'roles.master': ['roles.ws_master'],
};
