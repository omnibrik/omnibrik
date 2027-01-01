import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '../..');
const dataDir = process.env.CRM_DATA ?? resolve(root, 'data');

/** Без DATABASE_URL берём локальную базу, которую запускает npm run db. */
export function databaseUrl(name = process.env.CRM_DB ?? 'crm'): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = resolve(root, 'data', 'db.json');
  // Словарь ещё не загружен, поэтому оба языка здесь. Без CRM_LANG говорим на языке компьютера.
  if (!existsSync(file)) throw new Error(/^ru/i.test(process.env.CRM_LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? 'Нет базы данных. Сначала запустите: npm run db' : 'No database yet. Start it first: npm run db');
  const { port, user, password } = JSON.parse(readFileSync(file, 'utf8'));
  return `postgres://${user}:${password}@127.0.0.1:${port}/${name}`;
}

export function trusted(value = ''): false | string | ((address: string, hop: number) => boolean) {
  if (!value || value === '0') return false;
  return value === '1' ? (_address, hop) => hop === 0 : value;
}

/** «llm.local:11434, 10.0.0.5» → адреса с портом. Без порта: обычный для http и https. */
const hosts = (value = ''): string[] => value.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Непонятное слово не должно открыть лишнего, поэтому закрывает и опечатка. */
const reach = (value = ''): 'official' | 'all' | 'off' => (/^(|all)$/i.test(value.trim()) ? 'all' : /^off$/i.test(value.trim()) ? 'off' : 'official');

/** Целое число не меньше единицы. Непонятное значение не должно снять защиту, поэтому остаётся обычное. */
const whole = (value: string | undefined, usual: number): number => (Number(value) >= 1 ? Math.floor(Number(value)) : usual);

const publicUrl = process.env.CRM_URL ?? 'http://localhost:5180';
export const config = {
  port: Number(process.env.CRM_PORT ?? 4000),
  /** Сколько процессов сервера работает на этом адресе: supervisor.ts. У пробной копии всегда один. */
  processes: process.env.CRM_COPY_PIPE ? 1 : Math.max(1, Math.floor(Number(process.env.CRM_PROCESSES ?? 1)) || 1),
  /** Сколько соединений с базой открывает каждый процесс. */
  pool: Math.max(3, Math.floor(Number(process.env.CRM_DB_POOL ?? 10)) || 10),
  host: process.env.CRM_HOST ?? '127.0.0.1',
  dataDir,
  /** На каком языке создать новую систему: ru или en. Потом язык меняют в «Настройках». */
  lang: process.env.CRM_LANG ?? 'ru',
  /** Адрес, который попадает в ссылки для людей без входа в CRM. */
  publicUrl,
  secureCookies: publicUrl.startsWith('https://'),
  /**
   * Чьему слову об адресе клиента верить. 1: перед сервером стоит один прокси, и мимо него не попасть.
   * Иначе адреса и сети прокси через запятую. Верить всей цепочке нельзя: её начало пишет сам клиент.
   */
  trustProxy: trusted(process.env.CRM_TRUST_PROXY),
  /**
   * Адреса внутренней сети, куда можно обращаться подключённым сервисам и ИИ: например, модель на своём сервере.
   * Из интерфейса их не добавить намеренно: иначе администратор CRM получил бы доступ ко всей внутренней сети.
   */
  innerHosts: hosts(process.env.CRM_INNER_HOSTS),
  /** Путь к программе soffice из LibreOffice, если она стоит в необычном месте. С ней из своего файла Word получается и PDF. */
  office: process.env.CRM_OFFICE,
  /** Защита от чужих роботов: сколько заявок за час принимать от одного клиента, от одной программы (письма магазина или банка) и через одного бота. */
  limits: { clientStarts: whole(process.env.CRM_CLIENT_STARTS, 30), robotStarts: whole(process.env.CRM_ROBOT_STARTS, 300), botForms: whole(process.env.CRM_BOT_FORMS, 300) },
  /** Свой сервер Bot API: нужен там, где до api.telegram.org не достучаться напрямую. */
  telegramApi: (process.env.CRM_TELEGRAM_API ?? 'https://api.telegram.org').replace(/\/+$/, ''),
  /** Серверы Meta: WhatsApp и Instagram. Другие адреса нужны только проверкам. */
  metaApi: (process.env.CRM_META_API ?? 'https://graph.facebook.com').replace(/\/+$/, ''),
  instagramApi: (process.env.CRM_INSTAGRAM_API ?? 'https://graph.instagram.com').replace(/\/+$/, ''),
  /** Какие мессенджеры можно подключать на этом сервере. official: только разрешённые самими сервисами. off: никаких, остаются почта, боты Телеграма, сайт и кабинет. */
  messengers: reach(process.env.CRM_MESSENGERS),
  /** Пробная копия: наружу ничего не уходит, вместо ответов сервисов стоят примеры. */
  sandbox: process.env.CRM_SANDBOX === '1',
  /** Папка, в которую пишет служба обновлений и копий (deploy). Пусто: службы на этом сервере нет, обновляют руками. */
  systemDir: process.env.CRM_SYSTEM ?? '',
  /** Чем пробную копию запускает рабочий сервер: где она слушает и по какому слову узнаёт его запросы. */
  copyPipe: process.env.CRM_COPY_PIPE ?? '',
  copySecret: process.env.CRM_COPY_SECRET ?? '',
};
