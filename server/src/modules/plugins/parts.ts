// Какие разделы единой настройки может принести модуль и что с ними делать.
import { mark } from '@crm/shared/i18n';

/**
 * own: объекты самого модуля. Они ставятся рядом с вашими и никогда не меняют чужой объект с тем же ключом.
 * shared: общий справочник. Есть такой же ключ: модуль пользуется им как есть, нет: создаёт.
 * rights: кому из ролей открыть объекты модуля.
 */
export const PARTS: Record<string, { how: 'own' | 'shared' | 'rights'; one: string }> = {
  roles: { how: 'shared', one: mark('Роль') },
  kinds: { how: 'shared', one: mark('Вид процессов') },
  teams: { how: 'shared', one: mark('Команда') },
  currencies: { how: 'shared', one: mark('Валюта') },
  categories: { how: 'shared', one: mark('Статья') },
  accounts: { how: 'shared', one: mark('Счёт') },
  rateSets: { how: 'shared', one: mark('Набор курсов') },
  bases: { how: 'own', one: mark('База') },
  calculators: { how: 'own', one: mark('Калькулятор') },
  papers: { how: 'own', one: mark('Шаблон документа') },
  processes: { how: 'own', one: mark('Процесс') },
  reports: { how: 'own', one: mark('Отчёт') },
  sections: { how: 'own', one: mark('Раздел меню') },
  rights: { how: 'rights', one: mark('Права роли') },
};
export const ownPart = (part: string): boolean => PARTS[part]?.how === 'own';
export const OWN_PARTS = Object.keys(PARTS).filter(ownPart);
/** Группы прав роли, которые может назвать модуль: только на свои объекты. */
export const RIGHT_GROUPS = ['bases', 'processes', 'sections', 'reports', 'calculators'];

export const LINKS: Record<string, (id: string) => string> = {
  bases: (id) => `/bases/${id}`, processes: (id) => `/processes/${id}`, reports: (id) => `/reports/${id}`, sections: (id) => `/s/${id}`, calculators: (id) => `/calculators/${id}`, papers: (id) => `/papers/${id}`,
};
