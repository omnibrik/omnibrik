// Документ настройки, в котором заполнен каждый раздел: по нему видно, что выгрузка, загрузка на пустую систему и откат ничего не теряют. Дополняет компанию из check-outside-world.ts.
import { registerChannel } from '../src/core/channels.ts';

// Подключения заводят у мессенджеров, а в самой системе их подключают отдельные модули: здесь за них поддельный.
registerChannel({
  id: 'messenger', name: 'Мессенджер', icon: 'message-circle', address: 'id', first: true, firstBy: 'phone', oneByOne: true, limits: { text: 4000, files: 10, fileSize: 1_000_000 }, send: async () => ({}),
  connect: { fields: [{ id: 'server', name: 'Адрес сервера', required: true, server: true }, { id: 'token', name: 'Ключ', secret: true, required: true }] },
});

export const FULL = {
  version: 1,
  parts: {
    brand: { name: 'Полная проверка' },
    currencies: { USD: {}, EUR: {}, GBP: {} },
    workdays: { days: [1, 2, 3, 4], from: '08:30', to: '17:30', holidays: ['2027-01-01'], timezone: 'Europe/London' },
    companyFields: { fields: [{ id: 'tax_id', name: 'Налоговый номер', type: 'text' }, { id: 'address', name: 'Адрес', type: 'long' }] },
    companies: { main: { name: 'Моя компания', primary: true, details: { tax_id: '1234567' }, payAccount: 'accounts.kassa' }, second: { name: 'Вторая компания', primary: false } },
    accounts: { bank_vtoroy: { name: 'Банк второй', kind: 'bank', currency: 'USD', company: 'companies.second' } },
    projects: { remont: { name: 'Ремонт офиса' } },
    rateSources: { birzha: { name: 'Биржа', base: 'USD', quote: 'EUR', url: 'https://rates.example.com/v1', path: 'data.price', everyMinutes: 30, header: 'X-Api-Key', headerValue: '{{secret}}', secret: 'rates_key' } },
    rateSets: { opt: { name: 'Оптовый', parent: 'rateSets.main', markup: 2.5 } },
    rateRules: { maxAgeHours: 72, block: true },
    connections: { sklad: { name: 'Учёт товара', about: 'Остатки', url: 'https://mcp.example.com/mcp', auth: 'none', tools: [{ name: 'find', changes: false }] } },
    ai: { enabled: false, provider: 'other', url: 'https://ai.example.com/v1', model: 'model-1', limit: 20, priceIn: 1, priceOut: 2 },
    mailboxes: { info: { name: 'Почта продаж', address: 'info@example.com', sender: 'Продажи', smtp: { host: 'smtp.example.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.example.com', port: 993, tls: 'ssl' }, roles: ['roles.menedzher'], teams: ['teams.prodazhi'], hourly: 40 } },
    channels: { nomer: { channel: 'messenger', name: 'Номер продаж', data: { server: 'https://chat.example.com' }, roles: ['roles.menedzher'], teams: ['teams.prodazhi'], first: true, firstDaily: 7, robots: true, perMinute: 15, reads: 'open' } },
    mail: { system: 'mailboxes.info', details: true },
    telegramBots: { rabota: { name: 'Рабочий бот', kind: 'staff', team: 'teams.prodazhi', menu: [{ kind: 'tasks', name: 'Мои задачи', command: 'tasks' }, { kind: 'report', name: 'Отчёт', report: 'reports.prodazhi_mes', roles: ['roles.menedzher'] }] }, klient: { name: 'Бот клиентов', kind: 'client', greeting: 'Здравствуйте!' } },
    telegramGroups: { dezhurnye: { name: 'Дежурные', bot: 'telegramBots.rabota', rules: [{ process: null, events: ['late', 'stuck'] }] } },
    telegram: { must: ['task', 'error'], details: [] },
    replies: { privet: { name: 'Приветствие', text: 'Здравствуйте, {{name}}! Меня зовут {{me}}.' }, poka: { name: 'Прощание', text: 'Хорошего дня!' } },
    learning: { off: ['roles.menedzher'] },
    deductions: { sbor: { name: 'Сбор', kind: 'withhold', percent: 3, base: 'accrued', monthLimit: 500, role: 'roles.menedzher', from: '2027-01', to: null }, vznos: { name: 'Взнос', kind: 'contribution', percent: 5, category: 'categories.arenda', company: 'companies.second' } },
    payroll: { finalPay: 'payroll', advance: { mode: 'percent', percent: 35, day: 14 } },
    grades: { starshiy: { name: 'Старший', line: 'gradeLines.prodazhi', color: 'green', about: 'Ведёт сложные сделки', hourRate: 15, hourCurrency: 'EUR' } },
    knowledge: { pravila_vnutri: { name: 'Отпуска', parent: 'knowledge.pravila', readers: { roles: ['roles.menedzher'] }, writers: { teams: ['teams.prodazhi'] } } },
    cabinet: { fields: { '@photo': 'view' }, roles: { 'roles.menedzher': { fields: { '@photo': 'edit' } } } },
    newFields: { kinds: { phone: { show: 'dots' } }, later: { do: 'dots', days: 45 }, crowd: 3 },
    signin: { rules: { 'roles.menedzher': { second: false, ips: ['10.0.0.0/8'], hours: { days: [1, 2, 3, 4, 5], from: '07:00', to: '22:00' } } }, rememberDays: 14, sessionDays: 20, idleMinutes: 600, keyLogin: true },
    modules: { catalog: 'https://modules.example.com/list.json', updates: 'offer', personal: 'none', limits: { rate: 300 }, known: [] },
    shiftKinds: { noch: { name: 'Ночь', from: '20:00', to: '08:00', rest: 60, color: 'indigo' } },
    shiftNeeds: { dnem: { name: 'Днём', team: 'teams.prodazhi', role: 'roles.menedzher', days: [1, 2, 3], from: '09:00', to: '18:00', people: 2 } },
    shiftRules: { minRest: 12, keep: 45, swaps: 'free', see: 'all' },
    worktime: { shifts: true },
    company: { birthdays: false, keepMonths: 12 },
    oversight: { rules: { hours: 10, returns: 3, about: ['error', 'blocked'], to: ['lead'], tell: 'daily' }, floor: 4 },
    choices: { payrollSelf: true, bonusSelf: 'nobody' },
    updates: { source: 'https://releases.example.com/versions.json' },
    server: { keep: { trash: 60, audit: 24 }, warn: { disk: 20 } },
    menu: {
      standard: false,
      items: [
        { kind: 'page', id: 'home', page: 'home' }, { kind: 'page', id: 'tasks', page: 'tasks', name: 'Дела' },
        { kind: 'group', id: 'work', name: 'Работа', icon: 'briefcase', hiddenFor: [], closed: true, items: [{ kind: 'base', id: 'clients', baseId: 'bases.klienty', name: 'Наши клиенты' }, { kind: 'report', id: 'rep', reportId: 'reports.prodazhi_mes', hiddenFor: ['roles.menedzher'] }] },
        { kind: 'url', id: 'site', name: 'Сайт', url: 'https://example.com' },
      ],
    },
    sections: { otdel: { name: 'Отдел', icon: 'users', layout: [] } },
  } as Record<string, any>,
};
/** Процесс, который решает о повышении: без него условия повышения не включить. */
export const GROWTH = {
  name: 'Повышение', kind: 'Продажи',
  def: {
    start: 'button', form: [{ id: 'kto', name: 'Сотрудник', type: 'user', required: true }, { id: 'kuda', name: 'Новый уровень', type: 'text', pick: 'grade', required: true }],
    steps: [{ id: 'reshenie', kind: 'approval', who: 'lead', action: 'решает' }, { id: 'uroven', kind: 'action', action: 'grade.set', title: 'Назначить уровень', inputs: { userId: { ref: 'data.kto' }, gradeId: { ref: 'data.kuda' } } }],
  },
};
/** Ссылаются на процессы, поэтому ложатся после них. */
export const AFTER = {
  version: 1,
  parts: {
    watch: { processes: { 'processes.oplata_scheta': { hours: 6, tell: 'now' } } },
    commissionRules: { s_oplaty: { name: 'С оплаты', active: false, processes: ['processes.oplata_scheta'], who: 'starter', how: 'percent', of: ['data.summa'], rate: 3, line: 'gradeLines.prodazhi', rates: [{ grade: 'grades.midl', rate: 5 }] } },
    promotionRules: { v_starshie: { name: 'В старшие', from: 'grades.midl', to: 'grades.starshiy', match: 'any', period: 'days90', items: [{ metric: 'closed', value: 20, as: 'doer' }], waitDays: 60, process: 'processes.povyshenie' } },
  },
};
