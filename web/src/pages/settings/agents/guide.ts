// Как подключить каждую программу. Сверено с документацией программ 29 декабря 2026 года.
import { mark } from '@crm/shared/i18n';

export type Program = 'claude' | 'code' | 'chatgpt' | 'other';
export const PROGRAMS: Record<Program, { name: string; about: string; /** Программа ходит в CRM со своих серверов. */ cloud: boolean; steps: string[]; note?: string; first?: string }> = {
  claude: {
    name: 'Claude', about: mark('Сайт, приложение на компьютере и телефоне'), cloud: true,
    steps: [
      mark('Откройте страницу «Connectors»: claude.ai/customize/connectors.'), mark('Нажмите «+ Add», затем «Add custom connector», и вставьте адрес.'), mark('Нажмите «Connect». Откроется CRM: войдите, выберите, что разрешить, и нажмите «Разрешить».'),
    ],
    note: mark('В тарифах Team и Enterprise адрес сначала добавляет владелец: Organization settings, Connectors, Add, Custom, Web.'),
    first: 'https://claude.ai/customize/connectors',
  },
  code: { name: 'Claude Code', about: mark('Терминал и редакторы кода'), cloud: false, steps: [mark('Выполните команду в терминале.'), mark('Запустите вторую команду. Откроется CRM: войдите, выберите, что разрешить, и нажмите «Разрешить».')] },
  chatgpt: {
    name: 'ChatGPT', about: mark('Сайт chatgpt.com'), cloud: true,
    steps: [
      mark('Откройте chatgpt.com/plugins, нажмите плюс и выберите «Add custom MCP server».'), mark('Впишите название CRM, в поле «Server URL» вставьте адрес, способ входа: OAuth.'), mark('Отметьте «I understand and want to continue» и нажмите «Create as a plugin».'),
      mark('Установите появившийся plugin. Откроется CRM: войдите, выберите, что разрешить, и нажмите «Разрешить».'), mark('В разговоре наберите @ и выберите CRM.'),
    ],
    first: 'https://chatgpt.com/plugins',
  },
  other: { name: mark('Другая программа'), about: mark('Любая, которая умеет MCP, или своя'), cloud: false, steps: [mark('Добавьте в программе сервер MCP вида Streamable HTTP и вставьте адрес.'), mark('Программа умеет входить через сайт: она сама откроет CRM. Не умеет: создайте ключ и передайте его в заголовке.')] },
};

/** Что попросить первым. data: нужен доступ к данным. */
export const EXAMPLES: { text: string; data?: true }[] = [
  { text: mark('Настрой CRM под мою мастерскую: принимаем технику, чиним, отдаём клиенту. Дорогой ремонт согласует старший мастер') },
  { text: mark('Сделай процесс P2P-сделки в USDT: покупатель платит по ссылке, оператор проверяет, спор решает руководитель команды') },
  { text: mark('Почему застряли сделки и что поменять в процессе, чтобы это не повторялось?'), data: true },
  { text: mark('Сколько заработала каждая команда за неделю? Сохрани это отчётом и открой его руководителям команд'), data: true },
  { text: mark('Проверь систему перед запуском: у каждой ли роли есть нужные права и доходит ли каждый процесс до конца') },
  { text: mark('Прими нового менеджера в отдел продаж и передай ему клиентов сотрудника, который уходит в отпуск'), data: true },
  { text: mark('Сколько денег на счетах и кто вчера менял выплаты?'), data: true },
];
