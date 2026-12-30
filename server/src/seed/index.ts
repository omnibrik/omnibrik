// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Начальное наполнение пустой системы: роли, команды, базы, виды процессов, статьи и первый администратор.
// Всё это обычные записи: их можно менять и удалять в самой системе.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FieldDef } from '@crm/shared/fields';
import { FULL_BASE, NO_BASE, NO_PROCESS, type BaseGrant, type Cap, type ProcessGrant } from '@crm/shared/rights';
import { config } from '../config.ts';
import { firstLang, inLang, refreshLang } from '../core/lang.ts';
import { hashPassword, temporaryPassword } from '../core/security.ts';
import type { Db, Sql } from '../db.ts';
import { seedViews } from '../modules/views/samples.ts';
import { nameDefaults } from './names.ts';
import { seedProcesses } from './processes.ts';
import { tr } from '@crm/shared/i18n';
import { trDeep } from '@crm/shared/translate';

const o = (id: string, label: string, color?: string) => ({ id, label, ...(color ? { color } : {}) });
const COUNTRIES = [o('de', 'Германия'), o('gb', 'Великобритания'), o('pl', 'Польша'), o('tr', 'Турция')];
const GOODS = [o('key', 'Ключ'), o('sub', 'Подписка'), o('card', 'Подарочная карта')];

/** Первое поле каждой базы служит названием строки. */
export const SEED_BASES: { key: string; name: string; icon: string; fields: FieldDef[] }[] = [
  {
    key: 'services', name: 'Сервисы', icon: 'globe',
    fields: [
      { id: 'srv_name', name: 'Название', type: 'text', required: true, unique: true },
      { id: 'srv_status', name: 'Статус', type: 'list', options: [o('new', 'Новый', 'slate'), o('testing', 'На проверке', 'gold'), o('ready', 'Проверен', 'green'), o('rejected', 'Отклонён', 'red')] },
      { id: 'srv_category', name: 'Категория', type: 'list', options: [o('games', 'Игры'), o('subs', 'Подписки'), o('edu', 'Обучение')] },
      { id: 'srv_country', name: 'Страна', type: 'list', options: COUNTRIES },
      { id: 'srv_url', name: 'Ссылка', type: 'url' },
      { id: 'srv_reward', name: 'Оплата за задачу', type: 'money', currencyField: 'srv_currency' },
      { id: 'srv_currency', name: 'Валюта оплаты', type: 'currency' },
      { id: 'srv_note', name: 'Что проверить', type: 'long' },
    ],
  },
  {
    key: 'accounts', name: 'Тестовые аккаунты', icon: 'id-card',
    fields: [
      { id: 'acc_name', name: 'Аккаунт', type: 'text', required: true, unique: true },
      { id: 'acc_status', name: 'Статус', type: 'list', options: [o('active', 'Активен', 'green'), o('check', 'На проверке', 'gold'), o('blocked', 'Заблокирован', 'red')] },
      { id: 'acc_country', name: 'Страна', type: 'list', options: COUNTRIES },
      { id: 'acc_quality', name: 'Качество', type: 'list', options: [o('high', 'Высокое', 'green'), o('mid', 'Среднее', 'gold'), o('low', 'Низкое', 'slate')] },
      { id: 'acc_login', name: 'Логин', type: 'text' },
      { id: 'acc_password', name: 'Пароль', type: 'secret' },
      { id: 'acc_note', name: 'Заметка', type: 'long' },
    ],
  },
  {
    key: 'orders', name: 'Заказы', icon: 'shopping-cart',
    fields: [
      { id: 'ord_buyer', name: 'Покупатель', type: 'text', required: true },
      { id: 'ord_type', name: 'Товар', type: 'list', options: GOODS },
      { id: 'ord_amount', name: 'Сумма', type: 'money', currencyField: 'ord_currency' },
      { id: 'ord_currency', name: 'Валюта', type: 'currency' },
      { id: 'ord_payment', name: 'Оплата', type: 'list', options: [o('waiting', 'Ожидается', 'gold'), o('paid', 'Получена', 'green'), o('failed', 'Не прошла', 'red')] },
      { id: 'ord_contact', name: 'Контакт', type: 'text' },
      { id: 'ord_complaint', name: 'Жалоба', type: 'bool' },
    ],
  },
  {
    key: 'goods', name: 'Цифровые товары', icon: 'package',
    fields: [
      { id: 'good_name', name: 'Название', type: 'text', required: true },
      { id: 'good_type', name: 'Товар', type: 'list', options: GOODS },
      { id: 'good_status', name: 'Статус', type: 'list', options: [o('stock', 'В наличии', 'green'), o('sold', 'Продан', 'slate'), o('refund', 'Возврат', 'red')] },
      { id: 'good_price', name: 'Цена', type: 'money', currencyField: 'good_currency' },
      { id: 'good_currency', name: 'Валюта', type: 'currency' },
      { id: 'good_content', name: 'Содержимое', type: 'secret', unique: true, hint: 'Ключ, код или ссылка для покупателя. Хранится зашифрованным, открывается кнопкой с записью в журнал' },
    ],
  },
  {
    key: 'staff', name: 'Сотрудники', icon: 'users',
    fields: [
      { id: 'st_name', name: 'ФИО', type: 'text', required: true },
      { id: 'st_status', name: 'Статус', type: 'list', options: [o('candidate', 'Кандидат', 'gold'), o('works', 'Работает', 'green'), o('vacation', 'В отпуске', 'blue'), o('dismissed', 'Уволен', 'slate')] },
      { id: 'st_user', name: 'Вход в CRM', type: 'user' },
      { id: 'st_job', name: 'Должность', type: 'text' },
      { id: 'st_team', name: 'Команда', type: 'team' },
      { id: 'st_hired', name: 'Дата приёма', type: 'date' },
      { id: 'st_left', name: 'Последний день', type: 'date' },
      { id: 'st_rate', name: 'Ставка в месяц', type: 'money', currencyField: 'st_currency', personal: true },
      { id: 'st_currency', name: 'Валюта ставки', type: 'currency', personal: true },
      { id: 'st_rate_from', name: 'Ставка действует с', type: 'date', personal: true, hint: 'Когда меняете ставку, впишите день, с которого она новая. Пусто: по правилу компании' },
      { id: 'st_phone', name: 'Телефон', type: 'phone', personal: true },
      { id: 'st_birth', name: 'Дата рождения', type: 'date', personal: true },
      { id: 'st_docs', name: 'Документы', type: 'file', personal: true },
    ],
  },
  {
    key: 'partners', name: 'Контрагенты', icon: 'building-2',
    fields: [
      { id: 'pt_name', name: 'Название', type: 'text', required: true, unique: true },
      { id: 'pt_status', name: 'Статус', type: 'list', options: [o('active', 'Активен', 'green'), o('archive', 'В архиве', 'slate')] },
      { id: 'pt_details', name: 'Реквизиты', type: 'long' },
    ],
  },
];

