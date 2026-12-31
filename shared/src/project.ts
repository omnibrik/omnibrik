/** Имя проекта. Им программа представляется агентам и другим сервисам. Технические имена (команда crm, @crm, x-crm) остаются прежними. */
export const PROJECT = 'Omnibrik CRM';
/** Коротко. Так зовут новую систему, пока компания не поставила своё название: длинное не помещается под значком на телефоне. */
export const PROJECT_SHORT = 'Omnibrik';
/** Адрес проекта: туда ведут ссылки на лицензию и файлы, которых внутри CRM нет. */
export const PROJECT_URL = 'https://github.com/omnibrik/omnibrik-crm';
/** «владелец/хранилище»: оттуда CRM узнаёт о новых версиях. null: адрес ещё не вписан. */
export const PROJECT_REPO: string | null = PROJECT_URL.includes('/OWNER/') ? null : PROJECT_URL.replace('https://github.com/', '');
