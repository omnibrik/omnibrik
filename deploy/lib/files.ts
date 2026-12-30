// Тексты файлов, которые служба кладёт на сервер. Здесь только сборка строк: ничего не читает и не запускает, поэтому проверяется где угодно.
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path/posix';
import { z } from 'zod';
import { tr, trIn } from '@crm/shared/i18n';
import { BACKUP_ID } from '@crm/shared/upgrade/system';
import { bad } from '../../server/src/core/errors.ts';

export const OPT = '/opt/crm';
export const RELEASES = `${OPT}/releases`;
export const SITES = `${OPT}/sites`;
/** Программа, которой работает сама служба: самая новая из поставленных. */
export const TOOL = `${OPT}/tool`;
export const ETC = '/etc/crm';
export const VAR = '/var/lib/crm';
export const BACKUPS = '/var/backups/crm';
export const CADDY = '/etc/caddy/crm';
/** Файл с именем копии здесь закрывает её вход: Caddy показывает страницу «Обновляемся». */
export const CLOSED = '/etc/caddy/crm-closed';
export const HBA = 'pg_hba.crm.d';

/** Имя копии. Из него складываются пользователь, роль и база, поэтому только латиница и цифры. */
export const SITE = /^[a-z][a-z0-9]{0,19}$/;
export const userOf = (site: string): string => `crm_${site}`;
export const basesOf = (site: string) => ({ main: userOf(site), old: `${userOf(site)}_old`, trial: `${userOf(site)}_trial`, copy: `${userOf(site)}_copy` });

/** Настройки одной копии: /etc/crm/<имя>.json. Меняет их только хозяин сервера командой crm. */
export const siteSchema = z.object({
  name: z.string().regex(SITE),
  /** Адрес, по которому систему открывают люди. */
  url: z.string().url(),
  port: z.number().int().min(1024).max(65535),
  processes: z.number().int().min(1).max(64),
  pool: z.number().int().min(3).max(100).default(10),
  /** Предел памяти на всю копию, МБ. */
  memory: z.number().int().min(512),
  lang: z.enum(['ru', 'en']).default('ru'),
  seed: z.enum(['', 'full']).default(''),
  /** Прочие переменные CRM: CRM_INNER_HOSTS, CRM_OFFICE, CRM_TELEGRAM_API. */
  extra: z.record(z.string().regex(/^CRM_[A-Z_]+$/), z.string().max(1000).regex(/^[^\r\n]*$/)).default({}),
  /** Куда ещё класть копии: папка другого диска или пользователь@сервер:/папка. */
  away: z.object({
    to: z.string().max(500), key: z.boolean(),
    /** Сколько дней там лежит копия, которую здесь уже удалили. */
    hold: z.number().int().min(0).max(3650).default(7),
    /** Папка была на другом диске: оказалась на этом же, значит диск отключили. */
    apart: z.boolean().default(false),
  }).nullable().default(null),
  created: z.string(),
  /** Когда удалить насовсем. Есть значение: копия остановлена и ждёт этого дня. */
  removeAt: z.string().nullable().default(null),
});
export type Site = z.infer<typeof siteSchema>;

export function needUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    throw bad(tr('Адрес «{raw}» не подходит. Нужен вид crm.example.com', { raw }));
  }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.username || !u.hostname.includes('.') || isIP(u.hostname.replace(/^\[|\]$/g, ''))) throw bad(tr('Адрес «{raw}» не подходит. Нужен домен с https, без папки: crm.example.com', { raw }));
  return u.origin;
}
/** Место для копий: своя папка или папка на другом сервере. Ничего, что оболочка или rsync поняли бы как команду. */
export function needPlace(raw: string): string {
  const remote = /^([a-z_][\w-]*@[\w.-]+):(\/[\w./-]*)$/i.exec(raw);
  const path = remote ? remote[2] : raw;
  if (!isAbsolute(path) || !/^\/[\w./-]+$/.test(path) || path.split('/').includes('..')) throw bad('Укажите полный путь папки: /mnt/backup или пользователь@сервер:/папка');
  return raw;
}

export const isFar = (to: string): boolean => to.includes('@');
const over = (to: string): string[] => (isFar(to) ? ['-e', 'ssh -o BatchMode=yes -o ConnectTimeout=20'] : []);
/** Вызовы rsync для второго места. Отправка удалять не умеет, поэтому пустая или потерянная папка здесь ничего не сотрёт там. Убираются только копии, названные поимённо. */
export function awayCalls(from: string, to: string, o: { key: boolean; gone?: string[] }): string[][] {
  const ends = [...over(to), '--', `${from}/`, `${to}/`];
  const gone = o.gone ?? [];
  if (!gone.every((id) => BACKUP_ID.test(id))) throw bad('Такой копии нет');
  return [
    ...(gone.length ? [['-r', '--delete', ...gone.map((id) => `--include=/${id}/***`), '--exclude=*', ...ends]] : []),
    // Жёсткие ссылки сохраняются: одинаковые файлы разных копий и на том конце лежат один раз.
    ['-aH', '--exclude=*.part', ...(o.key ? [] : ['--exclude=secret.key']), ...ends],
  ];
}
export const awayList = (to: string): string[] => ['--list-only', ...over(to), '--', `${to}/`];

