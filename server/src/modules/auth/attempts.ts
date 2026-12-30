// Защита от перебора. Считаем по человеку и по месту, откуда пробуют: своё устройство хозяина считается отдельно,
// поэтому чужие ошибки не закрывают вход ему самому.
import { isIPv6 } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { live } from '@crm/shared/i18n';
import { AppError } from '../../core/errors.ts';
import type { Sql } from '../../db.ts';
import { deviceOf } from './device.ts';

interface Rule {
  minutes: number;
  /** С одного устройства, которое хозяин уже использовал, или с одного адреса сети. */
  own: number;
  /** Ко входу одного человека со всех незнакомых устройств вместе. */
  person: number;
  /** С одного адреса ко всем людям. */
  address: number;
}
const RULES = {
  password: { minutes: 15, own: 5, person: 100, address: 50 },
  code: { minutes: 15, own: 10, person: 30, address: 60 },
  /** Пароль и коды от того, кто уже вошёл. Счёт свой: ошибки посторонних при входе не мешают ему менять свои настройки. */
  prove: { minutes: 15, own: 5, person: 20, address: 50 },
  mine: { minutes: 15, own: 10, person: 30, address: 60 },
  /** Код восстановления: пароля ещё никто не называл, поэтому его счёт не должен закрывать хозяину второй шаг. */
  restore: { minutes: 15, own: 10, person: 30, address: 60 },
  /** Подпись ключа не угадать, а чей он, до проверки неизвестно. Поэтому считаем только место: общий счёт посторонний исчерпал бы за всех. */
  key: { minutes: 15, own: 30, person: Infinity, address: 100 },
  /** Отправка кода человеку, который уже назвал пароль. */
  send: { minutes: 60, own: 6, person: 20, address: 60 },
  /** Восстановление: пароля ещё никто не называл. */
  recover: { minutes: 60, own: 5, person: 10, address: 30 },
} satisfies Record<string, Rule>;
export type AttemptKind = keyof typeof RULES;

const TOO_MANY: Partial<Record<AttemptKind, string>> = live({
  password: 'Слишком много неверных попыток. Подождите 15 минут или попросите администратора сбросить пароль',
  send: 'Вы уже несколько раз запросили код. Подождите час или выберите другой способ',
  recover: 'Код запрашивали уже несколько раз. Подождите час или попросите администратора сбросить пароль',
});

/** Адреса IPv6 раздают сетями /64: сменить адрес внутри своей ничего не стоит. */
export function netOf(raw: string): string {
  const ip = raw.replace(/^::ffff:(?=\d+\.)/i, '').split('%')[0];
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const all = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${all.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':')}::/64`;
}

/**
 * Записывает попытку до самой проверки: сто одновременных запросов не успеют проскочить мимо счёта.
 * Возвращает функцию, которую вызывают, если всё верно: она стирает ошибки с этого места.
 */
export async function attempt(sql: Sql, kind: AttemptKind, login: string, req: FastifyRequest): Promise<() => Promise<void>> {
  const rule: Rule = RULES[kind];
  const ip = netOf(req.ip);
  const device = await deviceOf(sql, req, login);
  const place = device ? sql`device_id = ${device.id}` : sql`device_id is null and ip = ${ip}`;
  const [{ id }] = await sql<{ id: number }[]>`insert into login_attempts (kind, login, ip, device_id, ok) values (${kind}, ${login}, ${ip}, ${device?.id ?? null}, false) returning id`;
  const [n] = await sql<{ own: number; person: number; address: number }[]>`
    select count(*) filter (where login = ${login} and ${place}) as own, count(*) filter (where login = ${login} and device_id is null) as person, count(*) filter (where ip = ${ip} and device_id is null) as address
    from login_attempts where kind = ${kind} and not ok and at > now() - make_interval(mins => ${rule.minutes}) and (login = ${login} or ip = ${ip})`;
  if (n.own > rule.own || (!device && (n.person > rule.person || n.address > rule.address))) {
    // Отклонённая попытка не продлевает ожидание.
    await sql`delete from login_attempts where id = ${id}`;
    throw new AppError(429, 'wait', TOO_MANY[kind] ?? 'Слишком много неверных попыток. Подождите 15 минут');
  }
  return async () => void (await sql`delete from login_attempts where kind = ${kind} and login = ${login} and not ok and ${place}`);
}
