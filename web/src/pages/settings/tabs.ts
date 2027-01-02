// Страницы настроек. Новая страница: строка здесь и маршрут в index.tsx. Часть страниц живёт в других папках, а список у всех один.
import { lazy, type ComponentType } from 'react';
import { mark } from '@crm/shared/i18n';
import { CHOICE_IDS, mayChoose } from '@crm/shared/choices';
import { can, isAdmin, type Access } from '@crm/shared/rights';
import { inCopy } from '../../app/place';
import type { Tab } from '../people/SubNav';

// Страницу агентов делает другая часть системы. Пока её файла нет, вкладки тоже нет.
const found = Object.values(import.meta.glob<{ default: ComponentType }>('./agents/index.tsx'))[0];
export const Agents = found && lazy(found);

export const GROUPS = {
  company: mark('Компания'),
  access: mark('Вход и безопасность'),
  talk: mark('Связь'),
  ai: mark('ИИ'),
  move: mark('Перенос и обновление'),
};
export interface SettingsTab extends Tab {
  group: keyof typeof GROUPS;
  /** Что ещё люди набирают в поиске, когда ищут эту страницу. */
  words?: string;
}

export function settingsTabs(access: Access): SettingsTab[] {
  const settings = can(access, 'settings');
  return [
    { group: 'company', path: '/settings', name: mark('Система'), show: settings, words: mark('название логотип язык рабочие дни часовой пояс праздники') },
    { group: 'company', path: '/settings/look', name: mark('Оформление'), show: settings, words: mark('тема темы цвет цвета вид дизайн тёмная светлая') },
    { group: 'company', path: '/settings/choices', name: mark('Правила'), show: CHOICE_IDS.some((id) => mayChoose(access, id)), words: mark('кто может сам себе утвердить одобрить разрешить запретить порог предел ночь необычная активность вернуть ведомость премия штраф комиссия курс отпуск исполнитель причина удаления корзина чужое сообщение') },
    { group: 'company', path: '/settings/company', name: mark('Жизнь компании'), show: settings, words: mark('коллеги справочник новости чаты дни рождения объявления удалить сообщение') },
    { group: 'company', path: '/settings/chats', name: mark('Чаты сотрудников'), show: isAdmin(access), words: mark('переписка читать личные сообщения администратор') },
    { group: 'company', path: '/settings/profile', name: mark('Личный кабинет'), show: settings, words: mark('профиль сотрудник учёт рабочего времени смена') },
    { group: 'company', path: '/settings/watch', name: mark('Присмотр'), show: settings, words: mark('застряло просрочено тревожить уведомления сводка черновики кто что видит о людях напоминать передавать') },
    { group: 'company', path: '/settings/sections', name: mark('Разделы'), show: can(access, 'sections'), words: mark('страница блоки доска') },
    { group: 'company', path: '/settings/menu', name: mark('Меню ролей'), show: can(access, 'sections'), words: mark('боковое меню главная мои процессы порядок') },
    { group: 'access', path: '/settings/signin', name: mark('Вход'), show: settings, words: mark('пароль код второй шаг ключ телефон адреса часы попытки одинаковые права кто назначает руководителя') },
    { group: 'access', path: '/settings/secrets', name: mark('Секреты'), show: settings, words: mark('ключ пароль пароли токен') },
    { group: 'access', path: '/settings/guard', name: mark('Кто что открывал'), show: can(access, 'audit'), words: mark('просмотры защита пределы утечка') },
    { group: 'access', path: '/settings/audit', name: mark('Журнал'), show: can(access, 'audit'), words: mark('история действия изменения') },
    { group: 'talk', path: '/settings/channels', name: mark('Каналы'), show: settings, words: mark('мессенджер номер аккаунт подключить ватсап whatsapp instagram телефон клиенты пишут рассылка запрещена писать первыми остановить отправку мост qr код неофициально обычный номер личное исчезающие связанные устройства телеграм инстаграм инста директ вотсап вацап мессенджеры') },
    { group: 'talk', path: '/settings/mail', name: mark('Почта'), show: settings, words: mark('письма ящик рассылка отписка отписаться автоответчик') },
    { group: 'talk', path: '/settings/telegram', name: mark('Телеграм'), show: can(access, 'telegram'), words: mark('бот боты уведомления группа чат меню бота утвердить с телефона сколько заявок') },
    { group: 'talk', path: '/settings/portal', name: mark('Кабинет клиента и сайт'), show: settings, words: mark('личный кабинет клиент вход по коду чат на сайте виджет форма на сайт запись на время') },
    { group: 'talk', path: '/settings/api', name: mark('API и веб-хуки'), show: settings || can(access, 'agents'), words: mark('ключи программы интеграция события') },
    { group: 'ai', path: '/settings/agents', name: mark('ИИ-агенты'), show: !!Agents && can(access, 'agents'), words: mark('подключить Claude ChatGPT MCP') },
    { group: 'ai', path: '/settings/ai', name: mark('ИИ внутри CRM'), show: settings, words: mark('модель расход предел выключить') },
    { group: 'ai', path: '/settings/connections', name: mark('Сервисы'), show: settings, words: mark('инструменты MCP подключение') },
    { group: 'move', path: '/settings/modules', name: mark('Модули'), show: settings || can(access, 'modules'), words: mark('расширения дополнения плагины установить каталог') },
    { group: 'move', path: '/settings/server', name: mark('Сервер и хранение'), show: settings, words: mark('состояние диск место память очередь резервная копия сроки хранения корзина уведомления журнал удалять старое предупреждать') },
    { group: 'move', path: '/settings/system', name: mark('Обновления и копии'), show: settings, words: mark('версия обновить обновление что нового резервная копия бэкап восстановить вернуть прежнюю откат пожелания предложения ошибки сотрудников') },
    { group: 'move', path: '/settings/config', name: mark('Перенос и история'), show: settings, words: mark('шаблоны файл откат вернуть как было копия') },
    { group: 'move', path: '/settings/sandbox', name: mark('Пробная копия'), show: can(access, 'sandbox') && !inCopy, words: mark('песочница проверить попробовать тест внедрить кто переносит изменения') },
  ];
}