/** Переменные CRM. Паролей здесь нет: к базе система подключается через местный сокет от своего пользователя. */
export const envOf = (s: Site): Record<string, string> => ({
  NODE_ENV: 'production', HOME: `${VAR}/${s.name}/data`, TZ: 'UTC',
  DATABASE_URL: `postgres://${userOf(s.name)}@localhost/${basesOf(s.name).main}?host=/var/run/postgresql`,
  CRM_DATA: `${VAR}/${s.name}/data`, CRM_SYSTEM: `${VAR}/${s.name}/state`,
  CRM_URL: s.url, CRM_HOST: '127.0.0.1', CRM_PORT: String(s.port), CRM_TRUST_PROXY: '1',
  CRM_PROCESSES: String(s.processes), CRM_DB_POOL: String(s.pool), CRM_LANG: s.lang, ...(s.seed ? { CRM_SEED: s.seed } : {}), ...s.extra,
});
/** Файл для systemd: значения в кавычках, чтобы пробел или решётка не изменили смысл. */
export const envFile = (s: Site): string => `# ${tr('Собран командой crm. Правки здесь не сохранятся.')} ${ETC}/${s.name}.json\n${Object.entries(envOf(s)).map(([k, v]) => `${k}="${v.replace(/[\\"$`]/g, '\\$&')}"`).join('\n')}\n`;

/** Предел памяти. Узлу остаётся запас: система просит меньше раньше, чем её остановят. */
export const limitsFile = (s: Site): string => `[Service]\nMemoryHigh=${Math.round(s.memory * 0.9)}M\nMemoryMax=${s.memory}M\n`;

/** Копия видит только свои базы и только от своего пользователя: паролей нет, поэтому и украсть нечего. */
export const hbaFile = (site: string): string => `local ${Object.values(basesOf(site)).join(',')} ${userOf(site)} peer\nlocal all ${userOf(site)} reject\nhost all ${userOf(site)} all reject\n`;

const json = (code: string, message: string) => JSON.stringify({ error: { code, message } });
/** Всё, что не доходит до CRM, отвечает Caddy: программе нужен JSON, человеку страница. */
const away = (code: string, message: string) => `		header Retry-After 20
		header Cache-Control no-store
		@program path /api/* /mcp /.well-known/*
		handle @program {
			header Content-Type application/json
			respond \`${json(code, message)}\` 503
		}
		handle {
			root * ${TOOL}/deploy/files
			rewrite * /updating.html
			file_server {
				status 503
			}
		}`;
/**
 * К серверу идёт всё: и /api, и /mcp, и /.well-known/*. Живые обновления и ответы ИИ-агентам идут потоком, поэтому их нельзя ни сжимать, ни копить.
 */
export const caddyFile = (s: Site): string => `# ${tr('Собран командой crm. Правки здесь не сохранятся.')}
${new URL(s.url).host} {
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options nosniff
		-Server
	}
	@plain not path /api/stream /mcp
	encode @plain zstd gzip

	@closed file {
		root ${CLOSED}
		try_files /${s.name}
	}
	handle @closed {
${away('updating', trIn(s.lang, 'CRM обновляется. Обычно это занимает несколько минут'))}
	}

	handle {
		reverse_proxy 127.0.0.1:${s.port} {
			flush_interval -1
			lb_try_duration 30s
			lb_try_interval 500ms
		}
	}

	handle_errors 502 503 504 {
${away('restarting', trIn(s.lang, 'CRM перезапускается. Повторите через полминуты'))}
	}
}
`;

/** Отправная точка для PostgreSQL по памяти и ядрам сервера. 12 ГБ и 6 ядер дают то, что записано в отчёте о нагрузке. */
export function postgresFile(memoryMb: number, sites = 1): string {
  const shared = Math.max(128, Math.min(8192, Math.floor(memoryMb / 4)));
  const mb = (n: number) => (n % 1024 === 0 ? `${n / 1024}GB` : `${n}MB`);
  return `# ${tr('Собран командой crm. Свои значения пишите в файл с именем дальше по алфавиту: он важнее.')}
listen_addresses = ''
shared_buffers = ${mb(shared)}
effective_cache_size = ${mb(Math.floor((memoryMb * 2) / 3))}
work_mem = ${memoryMb >= 8000 ? '16MB' : '8MB'}
maintenance_work_mem = ${mb(Math.max(64, Math.min(512, Math.floor(memoryMb / 16))))}
max_wal_size = 4GB
checkpoint_timeout = 15min
wal_compression = lz4
max_connections = ${Math.max(100, 40 + sites * 60)}
timezone = 'UTC'
`;
}
/** Сколько процессов CRM запустить: половина ядер, не больше четырёх. */
export const processesFor = (cores: number, memoryMb: number): number => Math.max(1, Math.min(4, Math.floor(cores / 2), Math.floor(memoryMb / 3000)));
