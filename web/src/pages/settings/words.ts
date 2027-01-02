// Слова журнала. Незнакомое действие показывается как есть, запись не теряется. Что слова есть у всего, что пишет сервер, следит test-clicks.test.ts.
import { SOURCES } from '@crm/shared/config/doc';
import { FIELD_TYPES } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { HOOK_EVENTS } from '@crm/shared/operations';
import { DEDUCTION_BASES } from '@crm/shared/payroll';
import { CAPS } from '@crm/shared/rights';
import { WAYS } from '@crm/shared/signin';
import { BOT_KINDS } from '@crm/shared/telegram';
import { BRIDGES } from '@crm/shared/upgrade/bridges';
import { WISH_STATES } from '@crm/shared/upgrade/system';
import type { DirectoryView } from '../../app/session';

export const ACTIONS: Record<string, string> = {
  login: tr('Вход'), create: tr('Создание'), change: tr('Изменение'), delete: tr('Удаление'), archive: tr('В архив'), restore: tr('Возврат из архива'), export: tr('Выгрузка'), import: tr('Загрузка'), view_personal: tr('Просмотр личных данных'),
  publish: tr('Публикация'), change_code: tr('Изменение кода'), approve: tr('Подтверждение'), reject: tr('Отказ'), cancel: tr('Отмена'), issue: tr('Выдача строк'), change_rights: tr('Изменение прав'), change_password: tr('Смена пароля'), reset_password: tr('Сброс пароля'),
  view_password: tr('Просмотр временного пароля'), block: tr('Закрытие входа'), dismiss: tr('Увольнение'), return: tr('Открытие входа'), away: tr('Отпуск'), grant_role: tr('Выдача роли шире своих прав'), http_test: tr('Пробный запрос в сервис'),
  send_check: tr('Отправка на проверку'), send_back: tr('Возврат на доработку'), view_chat: tr('Чтение чата'), erase: tr('Удаление насовсем'), raise_limit: tr('Дневной предел поднят'),
  review: tr('Отправка на утверждение'), unpay: tr('Отмена выплаты'), close: tr('Закрытие'), open: tr('Открытие'), pay: tr('Выплата'), convert: tr('Смена типа поля'), apply: tr('Применение настройки'),
  add_way: tr('Новый способ входа'), remove_way: tr('Убран способ входа'), new_backups: tr('Новые запасные коды'), confirm_contact: tr('Подтверждение контакта'), remove_contact: tr('Убран контакт'), reset_second: tr('Сброс второго шага'), recover_password: tr('Восстановление пароля'),
  enable: tr('Включение'), disable: tr('Выключение'),
  logout_device: tr('Выход на устройстве'), logout_others: tr('Выход на остальных устройствах'),
  invite: tr('Приглашение письмом'),
  operation: tr('Действие по ключу'), ask: tr('Просьба к человеку'), confirm: tr('Просьба выполнена'), decline: tr('Просьба отклонена'), reuse: tr('Чужой вход закрыт'), revoke: tr('Отзыв'), rotate: tr('Смена секрета'), retry: tr('Повтор отправки'),
};
Object.assign(ACTIONS, { try: tr('Проба'), allow: tr('Разрешение'), forbid: tr('Запрет'), reveal: tr('Открыто скрытое'), copy_hidden: tr('Скопировано скрытое'), raise_limit: tr('Поднят предел просмотров'), view_log: tr('Просмотр отчёта') });
Object.assign(ACTIONS, { fix: tr('Исправление времени'), ask_fix: tr('Просьба исправить время'), approve_fix: tr('Исправление подтверждено'), decline_fix: tr('Исправление отклонено') });
Object.assign(ACTIONS, { check: tr('Проверено') });
Object.assign(ACTIONS, { link: tr('Привязка'), unlink: tr('Отвязка'), telegram: tr('Действие в Телеграме') });
Object.assign(ACTIONS, { ask_consent: tr('Просьба о согласии'), close_consent: tr('Просьба о согласии закрыта'), agree: tr('Клиент согласился'), refuse: tr('Клиент не согласился') });
Object.assign(ACTIONS, { install: tr('Установка'), update: tr('Обновление'), offer: tr('Обновление ждёт согласия'), view_secret: tr('Просмотр секрета') });
Object.assign(ACTIONS, { take: tr('Взята свободная смена'), swap: tr('Обмен сменами') });
Object.assign(ACTIONS, { merge: tr('Объединение'), unmerge: tr('Отмена объединения'), split: tr('Разделение'), stop: tr('Остановка'), settle: tr('Расчёт при увольнении'), rebuild: tr('Пересчёт'), close_month: tr('Закрытие месяца'), open_month: tr('Открытие месяца'), view: tr('Просмотр'), upload: tr('Загрузка файла'), reset_admin: tr('Сброс пароля с сервера'), backup: tr('Резервная копия'), rehearse: tr('Проверка обновления'), bridge: tr('Программа моста'), ask_service: tr('Просьба к службе сервера') });
Object.assign(ACTIONS, { import_check: tr('Сверка файла со скрытым полем') });
Object.assign(ACTIONS, { pull: tr('Переписку забрали из «Запросов»'), look: tr('«Запросы» посмотрели на телефоне') });
export const ENTITIES: Record<string, string> = {
  plugin: tr('Модуль'), message: tr('Сообщение'), chat: tr('Чат'),
  article: tr('Статья базы знаний'), kb_section: tr('Раздел базы знаний'), news: tr('Объявление'),
  telegram: tr('Телеграм'), telegram_bot: tr('Телеграм-бот'), telegram_group: tr('Группа в Телеграме'),
  channel: tr('Подключение канала'), mailbox: tr('Почтовый ящик'), mail_settings: tr('Письма сотрудникам'), mail_optout: tr('Отписка от рассылок'),
  time: tr('Рабочее время'), shifts: tr('График смен'), shift_kind: tr('Вид смены'), shift_need: tr('Сколько людей нужно'),
  connection: tr('Сервис'), ai: tr('Поставщик ИИ'), give: tr('Личные данные наружу'),
  guard: tr('Защита данных'), sandbox: tr('Пробная копия'),
  signin: tr('Способы входа'),
  grade: tr('Уровень'), grade_line: tr('Линейка уровней'), commission_rule: tr('Правило комиссий'), commission: tr('Комиссия'), promotion_rule: tr('Условия повышения'),
  calculator: tr('Калькулятор'),
  paper: tr('Шаблон документа'), document: tr('Документ'),
  user: tr('Сотрудник'), role: tr('Роль'), team: tr('Команда'), base: tr('База'), field: tr('Поле'), row: tr('Строка'), process: tr('Процесс'), kind: tr('Вид процессов'), request: tr('Заявка'), operation: tr('Операция'), payroll: tr('Ведомость'), secret: tr('Секрет'),
  settings: tr('Настройки'), brand: tr('Название и логотип'), section: tr('Раздел'), report: tr('Отчёт'), month: tr('Месяц'), account: tr('Счёт'), category: tr('Статья'), project: tr('Проект'), currency: tr('Валюта'), rate: tr('Курс'), agent: tr('ИИ-агент'), view: tr('Вид⟨показа⟩'), key: tr('Ключ API'), webhook: tr('Веб-хук'), config: tr('Настройка'), template: tr('Шаблон'), menu: tr('Меню'), module: tr('Модуль'),
};
Object.assign(ENTITIES, {
  accrual: tr('Начисление'), advance: tr('Аванс'), budget: tr('Бюджет'), deduction: tr('Удержание'), company: tr('Юрлицо'), pay_company: tr('Юрлицо сотрудника'), pay_scheme: tr('Схема оплаты'), pay_term: tr('Условия оплаты'),
  rate_set: tr('Набор курсов'), rate_source: tr('Источник курса'), calendar_link: tr('Ссылка на календарь'), dialog: tr('Переписка'), reply: tr('Готовый ответ'), draft: tr('Черновик'), system: tr('Система'), wish: tr('Пожелание'),
});
const KEYS: Record<string, string> = {
  first: tr('Писать первыми'), firstDaily: tr('Новых людей за сутки'), robots: tr('Отвечают процессы'), perMinute: tr('Сообщений в минуту'), reads: tr('Прочитано'), messageId: tr('Сообщение'), teamIds: tr('Команды'),
  account: tr('Аккаунт'), username: tr('Имя в Телеграме'), kind: tr('Вид'), must: tr('Обязательные уведомления'), detailed: tr('Подробно о процессах'),
  systemBoxId: tr('Ящик системы'), details: tr('Полный текст уведомлений'),
  url: tr('Адрес'), auth: tr('Вход'), tools: tr('Инструменты'), newKey: tr('Новый ключ'), provider: tr('Поставщик'), model: tr('Модель'), limit: tr('Предел'), enabled: tr('Включён'),
  name: tr('Название'), login: tr('Логин'), roleIds: tr('Роли'), roleId: tr('Роль'), teamId: tr('Команда'), leadId: tr('Руководитель команды'), parentId: tr('Отдел'), color: tr('Цвет'), about: tr('Описание'), hireable: tr('Можно выдавать при приёме'), copyFrom: tr('Копия роли'), moveTo: tr('Людей перевели на роль'),
  people: tr('Людей'), from: tr('С'), until: tr('По'), to: tr('До'), substituteId: tr('Заместитель'), days: tr('Рабочие дни'), holidays: tr('Праздники'), timezone: tr('Часовой пояс'), object: tr('К чему'), objectId: tr('Объект'), view: tr('Видит'), create: tr('Добавляет'), edit: tr('Меняет'), remove: tr('Удаляет'),
  import: tr('Загружает'), export: tr('Выгружает'), hidden: tr('Скрытые поля'), readonly: tr('Только чтение'), start: tr('Запускает'), watch: tr('Следит'), fields: tr('Поля'), rows: tr('Строк'), format: tr('Формат'), filter: tr('Условие'), search: tr('Поиск'), file: tr('Файл'), created: tr('Создано'), updated: tr('Обновлено'),
  way: tr('Способ'), ways: tr('Способы второго шага'), contact: tr('Контакт'), rememberDays: tr('Помнить устройство, дней'), sessionDays: tr('Сеанс, дней'), idleMinutes: tr('Выход без действий, минут'), keyLogin: tr('Вход по ключу'), recovery: tr('Восстановление пароля'), secondRoles: tr('Второй шаг обязателен'), limitedRoles: tr('Вход ограничен'), sms: tr('Сервис SMS'),
  minutes: tr('Минут'), reason: tr('Причина'), rest: tr('Перерыв'), day: tr('День'), answer: tr('Ответ'), activity: tr('Учёт активности'), shifts: tr('Смены по кнопке'), off: tr('Роли без учёта'), maxShift: tr('Забытая смена, часов'),
  sectionId: tr('Раздел'), ownerId: tr('Ответственный'), reviewMonths: tr('Проверять раз в, месяцев'), musts: tr('Обязательно прочитать'), userId: tr('Сотрудник'), readers: tr('Кто читает'), writers: tr('Кто пишет'), everyone: tr('Все'), roles: tr('Роли'), teams: tr('Команды'),
  contacts: tr('Контакты'), birthdays: tr('Дни рождения'), common: tr('Общий чат'), keepMonths: tr('Хранить сообщения, месяцев'), taskProcessId: tr('Процесс для поручений'),
  edition: tr('Версия документа'), template: tr('Версия шаблона'),
  step: tr('Шаг'), diff: tr('Что изменилось'), wiring: tr('Изменились входы или выходы'),
  skipped: tr('Пропущено'), errors: tr('Ошибок'), comment: tr('Комментарий'), version: tr('Версия'), requestId: tr('Заявка'), icon: tr('Значок'), required: tr('Обязательное'), unique: tr('Без повторов'), personal: tr('Личное'), type: tr('Тип'), id: 'id', logoId: tr('Логотип'), iconId: tr('Значок на экране телефона'), bar: tr('Полоса внизу на телефоне'),
};
Object.assign(KEYS, {
  base: tr('База'), menu: tr('Меню'),
  amount: tr('Сумма'), currency: tr('Валюта'), date: tr('Дата'), month: tr('Месяц'), rate: tr('Ставка'), rates: tr('Курсы'), total: tr('Всего'), counted: tr('Насчитано'), contributions: tr('Взносы'), lastDay: tr('Последний день'), opening: tr('Остаток на начало'),
  companyId: tr('Юрлицо'), companies: tr('Юрлица'), main: tr('Основное'), data: tr('Реквизиты'), categoryId: tr('Статья'), operation: tr('Операция'), operationId: tr('Операция'), scope: tr('Кого касается'), percent: tr('Процент'), fromMonth: tr('С месяца'), toMonth: tr('По месяц'),
  monthLimit: tr('Предел за месяц'), totalLimit: tr('Предел всего'), limitCurrency: tr('Валюта предела'), hourRate: tr('Ставка в час'), hourly: tr('Почасовая'), monthly: tr('Оклад'), markup: tr('Наценка'), sources: tr('Источники'), everyMinutes: tr('Обновлять раз в, минут'), quote: tr('Валюта курса'),
  source: tr('Откуда'), changes: tr('Изменений'), codes: tr('Валюты'), filled: tr('Заполнено'), copied: tr('Скопировано'), count: tr('Количество'), found: tr('Найдено'), lost: tr('Потеряно значений'), no: tr('Номер'), messages: tr('Сообщений'), rowIds: tr('Строк'),
  added: tr('Добавлено'), changed: tr('Изменено'), removed: tr('Убрано'), restored: tr('Восстановлено'), users: tr('Сотрудники'), limits: tr('Пределы'), reveal: tr('Открывает скрытое'), doubles: tr('Поиск повторов'), titleField: tr('Поле названия'),
  line: tr('Линейка'), lineId: tr('Линейка'), kinds: tr('Виды'), steps: tr('Ступени'), expr: tr('Формула'), processes: tr('Процессы'), assign: tr('Назначение'), mode: tr('Режим'), rules: tr('Правила'), baseId: tr('База'), emailField: tr('Поле почты'), phoneField: tr('Поле телефона'), nickField: tr('Поле имени в Телеграме'),
  rights: tr('Права'), bases: tr('Базы'), expiresAt: tr('Действует до'), events: tr('События'), active: tr('Включён'), hosts: tr('Адреса сервисов'), secret: tr('Секрет'), secrets: tr('Секреты'), settings: tr('Настройки'), tool: tr('Инструмент'), ask: tr('Просьба'), retry: tr('Повтор'), problem: tr('Что случилось'),
  field: tr('Поле'), sections: tr('Разделы'), link: tr('Ссылка'), sign: tr('Подпись'), result: tr('Итог'), by: tr('Кто'), at: tr('Когда'), backup: tr('Резервная копия'), state: tr('Состояние'), shots: tr('Снимки экрана'), place: tr('Где'), author: tr('Автор'), range: tr('Период'), schedule: tr('Расписание'), ip: tr('IP-адрес'), net: tr('Канал'),
});
/** Записи из таблиц хранят hour_rate, присланное человеком hourRate: это одно и то же поле. */
const camel = (k: string) => k.replace(/_([a-z])/g, (_, x: string) => x.toUpperCase());
const same = (x: object) => Object.fromEntries(Object.entries(x).map(([k, v]) => [camel(k), v]));
const OBJECTS: Record<string, string> = { inbox: tr('Входящие'), cap: tr('Общее право'), base: tr('База'), kind: tr('Вид процессов'), process: tr('Процесс'), section: tr('Раздел'), report: tr('Отчёт'), calculator: tr('Калькулятор') };
const SCOPES: Record<string, string> = { none: tr('нет'), own: tr('свои'), team: tr('своей команды'), all: tr('все') };