export const SEED_KINDS = [
  { key: 'services', name: 'Сервисы и задачи', icon: 'clipboard-check', color: 'teal', about: 'Проверка сервисов и работа по ним' },
  { key: 'sales', name: 'Продажи', icon: 'shopping-cart', color: 'orange', about: 'Продажа цифровых товаров и всего остального' },
  { key: 'p2p', name: 'P2P', icon: 'arrow-left-right', color: 'violet', about: 'Сделки между двумя сторонами' },
  { key: 'finance', name: 'Финансы', icon: 'wallet', color: 'green', about: 'Платежи и зарплаты' },
  { key: 'hr', name: 'Кадры', icon: 'users', color: 'pink', about: 'Приём, отпуска и увольнение' },
];

export const SEED_CATEGORIES = [
  { key: 'sales', name: 'Продажи', kind: 'income' },
  { key: null, name: 'Прочие доходы', kind: 'income' },
  { key: 'salary', name: 'Зарплата', kind: 'expense' },
  { key: 'services', name: 'Сервисы и подписки', kind: 'expense' },
  { key: null, name: 'Прочие расходы', kind: 'expense' },
];

type RoleSeed = {
  key: string;
  name: string;
  color: string;
  about: string;
  admin?: boolean;
  /** Можно выдавать при приёме тому, чьи права уже. */
  hireable?: boolean;
  caps?: Cap[];
  bases?: Record<string, Partial<BaseGrant>>;
  kinds?: Record<string, Partial<ProcessGrant>>;
};
const look: Partial<BaseGrant> = { view: 'all' };
const work: Partial<BaseGrant> = { view: 'all', create: true, edit: 'all' };
export const SEED_ROLES: RoleSeed[] = [
  { key: 'admin', name: 'Администратор', color: 'slate', about: 'Полный доступ ко всему', admin: true },
  { key: 'junior', name: 'Джун', color: 'teal', hireable: true, about: 'Выполняет задачи. Видит выданные ему строки и список сервисов' },
  {
    key: 'tester', name: 'Тестировщик', color: 'violet', hireable: true, about: 'Проверяет сервисы и следит за работой по ним',
    bases: { services: work, accounts: look }, kinds: { services: { start: true, watch: 'all' } },
  },
  {
    key: 'lead', name: 'Руководитель команды', color: 'blue', hireable: true, about: 'Ведёт команду, запускает процессы и заявки на оплату',
    bases: { services: work, accounts: { ...look, create: true, edit: 'team', import: true }, staff: { view: 'team' }, orders: { view: 'team' } },
    kinds: { services: { start: true, watch: 'team' }, sales: { start: true, watch: 'team' }, p2p: { start: true, watch: 'team' }, finance: { start: true, watch: 'own' } },
  },
  {
    key: 'sales', name: 'Менеджер продаж', color: 'orange', hireable: true, about: 'Ведёт свои заказы и сделки',
    bases: { orders: { view: 'own', create: true, edit: 'own' } }, kinds: { sales: { start: true, watch: 'own' }, p2p: { start: true, watch: 'own' } },
  },
  {
    key: 'finance', name: 'Финансист', color: 'green', hireable: true, about: 'Проводит операции, готовит ведомость и выплаты',
    caps: ['finance_view', 'finance_operate', 'payroll_prepare'], bases: { partners: work }, kinds: { finance: { start: true, watch: 'all' } },
  },
  {
    key: 'findir', name: 'Финдиректор', color: 'gold', about: 'Утверждает платежи и зарплаты, видит все отчёты',
    caps: ['finance_view', 'finance_settings', 'finance_close', 'payroll_approve', 'reports'],
    bases: { '*': { view: 'all', export: true } }, kinds: { '*': { watch: 'all' }, finance: { start: true, watch: 'all', edit: true } },
  },
  {
    key: 'hr', name: 'HR', color: 'pink', about: 'Нанимает и увольняет, ведёт личные данные',
    caps: ['users', 'teams', 'personal'], bases: { staff: { ...FULL_BASE } }, kinds: { hr: { start: true, watch: 'all', edit: true } },
  },
];

