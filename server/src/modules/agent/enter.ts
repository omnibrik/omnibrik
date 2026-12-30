// Кто пришёл на /mcp: проверка адреса, источника и ключа на каждый запрос.
import { validateHostHeader, validateOriginHeader } from '@modelcontextprotocol/server';
import { tr } from '@crm/shared/i18n';
import { reaches, widestLevel, type KeyRights } from '@crm/shared/operations';
import { can } from '@crm/shared/rights';
import { config } from '../../config.ts';
import { loadUser } from '../../core/access.ts';
import { AppError } from '../../core/errors.ts';
import { tokenHash } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { openKey, type KeyRow, type Opened } from '../api/keys.ts';

/** Адрес системы без косой черты в конце: он же имя сервера, который выдаёт доступ. */
export const issuer = (): string => config.publicUrl.replace(/\/+$/, '');
/** Для чего выдан токен. С другим адресом он не подойдёт. */
export const resource = (): string => `${issuer()}/mcp`;
export const SCOPE = 'crm';

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** Чужая страница может подменить DNS и обратиться к серверу из браузера человека. Её выдают заголовки Host и Origin. */
export function needPlace(host: string | undefined, origin: string | undefined): void {
  const own = new URL(issuer()).hostname;
  if (validateHostHeader(host, [own, ...LOOPBACK]).ok && validateOriginHeader(origin, [own]).ok) return;
  throw new AppError(403, 'place', tr('Запрос пришёл не с того адреса'));
}

/** Нужен вход. Заголовок WWW-Authenticate с этим ответом запускает в программе вход через CRM. */
export class LoginError extends AppError {
  /** Токен был, но не подошёл. */
  given: boolean;
  constructor(message: string, given: boolean) {
    super(401, 'login', message);
    this.given = given;
  }
}
export const challenge = (given: boolean): string =>
  `Bearer ${given ? 'error="invalid_token", ' : ''}resource_metadata="${issuer()}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`;

/** Устройство системы агент видит всегда: без него он не поймёт, с чем работает. */
const withStructure = (r: KeyRights): KeyRights => (reaches(widestLevel(r, 'config'), 'read') ? r : { ...r, scopes: { ...r.scopes, config: { '*': 'read' } } });
/** Внутри пробной копии проверять можно всё: время, отправки, ответы за сервис. */
const withCopy = (r: KeyRights): KeyRights => (config.sandbox && !r.full ? { ...r, scopes: { ...r.scopes, sandbox: { '*': 'write' } } } : r);

export async function openAgent(sql: Sql, header: string | undefined, ip: string): Promise<Opened> {
  const token = /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1];
  if (!token) throw new LoginError(tr('Нужно войти: программа откроет страницу CRM, или передайте ключ агента в заголовке Authorization: Bearer <ключ>'), false);
  const hash = tokenHash(token);
  const [issued] = await sql<(KeyRow & { until: Date; resource: string })[]>`select k.*, t.until, t.resource from agent_tokens t join api_keys k on k.id = t.key_id where t.hash = ${hash} and t.kind = 'access'`;
  if (issued && issued.until <= new Date()) throw new LoginError(tr('Срок токена истёк'), true);
  if (issued && issued.resource !== resource()) throw new LoginError(tr('Этот токен выдан для другого адреса'), true);
  const [key] = issued ? [issued] : await sql<KeyRow[]>`select * from api_keys where hash = ${hash}`;
  if (key && key.source !== 'agent') throw new AppError(403, 'key', tr('Это ключ для программ, он работает по адресу /api/v1. Для агента создайте подключение в «Настройки → ИИ-агенты»'));
  return openFound(sql, key, ip);
}
/** Подключение уже нашли: по токену или, внутри пробной копии, со слов рабочей системы. */
export async function openFound(sql: Sql, key: KeyRow | undefined, ip: string): Promise<Opened> {
  const opened = await openKey(sql, key, ip).catch((e) => {
    if (e instanceof AppError && e.status === 401) throw new LoginError(e.message, true);
    throw e;
  });
  const owner = opened.key.owner_id === opened.caller.user.id ? opened.caller.user : await loadUser(sql, opened.key.owner_id);
  if (!owner || !can(owner.access, 'agents')) throw new LoginError(tr('Подключение остановлено: у сотрудника, который за него отвечает, больше нет права подключать ИИ-агентов'), true);
  return { ...opened, caller: { ...opened.caller, rights: withCopy(withStructure(opened.caller.rights)) } };
}