/** Значения, которые система хранит кодом: слово зависит от того, что это за настройка. */
const names = (list: Record<string, { name: string }>): Record<string, string> => Object.fromEntries(Object.entries(list).map(([k, x]) => [k, tr(x.name)]));
const said = (list: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(list).map(([k, x]) => [k, tr(x)]));
const WAY = { ...names(WAYS), backup: tr('Запасной код'), device: tr('Знакомое устройство') };
const VALUES: Record<string, Record<string, string>> = {
  kind: {
    income: tr('Доход'), expense: tr('Расход'), transfer: tr('Перевод'), bank: tr('Банк'), cash: tr('Наличные'), wallet: tr('Кошелёк'),
    withhold: tr('Удержать с сотрудника'), contribution: tr('Платит компания'), ...names(BOT_KINDS),
  },
  source: said(SOURCES), events: names(HOOK_EVENTS), way: WAY, ways: WAY, base: said(DEDUCTION_BASES), type: said(FIELD_TYPES), state: said(WISH_STATES),
  scope: { ...SCOPES, role: tr('одна роль'), user: tr('один сотрудник') }, reveal: SCOPES,
  result: { ok: tr('получилось'), failed: tr('не получилось'), undone: tr('вернули как было'), broken: tr('сломалось') }, net: Object.fromEntries(Object.entries(BRIDGES).map(([id, b]) => [id, tr(b.name)])),
};
/** Номер записи, которой в справочнике нет: сам номер человеку ничего не скажет. */
const UNKNOWN = '…';
/** Настройки, у которых нет названия: их считаем, а не показываем кодами. */
const others = (n: number) => tr('другое: {n}', { n });
function text(key: string, v: unknown, d: DirectoryView): string {
  if (v === null || v === undefined || v === '') return tr('пусто');
  if (typeof v === 'boolean') return v ? tr('да') : tr('нет');
  if (Array.isArray(v)) {
    const said = v.map((x) => text(key, x, d));
    return !v.length ? tr('пусто') : said.every((x) => x === UNKNOWN) ? String(v.length) : said.join(', ');
  }
  if (typeof v === 'object') {
    const all = Object.entries(same(v));
    // Номер части внутри настройки, например lk_name, человеку ничего не говорит.
    const known = all.filter(([k]) => KEYS[k] && k !== 'id');
    const rest = all.filter(([k]) => !KEYS[k]).length;
    return [...known.map(([k, x]) => `${KEYS[k].toLowerCase()} ${text(k, x, d)}`), ...(rest ? [others(rest)] : [])].join(', ');
  }
  const s = String(v);
  if (key === 'object') return OBJECTS[s] ?? s;
  if (key === 'icon') return UNKNOWN;
  if (VALUES[key]?.[s]) return VALUES[key][s];
  if (key === 'objectId') return s === '*' ? tr('по умолчанию') : s in CAPS ? CAPS[s as keyof typeof CAPS] : (d.base(s) ?? d.kind(s) ?? d.process(s))?.name ?? s;
  if (['view', 'edit', 'remove', 'watch'].includes(key)) return SCOPES[s] ?? s;
  if (['hidden', 'readonly', 'fields', 'titleField', 'emailField', 'phoneField', 'nickField'].includes(key)) return d.bases.flatMap((b) => b.fields).find((f) => f.id === s)?.name ?? KEYS[s] ?? s;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(s)) return (d.role(s) ?? d.team(s) ?? d.user(s) ?? d.base(s) ?? d.process(s) ?? d.kind(s))?.name ?? UNKNOWN;
  return s;
}
export interface Line {
  name: string;
  was?: string;
  now: string;
}
/** Подробности записи: что было и что стало, без совпавшего. */
export function details(data: unknown, d: DirectoryView): Line[] {
  if (!data || typeof data !== 'object') return [];
  const { before, after, ...rest } = data as Record<string, unknown>;
  const filled = Object.entries(same(rest)).filter(([, v]) => v !== null && v !== undefined && v !== '');
  const lines = filled.filter(([k]) => KEYS[k]).map(([k, v]): Line => ({ name: KEYS[k], now: text(k, v, d) })).filter((l) => l.now !== UNKNOWN);
  const more = (n: number): Line[] => (n ? [{ name: tr('Другое'), now: String(n) }] : []);
  const odd = filled.filter(([k]) => !KEYS[k]).length;
  if (before === undefined && after === undefined) return [...lines, ...more(odd)];
  const plain = (x: unknown) => x === null || x === undefined || typeof x !== 'object' || Array.isArray(x);
  if (plain(before) && plain(after)) return [...lines, { name: tr('Значение'), was: text('', before, d), now: text('', after, d) }];
  const [a, b] = [same((before ?? {}) as object) as Record<string, unknown>, same((after ?? {}) as object) as Record<string, unknown>];
  // after бывает неполным: в нём только то, что прислали. Права же null значит «убрали».
  const keys = after === null ? Object.keys(a) : Object.keys(b);
  const moved = keys.filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
  return [...lines, ...moved.filter((k) => KEYS[k]).map((k): Line => (k === 'icon' ? { name: KEYS[k], now: tr('другой') } : { name: KEYS[k], was: text(k, a[k], d), now: text(k, b[k], d) })), ...more(odd + moved.filter((k) => !KEYS[k]).length)];
}
export function linkOf(entity: string, id: string | null): string | null {
  if (!id) return null;
  return ({ user: `/people?user=${id}`, role: `/people/roles/${id}`, base: `/bases/${id}`, process: `/processes/${id}`, request: `/requests/${id}`, calculator: `/calculators/${id}`, section: `/s/${id}`, key: '/settings/api', webhook: '/settings/api/hooks', connection: `/settings/connections/${id}`, article: `/knowledge/a/${id}`, news: `/company/news/${id}`, give: `/processes/${id}` } as Record<string, string>)[entity] ?? null;
}