async function seedCompany(db: Db) {
  for (const [position, b] of trDeep(SEED_BASES).entries()) {
    const [{ id }] = await db<{ id: string }[]>`insert into bases (key, name, icon, title_field, position) values (${b.key}, ${b.name}, ${b.icon}, ${b.fields[0].id}, ${position}) returning id`;
    for (const [i, f] of b.fields.entries()) {
      const { id: fieldId, name, type, required, unique, personal, ...rest } = f;
      await db`insert into fields (id, base_id, name, type, config, required, is_unique, personal, position)
        values (${fieldId}, ${id}, ${name}, ${type}, ${db.json(rest as never)}, ${!!required}, ${!!unique}, ${!!personal}, ${i})`;
    }
  }
  for (const [position, k] of trDeep(SEED_KINDS).entries()) await db`insert into process_kinds ${db({ ...k, position })}`;
  await db`insert into teams ${db(Array.from({ length: 10 }, (_, i) => ({ name: tr('Команда {n}', { n: i + 1 }) })))}`;

  const ids = async (table: 'bases' | 'process_kinds') => Object.fromEntries((await db<{ id: string; key: string }[]>`select id, key from ${db(table)} where key is not null`).map((r) => [r.key, r.id]));
  const [bases, kinds] = [await ids('bases'), await ids('process_kinds')];
  for (const [position, r] of trDeep(SEED_ROLES).entries()) {
    const [{ id }] = await db<{ id: string }[]>`insert into roles (key, name, color, about, is_admin, hireable, position) values (${r.key}, ${r.name}, ${r.color}, ${r.about}, ${!!r.admin}, ${!!r.hireable}, ${position}) returning id`;
    const grant = (object: string, objectId: string, rights: unknown) => db`insert into grants (role_id, object, object_id, rights) values (${id}, ${object}, ${objectId}, ${db.json(rights as never)})`;
    for (const cap of r.caps ?? []) await grant('cap', cap, true);
    for (const [key, g] of Object.entries(r.bases ?? {})) await grant('base', key === '*' ? '*' : bases[key], { ...NO_BASE, ...g });
    for (const [key, g] of Object.entries(r.kinds ?? {})) await grant('kind', key === '*' ? '*' : kinds[key], { ...NO_PROCESS, ...g });
  }

  await db`insert into categories ${db(trDeep(SEED_CATEGORIES))}`;
  await seedProcesses(db);
  await seedViews(db);
}

/** Пустая система: только роль администратора. Остальное ставит мастер первого запуска из шаблона. */
async function seedAdmin(db: Db) {
  const r = trDeep(SEED_ROLES).find((x) => x.admin)!;
  await db`insert into roles (key, name, color, about, is_admin) values (${r.key}, ${r.name}, ${r.color}, ${r.about}, true)`;
  await db`insert into settings (key, value) values ('setup', ${db.json({ fresh: true })})`;
}

/** Возвращает логин и пароль, если создан первый администратор. empty: без начального наполнения, его поставит мастер. */
export async function seed(sql: Sql, options: { password?: string; empty?: boolean } = {}): Promise<{ login: string; password: string } | null> {
  const password = options.password ?? temporaryPassword();
  const hash = await hashPassword(password);
  const lang = firstLang();
  const created = (await sql.begin((tx) => inLang(lang, async () => {
    await tx`select pg_advisory_xact_lock(715002)`;
    const [any] = await tx`select 1 from roles limit 1`;
    if (any) return false;
    if (lang !== 'ru') {
      await tx`insert into settings (key, value) values ('brand', ${tx.json({ lang })}) on conflict (key) do update set value = settings.value || excluded.value`;
      await nameDefaults(tx, lang);
    }
    await (options.empty ? seedAdmin(tx) : seedCompany(tx));
    const [u] = await tx<{ id: string }[]>`insert into users (login, name, password_hash) values ('admin', ${tr('Администратор')}, ${hash}) returning id`;
    await tx`insert into user_roles (user_id, role_id) select ${u.id}, id from roles where key = 'admin'`;
    return true;
  }))) as boolean;
  if (!created) return null;
  await refreshLang(sql);
  if (!options.password) {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(resolve(config.dataDir, 'admin.txt'), tr('Логин: {login}\nВременный пароль: {password}\n', { login: 'admin', password }));
  }
  return { login: 'admin', password };
}
